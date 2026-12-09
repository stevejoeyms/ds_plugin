using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Threading;

[assembly: System.Runtime.Versioning.TargetFramework(".NETFramework,Version=v4.8")]

namespace MeetingWorkspace.Native
{
    internal sealed partial class Capsule
    {
        private IntPtr hwnd, previousForeground, pinnedMonitor;
        private uint previousThread, previousProcess;
        private bool moving, dragging, clampQueued, placed, leftAligned, topAligned;
        private int anchorX, anchorY;
        private Native.Point dragOrigin;
        private int dragX, dragY;
        private double dragScale;

        private void SetupWindow()
        {
            hwnd = new WindowInteropHelper(this).Handle;
            HwndSource.FromHwnd(hwnd).AddHook(WindowMessage);
            SetNoActivate(true);
            RestorePlacement();
            SizeChanged += delegate { if (!dragging) QueueClamp(); };
            Clamp(true);
        }

        private void SetNoActivate(bool noActivate)
        {
            if (hwnd == IntPtr.Zero) return;
            // GWL_EXSTYLE stores 32-bit flags on both x86 and x64.
            const int noact = 0x08000000, tool = 0x00000080, app = 0x00040000;
            int style = Native.GetWindowLong(hwnd, -20);
            int next = ((style | tool) & ~app);
            next = noActivate ? next | noact : next & ~noact;
            if (next != style) Native.SetWindowLong(hwnd, -20, next);
        }

        private bool IsEditorHit()
        {
            if (mode != Mode.Pad || editor == null || !editor.IsVisible) return false;
            Native.Point cursor;
            if (!Native.GetCursorPos(out cursor)) return false;
            var p = editor.PointFromScreen(new Point(cursor.X, cursor.Y));
            return p.X >= 0 && p.Y >= 0 && p.X < editor.ActualWidth && p.Y < editor.ActualHeight;
        }

        private IntPtr WindowMessage(IntPtr window, int msg, IntPtr wp, IntPtr lp, ref bool handled)
        {
            switch (msg)
            {
                case 0x0021: // WM_MOUSEACTIVATE: the deliberate editor click activates from its own routed handler.
                    handled = true; return new IntPtr(3); // MA_NOACTIVATE, but deliver the click
                case 0x001C: // WM_ACTIVATE: WS_EX_NOACTIVATE only blocks click/show activation; a foreground
                    // reassignment (the previous foreground window closing or minimizing) or an automation
                    // invoke can still land on this helper. Give it straight back so the external
                    // foreground HWND stays stable (CAP-U1); the deliberate editor path is excluded.
                    if (!editorActive && (wp.ToInt64() & 0xFFFF) != 0) RestorePriorForeground(lp);
                    break;
                case 0x02e0: // WM_DPICHANGED: WPF owns the DPI transform; clamp the resulting HWND later.
                case 0x007e: // WM_DISPLAYCHANGE
                case 0x001a: // WM_SETTINGCHANGE (work area, accessibility, etc.)
                    QueueClamp(); break;
                case 0x010d: if (editorActive) imeNative = true; break; // WM_IME_STARTCOMPOSITION
                case 0x010e:
                    imeNative = imeRouted = false;
                    imeSettlesAt = clock.ElapsedMilliseconds + 35;
                    break;
                case 0x010f: // Some IMEs first report composition without START.
                    if (editorActive && (lp.ToInt64() & 0x8) != 0) imeNative = true;
                    break;
            }
            return IntPtr.Zero;
        }

        // Return activation to the exact window the system displaced; never guess a host.
        // The helper holds the foreground at this point, so it may hand it away freely.
        private void RestorePriorForeground(IntPtr prior)
        {
            if (prior == IntPtr.Zero || prior == hwnd) return;
            if (!Native.IsWindowVisible(prior) || Native.IsIconic(prior)) return;
            Native.SetForegroundWindow(prior);
        }

