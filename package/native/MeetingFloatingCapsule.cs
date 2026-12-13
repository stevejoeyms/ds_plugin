using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Effects;
using System.Windows.Threading;
using ShapePath = System.Windows.Shapes.Path;

namespace MeetingWorkspace.Native
{
    internal static class MeetingFloatingCapsule
    {
        [STAThread]
        public static int Main(string[] args)
        {
            int pid;
            if (args.Length != 2 || !Int32.TryParse(args[0], out pid) || pid <= 0) return 2;
            string stage = "arguments";
            try
            {
                if (!Path.IsPathRooted(args[1]) || !String.Equals(args[1], Path.GetFullPath(args[1]), StringComparison.OrdinalIgnoreCase)) return 2;
                stage = "parent";
                // Open only SYNCHRONIZE, not Process.Handle's PROCESS_ALL_ACCESS.
                // Hold a real kernel handle, so PID reuse cannot mask a parent exit.
                IntPtr handle = OpenProcess(0x00100000, false, pid);
                if (handle == IntPtr.Zero) return StartupFailure(stage);
                using (var parent = new EventWaitHandle(false, EventResetMode.ManualReset))
                {
                    parent.SafeWaitHandle = new Microsoft.Win32.SafeHandles.SafeWaitHandle(handle, true);
                    if (parent.WaitOne(0)) return 2;
                    stage = "window-init";
                    var app = new Application { ShutdownMode = ShutdownMode.OnMainWindowClose };
                    var window = new Capsule(args[1]);
                    var wire = new Wire(window.Dispatcher, window.Receive, window.ForceClose);
                    window.Wire = wire;
                    var parentWatch = ThreadPool.RegisterWaitForSingleObject(parent, delegate { wire.End(); }, null, Timeout.Infinite, true);
                    try
                    {
                        window.ContentRendered += delegate { window.SignalReady(); };
                        wire.Start();
                        stage = "window-run";
                        int code = app.Run(window);
                        wire.Finish();
                        return code;
                    }
                    finally { parentWatch.Unregister(null); }
                }
            }
            catch (ArgumentException) { return StartupFailure(stage); }
            catch (InvalidOperationException) { return StartupFailure(stage); }
            catch (Win32Exception) { return StartupFailure(stage); }
        }

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr OpenProcess(uint access, bool inherit, int pid);

        private static int StartupFailure(string stage)
        {
            Console.Error.WriteLine("CAPSULE_STARTUP_" + stage);
            return 2;
        }
    }

    // Private bounded UTF-8 NDJSON. Do not use ReadLine(): it allocates an entire untrusted line.
    internal sealed class Wire
    {
        internal const int MaxFrame = 32768;
        private static readonly UTF8Encoding Utf8 = new UTF8Encoding(false, true);
        private readonly Dispatcher dispatcher;
        private readonly Action<Dictionary<string, object>> receive;
        private readonly Action end;
        private readonly object gate = new object();
        private readonly Queue<byte[]> output = new Queue<byte[]>();
        private Thread writer;
        private bool finishing;
        private int ended;
        private static JavaScriptSerializer Json() { return new JavaScriptSerializer { MaxJsonLength = MaxFrame, RecursionLimit = 12 }; }

        internal Wire(Dispatcher dispatcher, Action<Dictionary<string, object>> receive, Action end)
        { this.dispatcher = dispatcher; this.receive = receive; this.end = end; }

        internal void Start()
        {
            writer = new Thread(Write) { IsBackground = true, Name = "Capsule stdout" };
            writer.Start();
            new Thread(Read) { IsBackground = true, Name = "Capsule stdin" }.Start();
        }

        internal bool Send(object value)
        {
            byte[] frame;
            try { frame = Utf8.GetBytes(Json().Serialize(value) + "\n"); }
            catch (ArgumentException) { return false; }
            catch (InvalidOperationException) { return false; }
            if (frame.Length > MaxFrame) return false;
            lock (gate)
            {
                if (finishing || output.Count >= 16) return false;
                output.Enqueue(frame);
                Monitor.Pulse(gate);
            }
            return true;
        }

