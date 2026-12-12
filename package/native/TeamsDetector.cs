// Read-only Microsoft Teams call probe.
//
// Privacy gate: this file never initialises an audio client, never reads a capture
// buffer, never reads a window title, chat body or participant list. It enumerates
// WASAPI *session state* on the default capture endpoint and matches the owning
// process (or one of its parents) against the Teams executable whitelist.
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace MeetingWorkspace {
    public static class TeamsDetector {
        private const int CaptureFlow = 1, RenderFlow = 0;
        private const int ConsoleRole = 0, CommunicationsRole = 2;
        private const int ActiveState = 1;
        private const int PollMs = 4000;

        private static readonly string[] TeamsNames = { "ms-teams", "ms-teams_update", "teams", "msteams" };

        [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
        private class DeviceEnumerator { }

        [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IDeviceCollection {
            [PreserveSig] int GetCount(out uint count);
            [PreserveSig] int Item(uint index, out IDevice device);
        }

        [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IDevices {
            [PreserveSig] int EnumAudioEndpoints(int flow, uint stateMask, out IDeviceCollection collection);
            [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IDevice device);
            [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IDevice device);
            [PreserveSig] int RegisterEndpointNotificationCallback(IntPtr client);
            [PreserveSig] int UnregisterEndpointNotificationCallback(IntPtr client);
        }

        [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IDevice {
            [PreserveSig] int Activate(ref Guid iid, uint clsContext, IntPtr parameters,
                [MarshalAs(UnmanagedType.Interface)] out IAudioSessionManager2 manager);
            [PreserveSig] int OpenPropertyStore(uint access, out IntPtr store);
            [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
        }

        [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IAudioSessionManager2 {
            [PreserveSig] int GetAudioSessionControl(ref Guid sessionGuid, uint flags, out IntPtr control);
            [PreserveSig] int GetSimpleAudioVolume(ref Guid sessionGuid, uint flags, out IntPtr volume);
            [PreserveSig] int GetSessionEnumerator(out IAudioSessionEnumerator enumerator);
            [PreserveSig] int RegisterSessionNotification(IntPtr notification);
            [PreserveSig] int UnregisterSessionNotification(IntPtr notification);
            [PreserveSig] int RegisterDuckNotification([MarshalAs(UnmanagedType.LPWStr)] string id, IntPtr notification);
            [PreserveSig] int UnregisterDuckNotification(IntPtr notification);
        }

        [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IAudioSessionEnumerator {
            [PreserveSig] int GetCount(out int count);
            [PreserveSig] int GetSession(int index, [MarshalAs(UnmanagedType.Interface)] out IAudioSessionControl2 session);
        }

        // IAudioSessionControl2 extends IAudioSessionControl, so the base vtable slots
        // must be declared first, in order, before the extended members.
        [ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IAudioSessionControl2 {
            [PreserveSig] int GetState(out int state);
            [PreserveSig] int GetDisplayName(out IntPtr name);
            [PreserveSig] int SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string name, ref Guid eventContext);
            [PreserveSig] int GetIconPath(out IntPtr path);
            [PreserveSig] int SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string path, ref Guid eventContext);
            [PreserveSig] int GetGroupingParam(out Guid grouping);
            [PreserveSig] int SetGroupingParam(ref Guid grouping, ref Guid eventContext);
            [PreserveSig] int RegisterAudioSessionNotification(IntPtr notification);
            [PreserveSig] int UnregisterAudioSessionNotification(IntPtr notification);
            [PreserveSig] int GetSessionIdentifier(out IntPtr id);
            [PreserveSig] int GetSessionInstanceIdentifier(out IntPtr id);
            [PreserveSig] int GetProcessId(out uint pid);
            [PreserveSig] int IsSystemSoundsSession();
            [PreserveSig] int SetDuckingPreference([MarshalAs(UnmanagedType.Bool)] bool preference);
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct ProcessEntry {
            internal uint Size;
            internal uint Usage;
            internal uint Pid;
            internal IntPtr DefaultHeap;
            internal uint ModuleId;
            internal uint Threads;
            internal uint ParentPid;
            internal int PriorityClass;
            internal uint Flags;
            [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
            internal string Name;
        }

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool Process32FirstW(IntPtr snapshot, ref ProcessEntry entry);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool Process32NextW(IntPtr snapshot, ref ProcessEntry entry);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool CloseHandle(IntPtr handle);

        private static void Release(object value) {
            if (value != null) { try { Marshal.ReleaseComObject(value); } catch (Exception) { } }
        }

        private static bool IsTeamsName(string name) {
            if (string.IsNullOrEmpty(name)) return false;
            string normalised = name.ToLowerInvariant();
            if (normalised.EndsWith(".exe")) normalised = normalised.Substring(0, normalised.Length - 4);
            for (int i = 0; i < TeamsNames.Length; i++) if (normalised == TeamsNames[i]) return true;
            return normalised.StartsWith("ms-teams.");
        }

        // pid -> (parent pid, executable name), rebuilt once per poll.
        private static Dictionary<uint, KeyValuePair<uint, string>> Snapshot() {
            var map = new Dictionary<uint, KeyValuePair<uint, string>>();
            IntPtr snapshot = CreateToolhelp32Snapshot(0x00000002 /* TH32CS_SNAPPROCESS */, 0);
            if (snapshot == IntPtr.Zero || snapshot == new IntPtr(-1)) return map;
            try {
                var entry = new ProcessEntry();
                entry.Size = (uint)Marshal.SizeOf(typeof(ProcessEntry));
                if (Process32FirstW(snapshot, ref entry)) {
                    do {
                        map[entry.Pid] = new KeyValuePair<uint, string>(entry.ParentPid, entry.Name);
                        entry.Size = (uint)Marshal.SizeOf(typeof(ProcessEntry));
                    } while (Process32NextW(snapshot, ref entry));
                }
            } finally { CloseHandle(snapshot); }
            return map;
        }

        private static bool IsTeamsSessionId(IAudioSessionControl2 session) {
            IntPtr ptr = IntPtr.Zero;
            try {
                if (session.GetSessionIdentifier(out ptr) < 0 || ptr == IntPtr.Zero) return false;
                string sid = Marshal.PtrToStringUni(ptr);
                if (string.IsNullOrEmpty(sid)) return false;
                string lower = sid.ToLowerInvariant();
                return lower.Contains("msteams_8wekyb3d8bbwe") || lower.Contains("ms-teams.exe") ||
                    lower.Contains("msteams.exe") || lower.Contains("\\teams.exe");
            } catch (Exception) {
                return false;
            } finally {
                if (ptr != IntPtr.Zero) Marshal.FreeCoTaskMem(ptr);
            }
        }

        private static bool BelongsToTeams(uint pid, Dictionary<uint, KeyValuePair<uint, string>> processes) {
            uint current = pid;
            var seen = new HashSet<uint>();
            for (int depth = 0; depth < 10 && current != 0 && seen.Add(current); depth++) {
                KeyValuePair<uint, string> entry;
                if (!processes.TryGetValue(current, out entry)) return false;
                if (IsTeamsName(entry.Value)) return true;
                if (entry.Key == current) return false;
                current = entry.Key;
            }
            return false;
        }

        private static bool ProbeDeviceSessions(IDevice device, Dictionary<uint, KeyValuePair<uint, string>> processes, out uint owner) {
            owner = 0;
            if (device == null) return false;
            Guid managerId = typeof(IAudioSessionManager2).GUID;
            IAudioSessionManager2 manager;
            if (device.Activate(ref managerId, 23 /* CLSCTX_ALL */, IntPtr.Zero, out manager) < 0 || manager == null) return false;
            try {
                IAudioSessionEnumerator sessions;
                if (manager.GetSessionEnumerator(out sessions) < 0 || sessions == null) return false;
                try {
                    int count;
                    if (sessions.GetCount(out count) < 0) return false;
                    for (int i = 0; i < count; i++) {
                        IAudioSessionControl2 session;
                        if (sessions.GetSession(i, out session) < 0 || session == null) continue;
                        try {
                            int state;
                            if (session.GetState(out state) < 0 || state != ActiveState) continue;
                            if (session.IsSystemSoundsSession() == 0) continue; // S_OK means system sounds
                            uint pid;
                            if (session.GetProcessId(out pid) < 0 || pid == 0) continue;
                            if (!BelongsToTeams(pid, processes) && !IsTeamsSessionId(session)) continue;
                            owner = pid;
                            return true;
                        } finally { Release(session); }
                    }
                } finally { Release(sessions); }
            } finally { Release(manager); }
            return false;
        }

        private static bool ProbeEndpoint(IDevices devices, Dictionary<uint, KeyValuePair<uint, string>> processes,
            int flow, int role, out uint owner) {
            owner = 0;
            IDevice device = null;
            try {
                if (devices.GetDefaultAudioEndpoint(flow, role, out device) < 0 || device == null) return false;
                return ProbeDeviceSessions(device, processes, out owner);
            } catch (Exception) {
                // One broken endpoint never aborts the probe.
            } finally { Release(device); }
            return false;
        }

        // Main signal: Teams owns an active microphone capture session (still true when the
        // user is soft-muted inside Teams). A plain notification chime never keeps it active.
        private static bool ProbeCapture(Dictionary<uint, KeyValuePair<uint, string>> processes, out uint owner) {
            owner = 0;
            IDevices devices = null;
            IDeviceCollection collection = null;
            try {
                devices = (IDevices)new DeviceEnumerator();
                int[] roles = { ConsoleRole, CommunicationsRole };
                for (int index = 0; index < roles.Length; index++)
                    if (ProbeEndpoint(devices, processes, CaptureFlow, roles[index], out owner)) return true;
                if (devices.EnumAudioEndpoints(CaptureFlow, 1 /* DEVICE_STATE_ACTIVE */, out collection) >= 0 && collection != null) {
                    uint count;
                    if (collection.GetCount(out count) >= 0) {
                        uint limit = count > 16 ? 16 : count;
                        for (uint i = 0; i < limit; i++) {
                            IDevice dev = null;
                            try {
                                if (collection.Item(i, out dev) >= 0 && ProbeDeviceSessions(dev, processes, out owner))
                                    return true;
                            } catch (Exception) {
                            } finally { Release(dev); }
                        }
                    }
                }
            } catch (Exception) {
                return false;
            } finally {
                Release(collection);
                Release(devices);
            }
            return false;
        }

        // Auxiliary signal for a listen-only meeting (no capture session, for example when the
        // OS denies microphone access). Lower confidence, so the host debounces it longer.
        private static bool ProbeRender(Dictionary<uint, KeyValuePair<uint, string>> processes, out uint owner) {
            owner = 0;
            IDevices devices = null;
            try {
                devices = (IDevices)new DeviceEnumerator();
                return ProbeEndpoint(devices, processes, RenderFlow, CommunicationsRole, out owner);
            } catch (Exception) {
                return false;
            } finally { Release(devices); }
        }

        private static volatile bool stopping;

        public static void Run() {
            var reader = new Thread(() => {
                try { while (Console.ReadLine() != null) { } }
                catch (Exception) { }
                stopping = true;
            });
            reader.IsBackground = true;
            reader.Start();
            Console.WriteLine("{\"active\":false,\"pid\":0}");
            Console.Out.Flush();
            while (!stopping) {
                uint owner = 0;
                bool active = false;
                string signal = "capture";
                Dictionary<uint, KeyValuePair<uint, string>> processes = Snapshot();
                try { active = ProbeCapture(processes, out owner); }
                catch (Exception) { active = false; owner = 0; }
                if (!active) {
                    try { if (ProbeRender(processes, out owner)) { active = true; signal = "render"; } }
                    catch (Exception) { active = false; owner = 0; }
                }
                Console.WriteLine("{\"active\":" + (active ? "true" : "false") + ",\"pid\":" + owner +
                    ",\"signal\":\"" + signal + "\"}");
                Console.Out.Flush();
                if (stopping) break;
                Thread.Sleep(PollMs);
            }
        }
    }
}
