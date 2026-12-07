// WASAPI COM declarations, mix format parsing and endpoint polling adapted from
// scripts/windows-audio-capture.cs in the source repository.
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.ComponentModel;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace MeetingWorkspace {
    public static class WindowsRecorder {
        private const uint Loopback = 0x00020000;
        private const uint Discontinuity = 1, Silent = 2, TimestampError = 4;
        private const int ConsoleRole = 0; // eConsole; same defaults as the read-only preflight

        [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
        private class DeviceEnumerator { }

        [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IDevices {
            [PreserveSig] int EnumAudioEndpoints(int flow, uint stateMask, out IntPtr collection);
            [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IDevice device);
        }

        [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IDevice {
            [PreserveSig] int Activate(ref Guid iid, uint clsContext, IntPtr parameters,
                [MarshalAs(UnmanagedType.Interface)] out IAudioClient client);
        }

        [ComImport, Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IAudioClient {
            // Keep the native vtable order, including unused slots.
            [PreserveSig] int Initialize(int shareMode, uint flags, long bufferDuration, long periodicity, IntPtr format, IntPtr session);
            [PreserveSig] int GetBufferSize(out uint frames);
            [PreserveSig] int GetStreamLatency(out long latency);
            [PreserveSig] int GetCurrentPadding(out uint frames);
            [PreserveSig] int IsFormatSupported(int shareMode, IntPtr format, out IntPtr closest);
            [PreserveSig] int GetMixFormat(out IntPtr format);
            [PreserveSig] int GetDevicePeriod(out long defaultPeriod, out long minimumPeriod);
            [PreserveSig] int Start();
            [PreserveSig] int Stop();
            [PreserveSig] int Reset();
            [PreserveSig] int SetEventHandle(IntPtr handle);
            [PreserveSig] int GetService(ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out ICaptureClient capture);
        }

        [ComImport, Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface ICaptureClient {
            [PreserveSig] int GetBuffer(out IntPtr data, out uint frames, out uint flags, out ulong devicePosition, out ulong qpcTime);
            [PreserveSig] int ReleaseBuffer(uint frames);
            [PreserveSig] int GetNextPacketSize(out uint frames);
        }

        private sealed class Format {
            private static readonly Guid Pcm = new Guid("00000001-0000-0010-8000-00AA00389B71");
            private static readonly Guid Float = new Guid("00000003-0000-0010-8000-00AA00389B71");
            internal readonly byte[] Bytes;
            internal readonly int Tag, Channels, Rate, Bits, Align;
            internal readonly bool IsFloat;

            internal Format(byte[] bytes) {
                Tag = BitConverter.ToUInt16(bytes, 0);
                Channels = BitConverter.ToUInt16(bytes, 2);
                Rate = BitConverter.ToInt32(bytes, 4);
                Align = BitConverter.ToUInt16(bytes, 12);
                Bits = BitConverter.ToUInt16(bytes, 14);
                Guid kind;
                if (Tag == 1) kind = Pcm;
                else if (Tag == 3) kind = Float;
                else if (Tag == 0xfffe && bytes.Length >= 40) {
                    byte[] subtype = new byte[16];
                    Array.Copy(bytes, 24, subtype, 0, subtype.Length);
                    kind = new Guid(subtype);
                } else throw new NotSupportedException("Unsupported WASAPI mix format tag: " + Tag);
                if (kind != Pcm && kind != Float) throw new NotSupportedException("Unsupported WASAPI mix format subtype: " + kind);
                IsFloat = kind == Float;
                if (Channels == 0 || Rate <= 0 || Bits == 0 || Bits % 8 != 0 || Align != Channels * (Bits / 8))
                    throw new NotSupportedException("Invalid WASAPI mix format dimensions.");
                Bytes = bytes;
            }

            internal static Format FromMixFormat(IntPtr pointer) {
                int tag = (ushort)Marshal.ReadInt16(pointer, 0);
                int size = 18 + (ushort)Marshal.ReadInt16(pointer, 16);
                byte[] bytes = new byte[tag == 1 ? 16 : size];
                Marshal.Copy(pointer, bytes, 0, bytes.Length);
                return new Format(bytes);
            }

        }
        private static void Check(int hr, string action) {
            if (hr < 0) throw new COMException(action + " (HRESULT 0x" + hr.ToString("X8") + ")", hr);
        }

        private static void Release(object value) { if (value != null) Marshal.ReleaseComObject(value); }

        private sealed class Track : IDisposable {
            private readonly string name;
            private IAudioClient audio;
            private ICaptureClient capture;
            private bool started;
            private byte[] packet = new byte[0];
            internal readonly Format MixFormat;

            internal Track(IDevices enumerator, bool loopback) {
                name = loopback ? "system-playback" : "microphone";
                IDevice device = null;
                IntPtr mix = IntPtr.Zero;
                try {
                    Check(enumerator.GetDefaultAudioEndpoint(loopback ? 0 : 1, ConsoleRole, out device), name + ": default endpoint");
                    Guid audioId = typeof(IAudioClient).GUID;
                    Check(device.Activate(ref audioId, 23 /* CLSCTX_ALL */, IntPtr.Zero, out audio), name + ": activate audio client");
                    Check(audio.GetMixFormat(out mix), name + ": get mix format");
                    MixFormat = Format.FromMixFormat(mix);
                    Check(audio.Initialize(0 /* shared */, loopback ? Loopback : 0u, 2000000 /* 200ms */, 0, mix, IntPtr.Zero),
                        name + ": initialize shared capture");
                    Guid captureId = typeof(ICaptureClient).GUID;
                    Check(audio.GetService(ref captureId, out capture), name + ": get capture service");
                } catch {
                    Dispose();
                    throw;
                } finally {
                    if (mix != IntPtr.Zero) Marshal.FreeCoTaskMem(mix);
                    Release(device);
                }
            }

            internal void Start() {
                Check(audio.Start(), name + ": start");
                started = true;
            }

            internal void Stop() {
                Check(audio.Stop(), name + ": stop");
                started = false;
                Check(audio.Reset(), name + ": reset");
            }

            internal void Drain(Action<byte[], uint, uint, ulong> append) {
                // Bound each drain so one busy endpoint cannot starve the other or the timer.
                for (int i = 0; i < 64; i++) {
                    uint frames;
                    Check(capture.GetNextPacketSize(out frames), name + ": next packet");
                    if (frames == 0) break;
                    IntPtr data;
                    uint flags;
                    ulong position, qpc;
                    int hr = capture.GetBuffer(out data, out frames, out flags, out position, out qpc);
                    Check(hr, name + ": acquire buffer");
                    if (frames == 0) break; // AUDCLNT_S_BUFFER_EMPTY; no buffer to release
                    try {
                        int count = checked((int)frames * MixFormat.Align);
                        if (packet.Length < count) packet = new byte[count];
                        if ((flags & Silent) == 0) Marshal.Copy(data, packet, 0, count);
                    } finally {
                        Check(capture.ReleaseBuffer(frames), name + ": release buffer");
                    }
                    append(packet, frames, flags, qpc);
                }
            }

            public void Dispose() {
                // Retry best-effort stop during failure unwinding, then release both interfaces.
                try { if (started) audio.Stop(); }
                finally {
                    try { Release(capture); }
                    finally { Release(audio); }
                }
            }
        }

        private const long TicksPerSecond = 10000000;
        private static long Now() {
            long ticks = Stopwatch.GetTimestamp(), freq = Stopwatch.Frequency;
            return ticks / freq * TicksPerSecond + ticks % freq * TicksPerSecond / freq;
        }
        private static string Ms(long ticks) { return (ticks / 10000m).ToString(CultureInfo.InvariantCulture); }

        private sealed class Packet {
            internal byte[] Data;
            internal long Start;
            internal int Frames, Offset;
            internal bool Silent;
        }

        private sealed class Wave : IDisposable {
            private readonly Format format;
            private readonly BinaryWriter writer;
            private readonly FileStream stream;
            private readonly string file;
            private readonly byte[] silence;
            private readonly Queue<Packet> queue = new Queue<Packet>();
            private long endOfLastPacket;
            private long frames, audioFrames, silentFrames, paddingFrames, overlapFrames;
            private long packets, discontinuities, badTimestamps;
            private long? firstCapturedFrame;

            internal Wave(string directory, string file, Format format) {
                this.format = format;
                this.file = file;
                silence = new byte[Math.Max(1, 65536 / format.Align) * format.Align];
                if (!format.IsFloat && format.Bits == 8)
                    for (int i = 0; i < silence.Length; ++i) silence[i] = 128;
                stream = new FileStream(Path.Combine(directory, file + ".partial"), FileMode.CreateNew, FileAccess.Write, FileShare.None);
                writer = new BinaryWriter(stream);
                try {
                    Id("RIFF"); writer.Write(0u); Id("WAVE");
                    Id("fmt "); writer.Write(format.Bytes.Length); writer.Write(format.Bytes);
                    if (format.Bytes.Length % 2 != 0) writer.Write((byte)0);
                    if (format.Tag != 1) { Id("fact"); writer.Write(4u); writer.Write(0u); }
                    Id("data"); writer.Write(0u);
                } catch { writer.Dispose(); throw; }
            }

            private void Id(string value) { writer.Write(Encoding.ASCII.GetBytes(value)); }
            private long Frame(long tick) { return checked((long)Math.Round(tick * (double)format.Rate / TicksPerSecond)); }

            internal void Receive(byte[] bytes, uint count, uint flags, ulong qpc, long origin, long activeStart) {
                long now = Now();
                bool timestampValid = (flags & TimestampError) == 0 && qpc > 0 &&
                    qpc <= (ulong)(now + 500000) && qpc >= (ulong)Math.Max(0, origin - 3000000);
                long start = timestampValid ? Frame(activeStart + (long)qpc - origin) :
                    Math.Max(Math.Max(frames, endOfLastPacket), Frame(activeStart + now - origin) - count);
                ++packets;
                if ((flags & Discontinuity) != 0) ++discontinuities;
                if (!timestampValid) ++badTimestamps;
                int trim = checked((int)Math.Min(count, Math.Max(0, Frame(activeStart) - start)));
                overlapFrames += trim;
                if (trim == count) return;
                bool isSilent = (flags & Silent) != 0;
                byte[] data = null;
                if (!isSilent) {
                    data = new byte[checked((int)count * format.Align)];
                    Buffer.BlockCopy(bytes, 0, data, 0, data.Length);
                }
                queue.Enqueue(new Packet { Data = data, Start = start, Frames = (int)count, Offset = trim, Silent = isSilent });
                endOfLastPacket = start + count;
            }

            private void WriteSilence(long count) {
                while (count > 0) {
                    int chunk = (int)Math.Min(count, silence.Length / format.Align);
                    writer.Write(silence, 0, chunk * format.Align);
                    count -= chunk;
                }
            }

            // Commit only up to a common timeline cursor. Preserve native sample bytes and rates;
            // pad uncovered timeline regions and trim overlaps without resampling either endpoint.
            internal void Commit(long activeTicks, bool endSegment) {
                long goal = Frame(activeTicks);
                long length = writer.BaseStream.Position + (goal - frames) * format.Align;
                if (length + length % 2 - 8 > uint.MaxValue) throw new IOException(file + ": RIFF size limit reached.");
                while (queue.Count != 0) {
                    Packet packet = queue.Peek();
                    long start = packet.Start + packet.Offset;
                    if (start >= goal) break;
                    if (start < frames) {
                        int trim = (int)Math.Min(packet.Frames - packet.Offset, frames - start);
                        overlapFrames += trim;
                        packet.Offset += trim;
                        start += trim;
                    }
                    if (packet.Offset == packet.Frames) { queue.Dequeue(); continue; }
                    if (start > frames) { WriteSilence(start - frames); paddingFrames += start - frames; frames = start; }
                    int take = (int)Math.Min(packet.Frames - packet.Offset, goal - frames);
                    if (!firstCapturedFrame.HasValue) firstCapturedFrame = frames;
                    if (packet.Silent) { WriteSilence(take); silentFrames += take; }
                    else writer.Write(packet.Data, packet.Offset * format.Align, take * format.Align);
                    audioFrames += take;
                    frames += take;
                    packet.Offset += take;
                    if (packet.Offset == packet.Frames) queue.Dequeue();
                }
                if (goal > frames) { WriteSilence(goal - frames); paddingFrames += goal - frames; frames = goal; }
                if (endSegment) { queue.Clear(); endOfLastPacket = frames; }
                writer.Flush(); stream.Flush(true);
            }

            internal string Metadata(string id) {
                return "{\"id\":" + Quote(id) + ",\"file\":" + Quote(file) + ",\"sampleRate\":" + format.Rate +
                    ",\"channels\":" + format.Channels + ",\"bitsPerSample\":" + format.Bits +
                    ",\"encoding\":" + Quote(format.IsFloat ? "ieee-float" : "pcm") + ",\"frames\":" + frames +
                    ",\"capturedFrames\":" + audioFrames + ",\"silentFrames\":" + silentFrames + ",\"paddingFrames\":" + paddingFrames +
                    ",\"overlapFrames\":" + overlapFrames + ",\"packetsObserved\":" + packets +
                    ",\"discontinuityPackets\":" + discontinuities + ",\"timestampFallbackPackets\":" + badTimestamps +
                    ",\"firstCapturedFrame\":" + (firstCapturedFrame.HasValue ? firstCapturedFrame.Value.ToString(CultureInfo.InvariantCulture) : "null") + "}";
            }

            public void Dispose() { writer.Dispose(); }
        }

        private sealed class Segment {
            internal long Offset, Start, End;
        }

        private static string Quote(string value) {
            var result = new StringBuilder("\"");
            foreach (char ch in value) {
                if (ch == '"' || ch == '\\') result.Append('\\').Append(ch);
                else if (ch < 32) result.Append("\\u").Append(((int)ch).ToString("x4"));
                else result.Append(ch);
            }
            return result.Append('"').ToString();
        }

        private static void Checkpoint(string directory, string status, long wallOrigin, long cursor,
            List<Segment> segments, Wave mic, Wave playback, string reason, Action drainDuringRetry) {
            var timeline = new List<string>();
            foreach (Segment segment in segments) {
                long usable = Math.Min(segment.End - segment.Start, cursor - segment.Offset);
                timeline.Add("{\"startMs\":" + Ms(segment.Offset) + ",\"endMs\":" + Ms(segment.Offset + usable) +
                    ",\"wallStartMs\":" + Ms(segment.Start - wallOrigin) + ",\"wallEndMs\":" + Ms(segment.Start + usable - wallOrigin) + "}");
            }
            string meta = "{\"version\":1,\"status\":" + Quote(status) + ",\"reason\":" + Quote(reason) +
                ",\"elapsedMs\":" + Ms(cursor) + ",\"timeline\":{\"clock\":\"wasapi-qpc\",\"pausePolicy\":\"remove-paused-time\",\"segments\":[" +
                string.Join(",", timeline) + "]},\"tracks\":[" + mic.Metadata("mic") + "," + playback.Metadata("system") + "]}\n";
            PublishCheckpoint(Path.Combine(directory, "recorder-checkpoint.json"), new UTF8Encoding(false).GetBytes(meta), drainDuringRetry);
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool MoveFileEx(string source, string destination, uint flags);

        private static void PublishCheckpoint(string path, byte[] bytes, Action drainDuringRetry) {
            string temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
            bool ownsTemp = false;
            try {
                using (var file = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None)) {
                    ownsTemp = true;
                    file.Write(bytes, 0, bytes.Length);
                    file.Flush(true);
                }
                // Use one same-directory rename, with no delete/copy fallback. This works for
                // both initial creation and replacement and keeps readers on an intact manifest.
                const uint replaceExistingAndWriteThrough = 0x1 | 0x8;
                int[] backoffMs = { 20, 40, 80, 160, 200, 200, 200 };
                for (int attempt = 0; ; attempt++) {
                    if (MoveFileEx(temp, path, replaceExistingAndWriteThrough)) {
                        ownsTemp = false;
                        return;
                    }
                    int error = Marshal.GetLastWin32Error();
                    // A reader or scanner may briefly deny delete sharing on either path.
                    if ((error != 5 && error != 32 && error != 33) || attempt >= backoffMs.Length)
                        throw new IOException("Recorder checkpoint publication failed (Windows error " + error + "): " + new Win32Exception(error).Message);
                    if (drainDuringRetry == null) Thread.Sleep(backoffMs[attempt]);
                    else {
                        // The endpoint buffer is only ~200 ms; keep collecting packets for
                        // the next checkpoint while this already-flushed manifest is blocked.
                        long retryAt = Now() + backoffMs[attempt] * 10000L;
                        do { drainDuringRetry(); Thread.Sleep(5); } while (Now() < retryAt);
                    }
                }
            } finally {
                if (ownsTemp) {
                    // Leave the last published checkpoint untouched, even if cleanup is blocked.
                    try { File.Delete(temp); } catch (IOException) {} catch (UnauthorizedAccessException) {}
                }
            }
        }

        // The PowerShell entry point runs this on an MTA thread. The input thread never touches COM.
        public static void Run(string directory) {
            var commands = new ConcurrentQueue<string>();
            var reader = new Thread(() => {
                try {
                    string command;
                    while ((command = Console.ReadLine()) != null) commands.Enqueue(command);
                } catch (IOException) {
                    // A broken control pipe is host shutdown, just like EOF.
                } finally {
                    commands.Enqueue("eof");
                    // The host might already be gone. Bound shutdown even if WASAPI or disk I/O
                    // is stuck; the last atomic checkpoint remains the recovery boundary.
                    Thread.Sleep(5000);
                    Environment.Exit(1);
                }
            });
            reader.IsBackground = true;
            reader.Start();
            string first;
            while (!commands.TryDequeue(out first)) Thread.Sleep(5);
            if (first != "start" || !commands.IsEmpty) return;

            using (var marker = new FileStream(Path.Combine(directory, ".recorder-lock"), FileMode.CreateNew,
                FileAccess.Write, FileShare.None)) {
                IDevices enumerator = (IDevices)new DeviceEnumerator();
                try {
                    using (var mic = new Track(enumerator, false))
                    using (var playback = new Track(enumerator, true))
                    using (var micWave = new Wave(directory, "microphone.wav", mic.MixFormat))
                    using (var playbackWave = new Wave(directory, "system-playback.wav", playback.MixFormat)) {
                        if (!commands.IsEmpty) return;
                        Capture(directory, commands, mic, playback, micWave, playbackWave);
                    }
                } finally { Release(enumerator); }
            }
        }

        private static void Capture(string directory, ConcurrentQueue<string> commands, Track mic, Track playback,
            Wave micWave, Wave playbackWave) {
            var segments = new List<Segment>();
            long wallOrigin = Now(), cursor = 0, lastHeartbeat = wallOrigin;
            Segment segment = null;
            bool running = false;
            Action drain = () => {
                mic.Drain((data, count, flags, qpc) => micWave.Receive(data, count, flags, qpc, segment.Start, segment.Offset));
                playback.Drain((data, count, flags, qpc) => playbackWave.Receive(data, count, flags, qpc, segment.Start, segment.Offset));
            };
            Action begin = () => {
                long start = Now();
                mic.Start(); playback.Start();
                segment = new Segment { Start = start, End = start, Offset = cursor };
                segments.Add(segment);
                running = true;
            };
            Action<string, string, long, bool> save = (status, reason, until, endSegment) => {
                if (running) {
                    segment.End = Math.Max(segment.End, until);
                    cursor = segment.Offset + segment.End - segment.Start;
                }
                micWave.Commit(cursor, endSegment); playbackWave.Commit(cursor, endSegment);
                Checkpoint(directory, status, wallOrigin, cursor, segments, micWave, playbackWave, reason, running && !endSegment ? drain : null);
            };
            // This runs on the capture/control thread, not an independent timer: a stalled
            // drain, flush, or checkpoint rename must not advertise a healthy recorder.
            Action heartbeat = () => {
                Console.WriteLine("heartbeat " + Ms(cursor));
                lastHeartbeat = Now();
            };
            Checkpoint(directory, "starting", wallOrigin, cursor, segments, micWave, playbackWave, "start", null);
            if (!commands.IsEmpty) return;
            begin();
            heartbeat(); // The starting manifest confirms the initial zero cursor.
            Console.WriteLine("recording 0");
            for (;;) {
                string cmd;
                if (commands.TryDequeue(out cmd)) {
                    if (cmd == "pause" && running || cmd == "stop" || cmd == "eof") {
                        long end = Now();
                        if (running) { drain(); playback.Stop(); mic.Stop(); }
                        bool pause = cmd == "pause";
                        save(pause ? "paused" : "stopped", cmd, end, true);
                        running = false;
                        heartbeat();
                        Console.WriteLine((pause ? "paused " : "stopped ") + Ms(cursor));
                        if (!pause) return;
                    } else if (cmd == "resume" && !running) {
                        if (!commands.IsEmpty) continue;
                        begin();
                        lastHeartbeat = Now();
                        Console.WriteLine("recording " + Ms(cursor));
                    } else throw new InvalidOperationException("Invalid recorder command/state.");
                }
                if (running) drain();
                long now = Now();
                if (now - lastHeartbeat >= TicksPerSecond) {
                    // Leave 250 ms of packet delivery slack at periodic checkpoints.
                    if (running) save("recording", "checkpoint", now - 2500000, false);
                    // While paused the committed cursor is unchanged, but the loop is responsive.
                    heartbeat();
                }
                Thread.Sleep(5);
            }
        }
    }
}