        private void EnterEditor()
        {
            if (editorActive || hwnd == IntPtr.Zero || !IsEditorHit()) return;
            CancelPrompt();
            previousForeground = Native.GetForegroundWindow();
            previousThread = previousForeground != IntPtr.Zero && previousForeground != hwnd ?
                Native.GetWindowThreadProcessId(previousForeground, out previousProcess) : 0;
            editorActive = true;
            SetNoActivate(false);
            if (Native.GetForegroundWindow() != hwnd && !Activate())
            { LeaveEditor(false); return; }
            editor.Focus();
            Keyboard.Focus(editor);
            UpdateEditor();
        }

        private void LeaveEditor(bool restore)
        {
            if (!editorActive) return;
            editorActive = false;
            SetNoActivate(true);
            bool ownsForeground = Native.GetForegroundWindow() == hwnd;
            if (editor.IsKeyboardFocused) Keyboard.ClearFocus();
            imeNative = imeRouted = false;
            imeSettlesAt = 0;
            IntPtr prior = previousForeground;
            previousForeground = IntPtr.Zero;
            uint process;
            // Restore only the exact foreground caught by direct editor interaction, and
            // never override a real foreground transition. No searching / guessing hosts.
            if (restore && ownsForeground && Native.GetForegroundWindow() == hwnd && previousThread != 0 &&
                Native.IsWindowVisible(prior) && !Native.IsIconic(prior) &&
                Native.GetWindowThreadProcessId(prior, out process) == previousThread && process == previousProcess)
                Native.SetForegroundWindow(prior);
            UpdateEditor();
        }

        private bool PointerInside()
        {
            Native.Point point;
            Native.Rect rect;
            return Native.GetCursorPos(out point) && Native.GetWindowRect(hwnd, out rect) &&
                point.X >= rect.Left && point.X < rect.Right && point.Y >= rect.Top && point.Y < rect.Bottom;
        }

        private void DragFrom(FrameworkElement grip, Action click)
        {
            grip.PreviewMouseLeftButtonDown += delegate(object sender, MouseButtonEventArgs e)
            {
                if (hwnd == IntPtr.Zero || dragging) return;
                Native.Rect bounds;
                if (!Native.GetCursorPos(out dragOrigin) || !Native.GetWindowRect(hwnd, out bounds)) return;
                LeaveEditor(true);
                CancelPrompt();
                if (!grip.CaptureMouse()) return;
                dragX = bounds.Left; dragY = bounds.Top;
                dragScale = Native.Scale(Native.MonitorFromWindow(hwnd, 2));
                dragging = true;
                e.Handled = true;
            };
            bool moved = false;
            grip.PreviewMouseMove += delegate(object sender, MouseEventArgs e)
            {
                if (!dragging || !grip.IsMouseCaptured || e.LeftButton != MouseButtonState.Pressed) return;
                Native.Point cursor;
                if (!Native.GetCursorPos(out cursor)) return;
                int dx = cursor.X - dragOrigin.X, dy = cursor.Y - dragOrigin.Y;
                double threshold = 4 * dragScale;
                if (!moved && (double)dx * dx + (double)dy * dy <= threshold * threshold) return;
                moved = true;
                Native.SetWindowPos(hwnd, IntPtr.Zero, dragX + dx, dragY + dy, 0, 0, 0x0015); // NOACTIVATE | NOZORDER | NOSIZE
            };
            grip.PreviewMouseLeftButtonUp += delegate(object sender, MouseButtonEventArgs e)
            {
                if (!dragging || !grip.IsMouseCaptured) return;
                bool wasMoved = moved;
                if (wasMoved) AnchorAfterDrag();
                dragging = false; moved = false;
                grip.ReleaseMouseCapture();
                if (wasMoved) { Clamp(false); SavePlacement(); }
                else if (click != null) click();
                e.Handled = true;
            };
            grip.LostMouseCapture += delegate
            {
                if (!dragging) return;
                if (moved) AnchorAfterDrag();
                dragging = false; moved = false; QueueClamp();
            };
        }