        private void Write()
        {
            try
            {
                using (Stream stream = Console.OpenStandardOutput())
                {
                    while (true)
                    {
                        byte[] frame;
                        lock (gate)
                        {
                            while (!finishing && output.Count == 0) Monitor.Wait(gate);
                            if (output.Count == 0) return;
                            frame = output.Dequeue();
                        }
                        stream.Write(frame, 0, frame.Length);
                        stream.Flush();
                    }
                }
            }
            catch (IOException) { End(); }
        }

        private void Read()
        {
            try
            {
                using (Stream stream = Console.OpenStandardInput())
                {
                    var read = new byte[4096];
                    var frame = new byte[MaxFrame - 1]; // reserve one byte for LF
                    var json = Json();
                    int used = 0, count;
                    while ((count = stream.Read(read, 0, read.Length)) > 0)
                    {
                        for (int i = 0; i < count; i++)
                        {
                            if (read[i] == 10)
                            {
                                var message = json.DeserializeObject(Utf8.GetString(frame, 0, used)) as Dictionary<string, object>;
                                if (message == null) return;
                                dispatcher.Invoke(new Action(delegate { receive(message); }), DispatcherPriority.Normal);
                                used = 0;
                            }
                            else
                            {
                                if (used == frame.Length) return;
                                frame[used++] = read[i];
                            }
                        }
                    }
                }
            }
            catch (IOException) { }
            catch (ArgumentException) { }
            catch (InvalidOperationException) { }
            catch (OperationCanceledException) { }
            finally { End(); }
        }

        internal void End()
        {
            if (Interlocked.Exchange(ref ended, 1) == 0 && !dispatcher.HasShutdownStarted)
                dispatcher.BeginInvoke(end, DispatcherPriority.Send);
        }

        internal void Finish()
        {
            lock (gate) { finishing = true; Monitor.Pulse(gate); }
            // Closing the UI must not wait indefinitely for an abandoned stdout reader.
            if (writer != null) writer.Join(250);
        }

        internal static object Get(Dictionary<string, object> map, string key)
        { object value; return map != null && map.TryGetValue(key, out value) ? value : null; }
        internal static string Text(Dictionary<string, object> map, string key) { return Get(map, key) as string; }
        internal static double Number(object value, double fallback)
        {
            if (!(value is Int32 || value is Int64 || value is Decimal || value is Double)) return fallback;
            double n = Convert.ToDouble(value, CultureInfo.InvariantCulture);
            return Double.IsNaN(n) || Double.IsInfinity(n) ? fallback : n;
        }
        internal static bool True(Dictionary<string, object> map, string key) { return Object.Equals(Get(map, key), true); }
    }

    internal sealed partial class Capsule : Window
    {
        private enum Mode { Orb, Capsule, Pad }
        private enum Prompt { None, Start, Stop, Return }
        private const int NoteLimit = 2000;
        // The bar folds back into the orb after this long without pointer attention; the in-app
        // overlay (client.js COLLAPSE_MS) uses the same value so both controls feel identical.
        private const int CollapseMs = 5000;
        private readonly Stopwatch clock = Stopwatch.StartNew();
        private readonly DispatcherTimer ticker;
        private readonly string placeFile;
        private Mode mode = Mode.Capsule;
        private Prompt prompt;
        private string sessionId, meetingId, draftMeeting, status = "idle", recordingHealth = "idle", warning = "", lastError = "";
        private double seq = -1, elapsed, snapshotAt, micDb, sysDb, diskMb = -1;
        private bool ready, forceClosing, frozen = true, lastRemotePad, editorActive, imeNative, imeRouted;
        private long imeSettlesAt;
        private string notesSignature;
        private string promptMeeting, promptStatus;
        private long promptAt;
        private IntPtr promptForeground;
        private bool escDown, mouseDown;
        private Pending pending;
        private long expandedAt;
        private bool pointerInside;
        private string seenNotice = "", dismissedNotice = "";
        internal Wire Wire;

        private sealed class Pending
        {
            internal string Id, Action, Meeting, Text, Draft;
            internal object Frame;
            internal long Sent;
            internal bool Retried;
        }

