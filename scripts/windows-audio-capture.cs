using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace MeetingProbe {
    public static class WindowsAudioCapture {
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

        public sealed class TrackReport {
            public string source { get; internal set; }
            public string file { get; internal set; }
            public int sampleRate { get; internal set; }
            public int channels { get; internal set; }
            public int bitsPerSample { get; internal set; }
            public string encoding { get; internal set; }
            public long frames { get; internal set; }
            public long silentFrames { get; internal set; }
            public long discontinuityPackets { get; internal set; }
            public long timestampErrorPackets { get; internal set; }
            public ulong? firstPacketQpc100ns { get; internal set; }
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

            internal static Format Fixture(int tag, int rate, short channels, short bits) {
                using (var stream = new MemoryStream())
                using (var writer = new BinaryWriter(stream)) {
                    short align = (short)(channels * (bits / 8));
                    writer.Write((short)tag);
                    writer.Write(channels);
                    writer.Write(rate);
                    writer.Write(rate * align);
                    writer.Write(align);
                    writer.Write(bits);
                    if (tag == 0xfffe) {
                        writer.Write((short)22); // cbSize
                        writer.Write(bits); // valid bits
                        writer.Write(3u); // front-left + front-right
                        writer.Write(Float.ToByteArray());
                    } else if (tag != 1) writer.Write((short)0);
                    return new Format(stream.ToArray());
                }
            }
        }

        private sealed class WaveFile : IDisposable {
            private readonly BinaryWriter writer;
            private readonly Format format;
            private readonly long factOffset = -1, dataSizeOffset;
            private long bytesWritten;
            internal readonly TrackReport Report;

            internal WaveFile(string folder, string source, Format format) {
                this.format = format;
                Report = new TrackReport {
                    source = source, file = source + ".wav", sampleRate = format.Rate,
                    channels = format.Channels, bitsPerSample = format.Bits,
                    encoding = format.IsFloat ? "ieee-float" : "pcm"
                };
                writer = new BinaryWriter(new FileStream(Path.Combine(folder, Report.file + ".partial"),
                    FileMode.CreateNew, FileAccess.Write, FileShare.None));
                try {
                    Id("RIFF"); writer.Write(0u); Id("WAVE");
                    Id("fmt "); writer.Write(format.Bytes.Length); writer.Write(format.Bytes);
                    if (format.Bytes.Length % 2 != 0) writer.Write((byte)0);
                    if (format.Tag != 1) {
                        Id("fact"); writer.Write(4u); factOffset = writer.BaseStream.Position; writer.Write(0u);
                    }
                    Id("data"); dataSizeOffset = writer.BaseStream.Position; writer.Write(0u);
                } catch {
                    writer.Dispose();
                    throw;
                }
            }

            private void Id(string value) { writer.Write(Encoding.ASCII.GetBytes(value)); }

            internal static void FillSilence(byte[] packet, int count, Format format) {
                Array.Clear(packet, 0, count);
                // Unsigned 8-bit PCM uses a midpoint of 128, not all-bits-zero.
                if (!format.IsFloat && format.Bits == 8)
                    for (int i = 0; i < count; ++i) packet[i] = 128;
            }

            internal void Append(byte[] packet, uint frames, uint flags, ulong qpc) {
                int count = checked((int)frames * format.Align);
                long newLength = writer.BaseStream.Position + count;
                if (newLength + (newLength % 2) - 8 > uint.MaxValue)
                    throw new IOException("Capture exceeds the RIFF size limit.");
                if ((flags & Silent) != 0) {
                    FillSilence(packet, count, format);
                    Report.silentFrames += frames;
                }
                if ((flags & Discontinuity) != 0) Report.discontinuityPackets++;
                if ((flags & TimestampError) != 0) Report.timestampErrorPackets++;
                // Do not report a later packet as the track origin when its first packet was invalid.
                if (Report.frames == 0 && (flags & TimestampError) == 0 && qpc != 0)
                    Report.firstPacketQpc100ns = qpc;
                writer.Write(packet, 0, count);
                bytesWritten += count;
                Report.frames += frames;
            }

            public void Dispose() {
                try {
                    if (bytesWritten % 2 != 0) writer.Write((byte)0);
                    long riffSize = writer.BaseStream.Length - 8;
                    writer.BaseStream.Position = 4; writer.Write(checked((uint)riffSize));
                    if (factOffset >= 0) {
                        writer.BaseStream.Position = factOffset; writer.Write(checked((uint)Report.frames));
                    }
                    writer.BaseStream.Position = dataSizeOffset; writer.Write(checked((uint)bytesWritten));
                } finally { writer.Dispose(); }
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
            }

            internal void Drain(WaveFile output) {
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
                    output.Append(packet, frames, flags, qpc);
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

        private static TrackReport[] Publish(string directory, TrackReport mic, TrackReport playback) {
            foreach (TrackReport track in new[] { mic, playback }) {
                string finalPath = Path.Combine(directory, track.file);
                File.Move(finalPath + ".partial", finalPath);
            }
            return new[] { mic, playback };
        }

        // The PowerShell wrapper calls this only after explicit -Start and output validation.
        public static TrackReport[] Record(string directory, int seconds) {
            if (seconds < 1 || seconds > 60) throw new ArgumentOutOfRangeException("seconds");
            IDevices enumerator = (IDevices)new DeviceEnumerator();
            TrackReport micReport, playbackReport;
            try {
                using (var mic = new Track(enumerator, false))
                using (var playback = new Track(enumerator, true))
                using (var micFile = new WaveFile(directory, "microphone", mic.MixFormat))
                using (var playbackFile = new WaveFile(directory, "system-playback", playback.MixFormat)) {
                    mic.Start();
                    playback.Start();
                    var clock = Stopwatch.StartNew();
                    while (clock.Elapsed.TotalSeconds < seconds) {
                        mic.Drain(micFile);
                        playback.Drain(playbackFile);
                        Thread.Sleep(5);
                    }
                    // Take the final queued packets while running; capture after Stop is not assumed.
                    mic.Drain(micFile);
                    playback.Drain(playbackFile);
                    playback.Stop();
                    mic.Stop();
                    micReport = micFile.Report;
                    playbackReport = playbackFile.Report;
                }
            } finally { Release(enumerator); }
            return Publish(directory, micReport, playbackReport);
        }

        // File-only test path. Does not instantiate or call any COM audio object.
        public static TrackReport[] GenerateFixture(string directory, int seconds) {
            if (seconds < 1 || seconds > 60) throw new ArgumentOutOfRangeException("seconds");
            var micFormat = Format.Fixture(1, 16000, 1, 16);
            var renderFormat = Format.Fixture(0xfffe, 48000, 2, 32);
            TrackReport micReport, playbackReport;
            using (var mic = new WaveFile(directory, "microphone", micFormat))
            using (var playback = new WaveFile(directory, "system-playback", renderFormat)) {
                int micFrames = micFormat.Rate;
                int renderFrames = renderFormat.Rate;
                var micPacket = new byte[micFrames / 2 * micFormat.Align];
                var renderPacket = new byte[renderFrames / 2 * renderFormat.Align];
                for (int i = 0; i < micFrames / 2; i++) {
                    int index = i * micFormat.Align;
                    short sample = (short)(12000 * Math.Sin(2 * Math.PI * 440 * i / micFrames));
                    micPacket[index] = (byte)(sample & 255);
                    micPacket[index + 1] = (byte)(sample >> 8);
                }
                for (int i = 0; i < renderFrames / 2; i++) {
                    int index = i * renderFormat.Align;
                    byte[] sample = BitConverter.GetBytes((float)(0.3 * Math.Sin(2 * Math.PI * 880 * i / renderFrames)));
                    Array.Copy(sample, 0, renderPacket, index, 4);
                    Array.Copy(sample, 0, renderPacket, index + 4, 4);
                }
                var silence = new byte[Math.Max(micPacket.Length, renderPacket.Length)];
                for (int second = 0; second < seconds; second++) {
                    mic.Append(micPacket, (uint)(micFrames / 2), 0, 0);
                    mic.Append(silence, (uint)(micFrames / 2), Silent, 0);
                    playback.Append(silence, (uint)(renderFrames / 2), Silent, 0);
                    playback.Append(renderPacket, (uint)(renderFrames / 2), 0, 0);
                }
                micReport = mic.Report;
                playbackReport = playback.Report;
            }
            return Publish(directory, micReport, playbackReport);
        }
    }
}