        private void AnchorAfterDrag()
        {
            Native.Rect bounds;
            if (!Native.GetWindowRect(hwnd, out bounds)) return;
            var center = new Native.Point { X = bounds.Left + bounds.Width / 2, Y = bounds.Top + bounds.Height / 2 };
            pinnedMonitor = Native.MonitorFromPoint(center, 2);
            var area = Native.WorkArea(pinnedMonitor).Work;
            leftAligned = center.X < area.Left + area.Width / 2;
            topAligned = center.Y < area.Top + area.Height / 2;
            anchorX = leftAligned ? bounds.Left : bounds.Right;
            anchorY = topAligned ? bounds.Top : bounds.Bottom;
            placed = true;
        }

        private void QueueClamp()
        {
            if (hwnd == IntPtr.Zero || clampQueued || Dispatcher.HasShutdownStarted) return;
            clampQueued = true;
            Dispatcher.BeginInvoke(new Action(delegate { clampQueued = false; Clamp(false); }), DispatcherPriority.Loaded);
        }

        private void Clamp(bool initializing)
        {
            if (hwnd == IntPtr.Zero || dragging || moving) return;
            moving = true;
            try
            {
                Native.MonitorInfo monitor = Native.WorkArea(pinnedMonitor);
                if (monitor.Size == 0)
                {
                    // Unplug/change: resolve the nearest surviving work area using the saved anchor.
                    pinnedMonitor = Native.MonitorFromPoint(new Native.Point { X = anchorX, Y = anchorY }, 2);
                    monitor = Native.WorkArea(pinnedMonitor);
                    if (monitor.Size == 0) return;
                }
                Native.Rect area = monitor.Work;
                double scale = Native.Scale(pinnedMonitor);
                if (initializing || !placed)
                {
                    if (!placed)
                    {
                        leftAligned = topAligned = false;
                        anchorX = area.Right - (int)Math.Round(14 * scale);
                        anchorY = area.Bottom - (int)Math.Round(14 * scale);
                        placed = true;
                    }
                }
                MaxWidth = Math.Max(1, Math.Floor(area.Width / scale));
                MaxHeight = Math.Max(1, Math.Floor(area.Height / scale));
                double contentWidth = Math.Max(1, MaxWidth - 24);
                capPanel.MaxWidth = contentWidth;
                capPanel.CornerRadius = new CornerRadius(16);
                padPanel.Width = Math.Min(360, contentWidth);
                promptPanel.Width = Math.Min(316, contentWidth);
                root.HorizontalAlignment = leftAligned ? HorizontalAlignment.Left : HorizontalAlignment.Right;
                orb.HorizontalAlignment = capPanel.HorizontalAlignment = promptPanel.HorizontalAlignment = warningPanel.HorizontalAlignment = root.HorizontalAlignment;
                UpdateLayout();
                // Measure with the real width budget, then size the window to the content so no
                // control can end up outside the HWND (which is what made 收回 unreachable).
                // Measure unconstrained first: a bordered stack reports a clipped DesiredSize when
                // measured against the previous window width, which hid the right-hand controls.
                root.Measure(new Size(double.PositiveInfinity, Math.Max(1, MaxHeight - 24)));
                Size wanted = root.DesiredSize;
                if (wanted.Width > contentWidth)
                {
                    root.Measure(new Size(contentWidth, Math.Max(1, MaxHeight - 24)));
                    wanted = root.DesiredSize;
                }
                double nextWidth = Math.Min(MaxWidth, Math.Max(1, Math.Ceiling(wanted.Width)));
                double nextHeight = Math.Min(MaxHeight, Math.Max(1, Math.Ceiling(wanted.Height)));
                if (Math.Abs(Width - nextWidth) > 0.5 || Math.Abs(Height - nextHeight) > 0.5 || double.IsNaN(Width) || double.IsNaN(Height))
                {
                    Width = nextWidth;
                    Height = nextHeight;
                    UpdateLayout();
                }
                int w = (int)Math.Ceiling(ActualWidth * scale), h = (int)Math.Ceiling(ActualHeight * scale);
                if (w < 1 || h < 1)
                {
                    w = Math.Max(1, (int)Math.Ceiling(nextWidth * scale));
                    h = Math.Max(1, (int)Math.Ceiling(nextHeight * scale));
                }
                int x = Math.Max(area.Left, Math.Min(Math.Max(area.Left, area.Right - w), leftAligned ? anchorX : anchorX - w));
                int y = Math.Max(area.Top, Math.Min(Math.Max(area.Top, area.Bottom - h), topAligned ? anchorY : anchorY - h));
                // Keep the logical orb anchor stable across capsule/pad width changes, but
                // don't retain off-screen coordinates after monitor removal.
                if (anchorX < area.Left || anchorX > area.Right) anchorX = leftAligned ? x : x + w;
                if (anchorY < area.Top || anchorY > area.Bottom) anchorY = topAligned ? y : y + h;
                Native.Rect current;
                if (!Native.GetWindowRect(hwnd, out current) || current.Left != x || current.Top != y)
                    Native.SetWindowPos(hwnd, IntPtr.Zero, x, y, 0, 0, 0x0015);
            }
            finally { moving = false; }
        }