        internal Capsule(string placeFile)
        {
            this.placeFile = placeFile;
            Title = "会议工作台 · 桌面录音控制";
            WindowStyle = WindowStyle.None;
            ResizeMode = ResizeMode.NoResize;
            AllowsTransparency = true;
            Background = Brushes.Transparent;
            Topmost = true;
            ShowInTaskbar = false;
            ShowActivated = false;
            UseLayoutRounding = true;
            // Size is computed from the measured content in Clamp(); SizeToContent would keep a
            // stale width and lay controls out beyond the window edge.
            SizeToContent = SizeToContent.Manual;
            WindowStartupLocation = WindowStartupLocation.Manual;
            BuildContent();
            UpdateSurface();
            SourceInitialized += delegate { SetupWindow(); };
            Deactivated += delegate { LeaveEditor(false); CancelPrompt(); };
            LocationChanged += delegate { if (!moving && !dragging) QueueClamp(); };
            PreviewKeyDown += OnWindowKey;
            Closing += OnClosing;
            Closed += delegate { ticker.Stop(); Wire.Send(new { v = 1, type = "closed" }); };
            ticker = new DispatcherTimer(DispatcherPriority.Background) { Interval = TimeSpan.FromMilliseconds(55) };
            ticker.Tick += delegate { Tick(); };
            ticker.Start();
        }

        internal void SignalReady()
        {
            if (!ready && IsVisible && hwnd != IntPtr.Zero && Native.IsWindowVisible(hwnd))
            {
                Clamp(false);
                Touched();
                ready = Wire.Send(new { v = 1, type = "ready" });
                if (!ready) ForceClose();
            }
        }

        internal void Receive(Dictionary<string, object> frame)
        {
            if (Wire.Number(Wire.Get(frame, "v"), -1) != 1 || forceClosing) return;
            switch (Wire.Text(frame, "type"))
            {
                case "state": ApplyState(frame); break;
                case "ack": ApplyAck(frame); break;
                case "return": RequestClose(); break;
                case "quit": ForceClose(); break;
            }
        }

        private void ApplyState(Dictionary<string, object> frame)
        {
            string sid = Wire.Text(frame, "sessionId"), nextMeeting = Wire.Text(frame, "meetingId"), phase = Wire.Text(frame, "status");
            double order = Wire.Number(Wire.Get(frame, "seq"), -1);
            if (String.IsNullOrEmpty(sid) || sid.Length > 256 || (sessionId != null && sid != sessionId) ||
                order <= seq || order < 0 || order > 9007199254740991d || Math.Floor(order) != order ||
                String.IsNullOrEmpty(phase) || (Wire.Get(frame, "meetingId") != null && String.IsNullOrEmpty(nextMeeting)) ||
                (nextMeeting != null && nextMeeting.Length > 256)) return;
            bool changedMeeting = meetingId != nextMeeting;
            if (changedMeeting || status != phase)
            {
                if (prompt == Prompt.Start || prompt == Prompt.Stop) CancelPrompt();
            }
            if (changedMeeting)
            {
                LeaveEditor(true);
                notesSignature = null;
            }
            sessionId = sid;
            seq = order;
            meetingId = nextMeeting;
            status = phase;
            recordingHealth = Wire.Text(frame, "recordingHealth");
            if (String.IsNullOrEmpty(recordingHealth)) recordingHealth = frozen ? "stale" : "healthy";
            elapsed = Math.Max(0, Math.Min(Wire.Number(Wire.Get(frame, "elapsedMs"), 0), 1e12));
            snapshotAt = clock.ElapsedMilliseconds;
            frozen = !Object.Equals(Wire.Get(frame, "clockFrozen"), false) || status != "recording" || recordingHealth == "stale" || recordingHealth == "failed";
            warning = Shorten(Wire.Text(frame, "warning"), 320);
            var telemetry = Wire.Get(frame, "telemetry") as Dictionary<string, object>;
            micDb = Wire.Number(Wire.Get(telemetry, "micDb"), -100);
            sysDb = Wire.Number(Wire.Get(telemetry, "sysDb"), -100);
            diskMb = Wire.Number(Wire.Get(telemetry, "diskFreeMb"), -1);
            UpdateNotes(Wire.Get(frame, "notes") as object[]);
            bool remotePad = Wire.True(frame, "padOpen");
            if (remotePad && !lastRemotePad && meetingId != null) SetMode(Mode.Pad);
            else if (!remotePad && lastRemotePad && mode == Mode.Pad && !Dirty) SetMode(Mode.Capsule);
            lastRemotePad = remotePad;
            if (changedMeeting && meetingId == null && mode == Mode.Pad && !Dirty) SetMode(Mode.Capsule);
            UpdateSurface();
        }

