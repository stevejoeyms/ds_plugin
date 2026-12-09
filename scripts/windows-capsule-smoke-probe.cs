// Standalone fixture for windows-capsule-smoke.mjs. Only acts on the supplied child PID/HWND.
using System;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Windows.Automation;

internal static class CapsuleSmokeProbe
{
    private const int ExStyle = -20;
    private const int Topmost = 0x00000008;
    private const int NoActivate = 0x08000000;
    private static readonly IntPtr PerMonitorV2 = new IntPtr(-4);
    private delegate bool WindowCallback(IntPtr hwnd, IntPtr data);

    [StructLayout(LayoutKind.Sequential)]
    private struct Rect { internal int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    private struct MonitorInfo { internal int Size; internal Rect Monitor, Work; internal uint Flags; }

    [DllImport("user32.dll")] private static extern bool EnumThreadWindows(int thread, WindowCallback callback, IntPtr data);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr hwnd, uint command);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern int GetWindowLongW(IntPtr hwnd, int index);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32.dll")] private static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint flags);
    [DllImport("user32.dll", EntryPoint = "GetMonitorInfoW")] private static extern bool GetMonitorInfo(IntPtr monitor, ref MonitorInfo info);
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] private static extern IntPtr GetWindowDpiAwarenessContext(IntPtr hwnd);
    [DllImport("user32.dll")] private static extern bool AreDpiAwarenessContextsEqual(IntPtr first, IntPtr second);

    private static bool Owns(IntPtr hwnd, uint pid)
    {
        uint windowPid;
        return hwnd != IntPtr.Zero && GetWindowThreadProcessId(hwnd, out windowPid) != 0 && windowPid == pid;
    }

    // WPF gives a ShowInTaskbar=false window a hidden owner, so a visible owner is what
    // distinguishes a real top-level helper surface from one of its owned popups.
    private static bool HasVisibleOwner(IntPtr hwnd)
    {
        IntPtr owner = GetWindow(hwnd, 4);
        return owner != IntPtr.Zero && IsWindowVisible(owner);
    }

    private static IntPtr FindWindow(int pid)
    {
        IntPtr result = IntPtr.Zero;
        bool multiple = false;
        using (Process process = Process.GetProcessById(pid))
        {
            foreach (ProcessThread thread in process.Threads)
            {
                EnumThreadWindows(thread.Id, delegate(IntPtr hwnd, IntPtr unused)
                {
                    if (Owns(hwnd, (uint)pid) && IsWindowVisible(hwnd) && !HasVisibleOwner(hwnd))
                    {
                        multiple = result != IntPtr.Zero;
                        result = hwnd;
                        if (multiple) return false;
                    }
                    return true;
                }, IntPtr.Zero);
                if (multiple) break;
            }
        }
        if (multiple || !Owns(result, (uint)pid)) throw new InvalidOperationException("Expected one visible helper HWND without a visible owner.");
        return result;
    }

    private static string RectJson(Rect r)
    {
        return String.Format(CultureInfo.InvariantCulture, "{{\"left\":{0},\"top\":{1},\"right\":{2},\"bottom\":{3}}}", r.Left, r.Top, r.Right, r.Bottom);
    }

    private static string Flag(bool value) { return value ? "true" : "false"; }

    private static void Snapshot(IntPtr hwnd, int pid, IntPtr foreground)
    {
        var monitor = MonitorFromWindow(hwnd, 2);
        var info = new MonitorInfo { Size = Marshal.SizeOf(typeof(MonitorInfo)) };
        Rect bounds;
        uint dpi = GetDpiForWindow(hwnd);
        if (dpi == 0 || !GetWindowRect(hwnd, out bounds) || !GetMonitorInfo(monitor, ref info))
            throw new InvalidOperationException("Could not measure helper bounds and DPI.");
        int style = GetWindowLongW(hwnd, ExStyle);
        Console.WriteLine("{{\"pid\":{0},\"hwnd\":\"{1}\",\"topmost\":{2},\"noActivate\":{3},\"isForeground\":{4}," +
                          "\"dpi\":{5},\"perMonitorV2\":{6},\"bounds\":{7},\"work\":{8}}}",
            pid, hwnd.ToInt64(), Flag((style & Topmost) != 0), Flag((style & NoActivate) != 0), Flag(hwnd == foreground), dpi,
            Flag(AreDpiAwarenessContextsEqual(GetWindowDpiAwarenessContext(hwnd), PerMonitorV2)), RectJson(bounds), RectJson(info.Work));
    }

    private static AutomationElement FindElement(IntPtr hwnd, int pid, ControlType type, string name)
    {
        var root = AutomationElement.FromHandle(hwnd);
        if (root.Current.ProcessId != pid || !Owns(hwnd, (uint)pid))
            throw new InvalidOperationException("UIA root does not belong to the launched helper.");
        var matches = root.FindAll(TreeScope.Descendants, new AndCondition(
            new PropertyCondition(AutomationElement.ProcessIdProperty, pid),
            new PropertyCondition(AutomationElement.ControlTypeProperty, type),
            new PropertyCondition(AutomationElement.NameProperty, name),
            new PropertyCondition(AutomationElement.IsOffscreenProperty, false)));
        if (matches.Count > 1) throw new InvalidOperationException("Ambiguous visible UIA control.");
        return matches.Count == 1 ? matches[0] : null;
    }

    [MTAThread]
    public static int Main(string[] args)
    {
        // Never report another window's title, process, contents, pixels or input.
        IntPtr foreground = GetForegroundWindow();
        try
        {
            if (args.Length == 1 && args[0] == "foreground-token")
            {
                // The driver compares tokens in memory only. They are not part of the report.
                Console.WriteLine(foreground.ToInt64().ToString(CultureInfo.InvariantCulture));
                return 0;
            }
            if (args.Length < 2) return 2;
            int pid = Int32.Parse(args[1], CultureInfo.InvariantCulture);
            if (pid <= 0) return 2;
            if (args.Length == 3 && args[0] == "gone")
            {
                var old = new IntPtr(Int64.Parse(args[2], CultureInfo.InvariantCulture));
                Console.WriteLine(Flag(!Owns(old, (uint)pid)));
                return 0;
            }
            if (SetThreadDpiAwarenessContext(PerMonitorV2) == IntPtr.Zero)
                throw new InvalidOperationException("PerMonitorV2 measurement is unavailable.");
            IntPtr hwnd = FindWindow(pid);
            if (args.Length == 2 && args[0] == "snapshot") { Snapshot(hwnd, pid, foreground); return 0; }
            if (args.Length < 4 || new IntPtr(Int64.Parse(args[2], CultureInfo.InvariantCulture)) != hwnd) return 2;
            if (args.Length == 4 && (args[0] == "invoke" || args[0] == "has-button"))
            {
                var button = FindElement(hwnd, pid, ControlType.Button, args[3]);
                if (args[0] == "has-button") { Console.WriteLine(Flag(button != null)); return 0; }
                if (button == null || !button.Current.IsEnabled) throw new InvalidOperationException("Helper button is not ready.");
                ((InvokePattern)button.GetCurrentPattern(InvokePattern.Pattern)).Invoke();
                return 0;
            }
            if ((args.Length == 4 && args[0] == "get-value") || (args.Length == 5 && args[0] == "set-value"))
            {
                var editor = FindElement(hwnd, pid, ControlType.Edit, args[3]);
                if (editor == null) throw new InvalidOperationException("Helper editor is not available.");
                var value = (ValuePattern)editor.GetCurrentPattern(ValuePattern.Pattern);
                if (args[0] == "get-value") Console.WriteLine(Convert.ToBase64String(System.Text.Encoding.UTF8.GetBytes(value.Current.Value)));
                else value.SetValue(args[4]);
                return 0;
            }
            return 2;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine("Capsule probe: " + error.GetType().Name + ": " + error.Message);
            return 1;
        }
    }
}