        private void RestorePlacement()
        {
            // Default to the taskbar monitor; don't query or activate other applications.
            pinnedMonitor = Native.MonitorFromPoint(new Native.Point(), 1);
            try
            {
                if (!File.Exists(placeFile)) return;
                string data;
                using (var input = new FileStream(placeFile, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                {
                    if (input.Length > 4096) return;
                    using (var reader = new StreamReader(input, new UTF8Encoding(false, true))) data = reader.ReadToEnd();
                }
                var state = new JavaScriptSerializer { MaxJsonLength = 4096, RecursionLimit = 4 }.DeserializeObject(data) as Dictionary<string, object>;
                if (Wire.Number(Wire.Get(state, "v"), 0) != 1) return;
                double dx = Wire.Number(Wire.Get(state, "xDip"), -1), dy = Wire.Number(Wire.Get(state, "yDip"), -1);
                if (dx < 0 || dy < 0 || dx > 32768 || dy > 32768) return;
                IntPtr target = Native.FindMonitor(Wire.Text(state, "device"));
                if (target != IntPtr.Zero) pinnedMonitor = target;
                var info = Native.WorkArea(pinnedMonitor);
                if (info.Size == 0) return;
                double scale = Native.Scale(pinnedMonitor);
                leftAligned = Wire.True(state, "left"); topAligned = Wire.True(state, "top");
                int x = Math.Min(Math.Max(0, info.Work.Width - 1), (int)Math.Round(dx * scale));
                int y = Math.Min(Math.Max(0, info.Work.Height - 1), (int)Math.Round(dy * scale));
                anchorX = leftAligned ? info.Work.Left + x : info.Work.Right - x;
                anchorY = topAligned ? info.Work.Top + y : info.Work.Bottom - y;
                placed = true;
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            catch (ArgumentException) { }
            catch (InvalidOperationException) { }
        }

        private void SavePlacement()
        {
            if (!placed || hwnd == IntPtr.Zero) return;
            var monitor = Native.WorkArea(pinnedMonitor);
            if (monitor.Size == 0) return;
            double scale = Native.Scale(pinnedMonitor);
            var area = monitor.Work;
            string temp = placeFile + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                double x = Math.Max(0, (leftAligned ? anchorX - area.Left : area.Right - anchorX) / scale);
                double y = Math.Max(0, (topAligned ? anchorY - area.Top : area.Bottom - anchorY) / scale);
                string data = new JavaScriptSerializer().Serialize(new { v = 1, device = monitor.Device, xDip = x, yDip = y, left = leftAligned, top = topAligned });
                Directory.CreateDirectory(Path.GetDirectoryName(placeFile));
                using (var file = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    byte[] bytes = new UTF8Encoding(false).GetBytes(data + "\n");
                    file.Write(bytes, 0, bytes.Length); file.Flush(true);
                }
                if (File.Exists(placeFile)) File.Replace(temp, placeFile, null);
                else File.Move(temp, placeFile);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            finally { try { File.Delete(temp); } catch (IOException) { } catch (UnauthorizedAccessException) { } }
        }
    }

    internal static class Native
    {
        [StructLayout(LayoutKind.Sequential)] internal struct Point { internal int X, Y; }
        [StructLayout(LayoutKind.Sequential)] internal struct Rect
        { internal int Left, Top, Right, Bottom; internal int Width { get { return Right - Left; } } internal int Height { get { return Bottom - Top; } } }
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] internal struct MonitorInfo
        {
            internal int Size;
            internal Rect Monitor, Work;
            internal int Flags;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] internal string Device;
        }
        private delegate bool MonitorEnum(IntPtr monitor, IntPtr hdc, IntPtr rect, IntPtr data);
        [DllImport("user32.dll")] internal static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] internal static extern bool SetForegroundWindow(IntPtr window);
        [DllImport("user32.dll")] internal static extern bool IsWindowVisible(IntPtr window);
        [DllImport("user32.dll")] internal static extern bool IsIconic(IntPtr window);
        [DllImport("user32.dll")] internal static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
        [DllImport("user32.dll")] internal static extern int GetWindowLong(IntPtr window, int index);
        [DllImport("user32.dll")] internal static extern int SetWindowLong(IntPtr window, int index, int value);
        [DllImport("user32.dll")] internal static extern bool SetWindowPos(IntPtr window, IntPtr insertAfter, int x, int y, int width, int height, uint flags);
        [DllImport("user32.dll")] internal static extern bool GetWindowRect(IntPtr window, out Rect rect);
        [DllImport("user32.dll")] internal static extern bool GetCursorPos(out Point point);
        [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int key);
        [DllImport("user32.dll")] internal static extern IntPtr MonitorFromWindow(IntPtr window, uint flags);
        [DllImport("user32.dll")] internal static extern IntPtr MonitorFromPoint(Point point, uint flags);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
        [DllImport("user32.dll")] private static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr rect, MonitorEnum enumerate, IntPtr data);
        [DllImport("shcore.dll")] private static extern int GetDpiForMonitor(IntPtr monitor, int dpiType, out uint x, out uint y);
        internal static bool Down(int key) { return (GetAsyncKeyState(key) & 0x8000) != 0; }
        internal static MonitorInfo WorkArea(IntPtr monitor)
        {
            var info = new MonitorInfo { Size = Marshal.SizeOf(typeof(MonitorInfo)) };
            if (monitor == IntPtr.Zero || !GetMonitorInfo(monitor, ref info)) return new MonitorInfo();
            return info;
        }
        internal static double Scale(IntPtr monitor)
        {
            uint x, y;
            return GetDpiForMonitor(monitor, 0, out x, out y) == 0 && x > 0 ? x / 96d : 1d;
        }
        internal static IntPtr FindMonitor(string device)
        {
            if (String.IsNullOrEmpty(device)) return IntPtr.Zero;
            IntPtr result = IntPtr.Zero;
            EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate(IntPtr monitor, IntPtr hdc, IntPtr rect, IntPtr data)
            {
                if (!String.Equals(WorkArea(monitor).Device, device, StringComparison.OrdinalIgnoreCase)) return true;
                result = monitor; return false;
            }, IntPtr.Zero);
            return result;
        }
    }
}