        private static string Shorten(string value, int max)
        { return value == null ? "" : (value.Length <= max ? value : value.Substring(0, max) + "…"); }
        private bool Dirty { get { return editor.Text.Length != 0 || imeNative || imeRouted; } }
        private bool CanNote { get { return meetingId != null && (status == "recording" || status == "paused" || status == "pausing" || status == "resuming") && (draftMeeting == null || draftMeeting == meetingId); } }
        private bool CanPause { get { return meetingId != null && (status == "recording" || status == "paused") && !(status == "recording" && frozen); } }
        private bool CanStop { get { return meetingId != null && (CanPause || status == "recording" || status == "pausing" || status == "resuming" || IsFault); } }
        private bool IsFault { get { return status == "error" || status == "failed" || status == "stale" || recordingHealth == "stale" || recordingHealth == "failed"; } }

        private static string SanitizeNoteText(string raw)
        {
            if (String.IsNullOrEmpty(raw)) return "";
            var sb = new StringBuilder(raw.Length);
            for (int i = 0; i < raw.Length; i++)
            {
                char ch = raw[i];
                if (Char.IsHighSurrogate(ch))
                {
                    if (i + 1 < raw.Length && Char.IsLowSurrogate(raw[i + 1])) { sb.Append(ch); sb.Append(raw[++i]); }
                    continue;
                }
                if (Char.IsLowSurrogate(ch)) continue;
                if ((ch < 0x20 && ch != '\n' && ch != '\r' && ch != '\t') || ch == 0x7f) continue;
                sb.Append(ch);
            }
            return sb.ToString();
        }

        private void Action(string action)
        {
            bool preempt = action == "stop" && pending != null && (pending.Action == "pause" || pending.Action == "resume");
            if (!ready || sessionId == null || (pending != null && !preempt)) return;
            bool legal = (action == "start" && status == "idle" && meetingId == null) ||
                (action == "pause" && status == "recording" && CanPause) || (action == "resume" && status == "paused" && CanPause) ||
                (action == "stop" && CanStop) || (action == "note" && CanNote && !imeNative && !imeRouted) ||
                (action == "open_meeting" && meetingId != null);
            if (!legal) return;
            var op = new Pending { Id = Guid.NewGuid().ToString("D"), Action = action, Meeting = meetingId, Sent = clock.ElapsedMilliseconds };
            var payload = new Dictionary<string, object> { { "v", 1 }, { "type", "action" }, { "sessionId", sessionId },
                { "meetingId", op.Meeting }, { "action", action }, { "opId", op.Id } };
            if (action == "note")
            {
                op.Draft = editor.Text;
                op.Text = SanitizeNoteText(op.Draft).Trim();
                if (op.Text.Length == 0 || op.Text.Length > NoteLimit) return;
                payload["text"] = op.Text;
            }
            lastError = "";
            op.Frame = payload;
            if (Wire.Send(op.Frame)) pending = op;
            else lastError = "操作未发送，请重试。";
            UpdateSurface();
        }

        private void ApplyAck(Dictionary<string, object> frame)
        {
            if (pending == null || pending.Id != Wire.Text(frame, "opId") || !(Wire.Get(frame, "ok") is bool)) return;
            var op = pending;
            pending = null;
            if (Wire.True(frame, "ok"))
            {
                lastError = "";
                // Never erase newer edits or a draft from a different meeting.
                if (op.Action == "note" && op.Meeting == draftMeeting && editor.Text == op.Draft && !imeNative && !imeRouted)
                {
                    editor.Clear();
                    draftMeeting = null;
                }
            }
            else
            {
                string error = Shorten(Wire.Text(frame, "error"), 240);
                lastError = (op.Action == "note" ? "手记未保存，草稿已保留。" : "操作未完成。") + (error.Length > 0 ? " " + error : "");
            }
            UpdateSurface();
        }

        private void OpenPrompt(Prompt next)
        {
            LeaveEditor(false);
            prompt = next;
            promptMeeting = meetingId;
            promptStatus = status;
            promptAt = clock.ElapsedMilliseconds;
            promptForeground = Native.GetForegroundWindow();
            escDown = Native.Down(0x1b);
            mouseDown = Native.Down(1);
            UpdateSurface();
        }

        private void ConfirmPrompt()
        {
            Prompt selected = prompt;
            bool same = meetingId == promptMeeting && status == promptStatus && Native.GetForegroundWindow() == promptForeground;
            CancelPrompt();
            if (selected == Prompt.Return) { ForceClose(); return; }
            if (!same) return;
            if (selected == Prompt.Start) Action("start");
            if (selected == Prompt.Stop) Action("stop");
        }

        private void CancelPrompt()
        { if (prompt != Prompt.None) { prompt = Prompt.None; UpdateSurface(); } }

        private void Tick()
        {
            UpdateClock();
            // The notepad, an open confirmation, an active editor and a drag all keep the bar.
            if (mode == Mode.Capsule && prompt == Prompt.None && !editorActive && !pointerInside && !dragging &&
                clock.ElapsedMilliseconds - expandedAt >= CollapseMs) SetMode(Mode.Orb);
            if (prompt != Prompt.None)
            {
                // Read only Escape and left-button state while the confirmation exists. Do not
                // register a hook/hotkey, capture the desktop, inject, or consume another app's keys.
                bool esc = Native.Down(0x1b), down = Native.Down(1);
                // Return may arrive after a user has already switched back to the host.
                if (Native.GetForegroundWindow() != promptForeground || (esc && !escDown) ||
                    (down && !mouseDown && !PointerInside()) || clock.ElapsedMilliseconds - promptAt >= 30000) CancelPrompt();
                escDown = esc;
                mouseDown = down;
            }
            if (pending != null && pending.Action == "note" && !pending.Retried && pending.Meeting == meetingId &&
                clock.ElapsedMilliseconds - pending.Sent >= 3000)
            {
                pending.Retried = true;
                Wire.Send(pending.Frame); // same meeting, bytes and opId after missing ACK
            }
            if (pending != null && clock.ElapsedMilliseconds - pending.Sent >= 12000)
            {
                var timedOut = pending;
                pending = null;
                lastError = timedOut.Action == "note" ? "手记保存超时，草稿已保留。" : "操作超时，请重试。";
                UpdateSurface();
            }
        }

        private void RequestClose()
        {
            if (forceClosing) return;
            if (Dirty || (pending != null && pending.Action == "note"))
            {
                SetMode(Mode.Pad);
                OpenPrompt(Prompt.Return);
            }
            else ForceClose();
        }

        internal void ForceClose()
        {
            if (forceClosing) return;
            forceClosing = true;
            LeaveEditor(true);
            Close();
        }

        private void OnClosing(object sender, CancelEventArgs e)
        {
            if (!forceClosing && (Dirty || (pending != null && pending.Action == "note")))
            {
                e.Cancel = true;
                Dispatcher.BeginInvoke(new Action(RequestClose));
                return;
            }
            SavePlacement();
        }

        private void OnWindowKey(object sender, KeyEventArgs e)
        {
            if (e.Key != Key.Escape || imeNative || imeRouted) return;
            if (prompt != Prompt.None) { CancelPrompt(); e.Handled = true; }
            else if (mode == Mode.Pad) { SetMode(Mode.Capsule); e.Handled = true; }
            else if (mode == Mode.Capsule) { dismissedNotice = NoticeText(); SetMode(Mode.Orb); e.Handled = true; }
        }
    }
}
