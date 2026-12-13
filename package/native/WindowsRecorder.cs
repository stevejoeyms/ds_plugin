// WASAPI COM declarations, mix format parsing, device hot-swap and long-meeting
// guards adapted from scripts/windows-audio-capture.cs in the source repository.
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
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
        private const int CaptureFlow = 1, RenderFlow = 0, CommunicationsRole = 2;
        private const long TicksPerSecond = 10000000;
        private const long ReconnectWindowTicks = 15 * TicksPerSecond;
        private const long ReconnectRetryTicks = TicksPerSecond / 2;
        private const long MinFreeBytesToStart = 256L * 1024 * 1024;
        private const long MinFreeBytesToContinue = 150L * 1024 * 1024;
        private const long RiffLimitBytes = 0xFFFFFFFFL;
        private const double RiffWarnRatio = 0.90;

        private const int E_ACCESSDENIED = unchecked((int)0x80070005);
        private const int ERROR_NOT_FOUND = unchecked((int)0x80070490);
        private const int ERROR_DISK_FULL = unchecked((int)0x80070070);
        private const int AUDCLNT_E_UNSUPPORTED_FORMAT = unchecked((int)0x88890008);
        private const int AUDCLNT_E_ENDPOINT_CREATE_FAILED = unchecked((int)0x8889000F);
        private const int AUDCLNT_E_SERVICE_NOT_RUNNING = unchecked((int)0x88890010);
        private const int AUDCLNT_E_DEVICE_INVALIDATED = unchecked((int)0x88890004);
        private const int AUDCLNT_E_RESOURCES_INVALIDATED = unchecked((int)0x88890026);

        internal static class Faults {
            internal const string PermissionDenied = "RECORDER_PERMISSION_DENIED";
            internal const string NoDevice = "RECORDER_NO_DEVICE";
            internal const string DeviceInvalidated = "RECORDER_DEVICE_INVALIDATED";
            internal const string DeviceLost = "RECORDER_DEVICE_LOST";
            internal const string ServiceUnavailable = "RECORDER_SERVICE_UNAVAILABLE";
            internal const string DiskFull = "RECORDER_DISK_FULL";
            internal const string RiffLimit = "RECORDER_RIFF_LIMIT";
            internal const string CheckpointLocked = "RECORDER_CHECKPOINT_LOCKED";
            internal const string UnsupportedFormat = "RECORDER_UNSUPPORTED_FORMAT";
            internal const string TimestampSkew = "RECORDER_TIMESTAMP_SKEW";
            internal const string TimestampDrift = "RECORDER_TIMESTAMP_DRIFT";
            internal const string Internal = "RECORDER_INTERNAL";
        }

        // Structured, user-safe failure. It derives from IOException so existing callers that
        // already treat a blocked checkpoint or full disk as an I/O fault keep their contract.
        internal sealed class RecorderFault : IOException {
            internal readonly string Code;
            internal RecorderFault(string code, string message) : base(message) { Code = code; }
            internal RecorderFault(string code, string message, Exception inner) : base(message, inner) { Code = code; }
        }

        [StructLayout(LayoutKind.Sequential)]
        internal struct PropertyKey {
            internal Guid FormatId;
            internal int PropertyId;
        }

        [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
        private class DeviceEnumerator { }

        [ComImport, Guid("7991EEC9-7E89-4D85-8390-6C703CEC60C0"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        internal interface IMMNotificationClient {
            [PreserveSig] int OnDeviceStateChanged([MarshalAs(UnmanagedType.LPWStr)] string deviceId, uint newState);
            [PreserveSig] int OnDeviceAdded([MarshalAs(UnmanagedType.LPWStr)] string deviceId);
            [PreserveSig] int OnDeviceRemoved([MarshalAs(UnmanagedType.LPWStr)] string deviceId);
            [PreserveSig] int OnDefaultDeviceChanged(int flow, int role, [MarshalAs(UnmanagedType.LPWStr)] string deviceId);
            [PreserveSig] int OnPropertyValueChanged([MarshalAs(UnmanagedType.LPWStr)] string deviceId, PropertyKey key);
        }

        // Vtable order matters: EnumAudioEndpoints, GetDefaultAudioEndpoint, GetDevice,
        // RegisterEndpointNotificationCallback, UnregisterEndpointNotificationCallback.
        [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IDevices {
            [PreserveSig] int EnumAudioEndpoints(int flow, uint stateMask, out IntPtr collection);
            [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IDevice device);
            [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IDevice device);
            [PreserveSig] int RegisterEndpointNotificationCallback(IMMNotificationClient client);
            [PreserveSig] int UnregisterEndpointNotificationCallback(IMMNotificationClient client);
        }

        // Vtable order: Activate, OpenPropertyStore, GetId.
        [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IDevice {
            [PreserveSig] int Activate(ref Guid iid, uint clsContext, IntPtr parameters,
                [MarshalAs(UnmanagedType.Interface)] out IAudioClient client);
            [PreserveSig] int OpenPropertyStore(uint access, out IPropertyStore store);
            [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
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

        // Same vtable slot as IAudioClient.GetService, typed for services other than capture
        // (the render client for the test tone, the session manager for endpoint liveness).
        [ComImport, Guid("1CB9AD4C-DBFA-4C32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IAudioClientServices {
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
            [PreserveSig] int GetService(ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out object service);
        }

        [ComImport, Guid("F294ACFC-3146-4483-A7BF-ADDCA7C260E2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IRenderClient {
            [PreserveSig] int GetBuffer(uint frames, out IntPtr data);
            [PreserveSig] int ReleaseBuffer(uint frames, uint flags);
        }

        // Session presence lets the system-track watchdog tell "nobody is playing on this
        // endpoint" apart from "audio is claimed here but arrives as silent packets".
        [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface ISessionManager {
            [PreserveSig] int GetAudioSessionControl(IntPtr context, uint flags, out IntPtr control);
            [PreserveSig] int GetSimpleAudioVolume(IntPtr context, uint flags, out IntPtr volume);
            [PreserveSig] int GetSessionEnumerator(out ISessionEnumerator sessions);
            [PreserveSig] int RegisterSessionNotification(IntPtr client);
            [PreserveSig] int UnregisterSessionNotification(IntPtr client);
            [PreserveSig] int RegisterDuckNotification(IntPtr sessionId, IntPtr client);
            [PreserveSig] int UnregisterDuckNotification(IntPtr client);
        }

        [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface ISessionEnumerator {
            [PreserveSig] int GetCount(out int count);
            [PreserveSig] int GetSession(int index, out ISessionControl control);
        }

        [ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface ISessionControl {
            [PreserveSig] int GetState(out int state);
            [PreserveSig] int GetDisplayName(out IntPtr name);
            [PreserveSig] int SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string name, IntPtr context);
            [PreserveSig] int GetIconPath(out IntPtr path);
            [PreserveSig] int SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string path, IntPtr context);
            [PreserveSig] int GetGroupingParam(out Guid group);
            [PreserveSig] int SetGroupingParam(ref Guid group, IntPtr context);
            [PreserveSig] int RegisterAudioSessionNotification(IntPtr client);
            [PreserveSig] int UnregisterAudioSessionNotification(IntPtr client);
            [PreserveSig] int GetSessionIdentifier(out IntPtr id);
            [PreserveSig] int GetSessionInstanceIdentifier(out IntPtr id);
            [PreserveSig] int GetProcessId(out uint processId);
            [PreserveSig] int IsSystemSoundsSession();
            [PreserveSig] int SetDuckingPreference([MarshalAs(UnmanagedType.Bool)] bool enable);
        }

        [ComImport, Guid("C8ADBD64-E71E-48A0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface ICaptureClient {
            [PreserveSig] int GetBuffer(out IntPtr data, out uint frames, out uint flags, out ulong devicePosition, out ulong qpcTime);
            [PreserveSig] int ReleaseBuffer(uint frames);
            [PreserveSig] int GetNextPacketSize(out uint frames);
        }

        // --- Process-loopback capture (Windows 10 2004+). Records exactly what one process
        // (and optionally its children) renders, regardless of which endpoint it plays to.
        // IIDs verified against mmdeviceapi.h (mingw-w64 / NAudio / windows-rs agree):
        //   IActivateAudioInterfaceCompletionHandler = 41D949AB-9862-444A-80F6-C261334DA5EB
        //   IActivateAudioInterfaceAsyncOperation    = 72A22D78-CDE4-431D-B8CC-843A71199B6D
        [ComImport, Guid("41D949AB-9862-444A-80F6-C261334DA5EB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        internal interface IActivateCompletionHandler {
            [PreserveSig] int ActivateCompleted(IActivateAsyncOperation operation);
        }

        [ComImport, Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        internal interface IActivateAsyncOperation {
            [PreserveSig] int GetActivateResult(out int result, [MarshalAs(UnmanagedType.IUnknown)] out object activated);
        }

        [DllImport("mmdevapi.dll", ExactSpelling = true, CharSet = CharSet.Unicode)]
        private static extern int ActivateAudioInterfaceAsync(
            [MarshalAs(UnmanagedType.LPWStr)] string deviceInterfacePath,
            ref Guid riid,
            IntPtr activationParams,
            IActivateCompletionHandler completionHandler,
            out IActivateAsyncOperation activationOperation);

        // AUDIOCLIENT_ACTIVATION_PARAMS with AUDIOCLIENT_PROCESS_LOOPBACK_PARAMS.
        // PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE = 0, EXCLUDE = 1.
        [StructLayout(LayoutKind.Sequential)]
        private struct ProcessLoopbackParams {
            internal uint TargetProcessId;
            internal uint ProcessLoopbackMode;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct ActivationParams {
            internal uint ActivationType; // AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK = 1
            internal ProcessLoopbackParams Loopback;
        }

        // PROPVARIANT of type VT_BLOB (65) carrying the activation params.
        [StructLayout(LayoutKind.Sequential)]
        private struct PropVariantBlob {
            internal ushort vt;
            private ushort r1, r2, r3;
            internal int cbSize;
            internal IntPtr pBlobData;
        }

        // IAgileObject is the WinRT agility marker. ActivateAudioInterfaceAsync rejects handlers
        // that do not expose it with E_ILLEGAL_METHOD_CALL, even when IMarshal says free-threaded.
        [ComImport, Guid("94EA2B94-E9CC-49E0-C0FF-EE64CA8F5B90"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        internal interface IAgileObject { }

        // IMarshal (00000003-0000-0000-C000-000000000046): forwarding every method to the
        // free-threaded marshaler makes the handler agile, which ActivateAudioInterfaceAsync
        // requires — a non-agile handler is rejected with E_ILLEGAL_METHOD_CALL (0x8000000E).
        [ComImport, Guid("00000003-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IMarshal {
            [PreserveSig] int GetUnmarshalClass(ref Guid riid, IntPtr pv, uint dwDestContext, IntPtr pvDestContext, uint mshlflags, out Guid clsid);
            [PreserveSig] int GetMarshalSizeMax(ref Guid riid, IntPtr pv, uint dwDestContext, IntPtr pvDestContext, uint mshlflags, out uint size);
            [PreserveSig] int MarshalInterface(IntPtr pStm, ref Guid riid, IntPtr pv, uint dwDestContext, IntPtr pvDestContext, uint mshlflags);
            [PreserveSig] int UnmarshalInterface(IntPtr pStm, ref Guid riid, out IntPtr ppv);
            [PreserveSig] int ReleaseMarshalData(IntPtr pStm);
            [PreserveSig] int DisconnectObject(uint dwReserved);
        }

        [DllImport("combase.dll")]
        private static extern int CoCreateFreeThreadedMarshaler(IntPtr punkOuter, out IntPtr ppunkMarshal);

        [ComVisible(true)]
        [ClassInterface(ClassInterfaceType.None)]
        internal sealed class ActivationHandler : IActivateCompletionHandler, IMarshal, IAgileObject {
            private readonly ManualResetEvent done = new ManualResetEvent(false);
            internal int Result = unchecked((int)0x80004005); // E_FAIL until the callback lands
            internal object Activated;
            private IMarshal ftm;
            private IMarshal Ftm {
                get {
                    if (ftm == null) {
                        IntPtr ptr;
                        Check(CoCreateFreeThreadedMarshaler(IntPtr.Zero, out ptr), "process-loopback: create free-threaded marshaler");
                        ftm = (IMarshal)Marshal.GetObjectForIUnknown(ptr);
                        Marshal.Release(ptr);
                    }
                    return ftm;
                }
            }
            public int ActivateCompleted(IActivateAsyncOperation operation) {
                try {
                    int hr = operation.GetActivateResult(out Result, out Activated);
                        if (hr < 0) Result = hr;
                } catch (Exception) {
                    Result = unchecked((int)0x80004005);
                } finally { done.Set(); }
                return 0;
            }
            internal bool Wait(int timeoutMs) { return done.WaitOne(timeoutMs); }
            public int GetUnmarshalClass(ref Guid riid, IntPtr pv, uint dwDestContext, IntPtr pvDestContext, uint mshlflags, out Guid clsid) {
                return Ftm.GetUnmarshalClass(ref riid, pv, dwDestContext, pvDestContext, mshlflags, out clsid);
            }
            public int GetMarshalSizeMax(ref Guid riid, IntPtr pv, uint dwDestContext, IntPtr pvDestContext, uint mshlflags, out uint size) {
                return Ftm.GetMarshalSizeMax(ref riid, pv, dwDestContext, pvDestContext, mshlflags, out size);
            }
            public int MarshalInterface(IntPtr pStm, ref Guid riid, IntPtr pv, uint dwDestContext, IntPtr pvDestContext, uint mshlflags) {
                return Ftm.MarshalInterface(pStm, ref riid, pv, dwDestContext, pvDestContext, mshlflags);
            }
            public int UnmarshalInterface(IntPtr pStm, ref Guid riid, out IntPtr ppv) {
                return Ftm.UnmarshalInterface(pStm, ref riid, out ppv);
            }
            public int ReleaseMarshalData(IntPtr pStm) { return Ftm.ReleaseMarshalData(pStm); }
            public int DisconnectObject(uint dwReserved) { return Ftm.DisconnectObject(dwReserved); }
        }

        // Meeting clients whose render audio we want. Electron/WebView hosts spawn child
        // processes that own the audio, so always include the whole process tree.
        private static readonly string[] MeetingProcessNames = {
            "ms-teams", "msteams", "Teams", "Zoom", "CptHost", "zWebviewWnd",
            "wemeetapp", "TencentMeeting", "WeMeetApp", "DingTalk", "wxwork", "WXWork",
            "webex", "WebexHost", "feishu", "Lark", "voovmeeting", "VoovMeeting",
        };

        // Finds a running meeting client. Returns 0 when none is found. When several run,
        // prefer the one with a main window (the actual meeting UI).
        public static uint FindMeetingProcess(out string foundName) {
            foundName = null;
            uint best = 0;
            foreach (string name in MeetingProcessNames) {
                Process[] matches;
                try { matches = Process.GetProcessesByName(name); }
                catch (Exception) { continue; }
                foreach (Process p in matches) {
                    try {
                        uint pid = (uint)p.Id;
                        bool hasWindow = false;
                        try { hasWindow = p.MainWindowHandle != IntPtr.Zero; } catch (Exception) { }
                        if (best == 0 || hasWindow) {
                            best = pid;
                            foundName = name;
                            if (hasWindow) return best;
                        }
                    } catch (Exception) { }
                    finally { try { p.Dispose(); } catch (Exception) { } }
                }
            }
            return best;
        }

        // Activates the process-loopback virtual device and returns a ready IAudioClient.
        private static IAudioClient ActivateProcessLoopback(uint processId, bool includeTree, int timeoutMs) {
            IntPtr paramsPtr = IntPtr.Zero, blobPtr = IntPtr.Zero;
            IActivateAsyncOperation operation = null;
            try {
                var args = new ActivationParams {
                    ActivationType = 1,
                    Loopback = new ProcessLoopbackParams {
                        TargetProcessId = processId,
                        ProcessLoopbackMode = includeTree ? 0u : 1u,
                    },
                };
                paramsPtr = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(ActivationParams)));
                Marshal.StructureToPtr(args, paramsPtr, false);
                var blob = new PropVariantBlob { vt = 65, cbSize = Marshal.SizeOf(typeof(ActivationParams)), pBlobData = paramsPtr };
                blobPtr = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(PropVariantBlob)));
                Marshal.StructureToPtr(blob, blobPtr, false);
                var handler = new ActivationHandler();
                Guid audioId = typeof(IAudioClient).GUID;
                Check(ActivateAudioInterfaceAsync("VAD\\Process_Loopback", ref audioId, blobPtr, handler, out operation),
                    "process-loopback: activate");
                if (!handler.Wait(timeoutMs))
                    throw new RecorderFault(Faults.Internal, "process-loopback: activation timed out");
                Check(handler.Result, "process-loopback: activation result");
                IAudioClient client = handler.Activated as IAudioClient;
                if (client == null)
                    throw new RecorderFault(Faults.Internal, "process-loopback: activation returned no audio client");
                return client;
            } finally {
                if (operation != null) { try { Release(operation); } catch (Exception) { } }
                if (blobPtr != IntPtr.Zero) Marshal.FreeHGlobal(blobPtr);
                if (paramsPtr != IntPtr.Zero) Marshal.FreeHGlobal(paramsPtr);
            }
        }

        // Community implementation of the Core Audio endpoint callback. It only raises flags;
        // the capture thread owns every audio call, file write and stdout line.
        [ComVisible(true)]
        [ClassInterface(ClassInterfaceType.None)]
        internal sealed class DeviceWatcher : IMMNotificationClient {
            private int captureChanged, renderChanged, renderTopology;
            internal bool TakeCapture() { return Interlocked.Exchange(ref captureChanged, 0) != 0; }
            internal bool TakeRender() { return Interlocked.Exchange(ref renderChanged, 0) != 0; }
            internal bool TakeRenderTopology() { return Interlocked.Exchange(ref renderTopology, 0) != 0; }
            private void Changed(int flow) {
                if (flow == CaptureFlow) Interlocked.Exchange(ref captureChanged, 1);
                else if (flow == RenderFlow) Interlocked.Exchange(ref renderChanged, 1);
            }
            // A render endpoint appearing, disappearing or changing state (a headset plugged in,
            // Bluetooth switching profile) changes which outputs exist, not just the default.
            private void Topology(string deviceId) {
                if (deviceId != null && deviceId.StartsWith("{0.0.0.", StringComparison.OrdinalIgnoreCase))
                    Interlocked.Exchange(ref renderTopology, 1);
            }
            public int OnDeviceStateChanged(string deviceId, uint newState) { Topology(deviceId); return 0; }
            public int OnDeviceAdded(string deviceId) { Topology(deviceId); return 0; }
            public int OnDeviceRemoved(string deviceId) { Topology(deviceId); return 0; }
            public int OnDefaultDeviceChanged(int flow, int role, string deviceId) {
                // Only the console-role default matters: it is the endpoint the recorder follows.
                if (role == ConsoleRole) Changed(flow);
                return 0;
            }
            public int OnPropertyValueChanged(string deviceId, PropertyKey key) { return 0; }
        }

        // --- Endpoint inventory (settings UI + probe mode). Names stay on the host; the
        // capture stdout contract still never prints a device name. ---
        [StructLayout(LayoutKind.Sequential)]
        private struct PropVariant { internal ushort vt; private ushort r1, r2, r3; internal IntPtr pointer; }

        [ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IPropertyStore {
            [PreserveSig] int GetCount(out uint count);
            [PreserveSig] int GetAt(uint index, out PropertyKey key);
            [PreserveSig] int GetValue(ref PropertyKey key, out PropVariant value);
            [PreserveSig] int SetValue(ref PropertyKey key, ref PropVariant value);
            [PreserveSig] int Commit();
        }

        [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IDeviceCollection {
            [PreserveSig] int GetCount(out uint count);
            [PreserveSig] int Item(uint index, out IDevice device);
        }

        private static string DeviceNameOf(IDevice device) { return DeviceName(device); }

        private static string DeviceName(IDevice device) {
            IPropertyStore store = null;
            try {
                if (device.OpenPropertyStore(0 /* STGM_READ */, out store) < 0 || store == null) return string.Empty;
                // PKEY_Device_FriendlyName {a45c254e-df1c-4efd-8020-67d146a850e0}, pid 14
                var key = new PropertyKey { FormatId = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"), PropertyId = 14 };
                PropVariant value;
                if (store.GetValue(ref key, out value) < 0 || value.vt != 31 || value.pointer == IntPtr.Zero) return string.Empty;
                string name = Marshal.PtrToStringUni(value.pointer);
                Marshal.FreeCoTaskMem(value.pointer);
                return name ?? string.Empty;
            } catch (Exception) { return string.Empty; }
            finally { Release(store); }
        }

        private static string DefaultEndpointId(IDevices enumerator, int flow, int role) {
            IDevice device = null;
            try {
                if (enumerator.GetDefaultAudioEndpoint(flow, role, out device) < 0 || device == null) return null;
                string id;
                return device.GetId(out id) >= 0 ? id : null;
            } catch (Exception) { return null; }
            finally { Release(device); }
        }

        // Read-only inventory: one JSON line with active render/capture endpoints and the
        // console/communications defaults. Used by the settings page and the level probe.
        public static void ListDevices() {
            IDevices enumerator = (IDevices)new DeviceEnumerator();
            try {
                var parts = new List<string>();
                for (int flow = 0; flow < 2; flow++) {
                    var items = new List<string>();
                    IntPtr collectionPtr;
                    int hr = enumerator.EnumAudioEndpoints(flow, 1 /* DEVICE_STATE_ACTIVE */, out collectionPtr);
                    if (hr >= 0 && collectionPtr != IntPtr.Zero) {
                        IDeviceCollection collection = null;
                        try {
                            collection = (IDeviceCollection)Marshal.GetObjectForIUnknown(collectionPtr);
                            uint count;
                            Check(collection.GetCount(out count), "endpoint count");
                            for (uint i = 0; i < count; i++) {
                                IDevice device;
                                Check(collection.Item(i, out device), "endpoint item");
                                try {
                                    string id;
                                    Check(device.GetId(out id), "endpoint id");
                                    items.Add("{\"id\":" + Quote(id) + ",\"name\":" + Quote(DeviceName(device)) + "}");
                                } finally { Release(device); }
                            }
                        } finally {
                            Release(collection);
                            Marshal.Release(collectionPtr);
                        }
                    }
                    string key = flow == RenderFlow ? "render" : "capture";
                    parts.Add("\"" + key + "\":[" + string.Join(",", items) + "]");
                    parts.Add("\"" + key + "DefaultConsole\":" + Quote(DefaultEndpointId(enumerator, flow, ConsoleRole) ?? string.Empty));
                    parts.Add("\"" + key + "DefaultCommunications\":" + Quote(DefaultEndpointId(enumerator, flow, CommunicationsRole) ?? string.Empty));
                }
                Console.WriteLine("devices {" + string.Join(",", parts) + "}");
                Console.Out.Flush();
            } finally { Release(enumerator); }
        }

        [DllImport("mfplat.dll")]
        private static extern int MFStartup(uint version, uint flags);

        [DllImport("mfplat.dll")]
        private static extern int MFShutdown();

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern IntPtr CreateEvent(IntPtr attrs, bool manualReset, bool initialState, string name);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);

        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool CloseHandle(IntPtr handle);

        [DllImport("kernel32.dll")]
        private static extern bool QueryPerformanceCounter(out long value);

        [DllImport("kernel32.dll")]
        private static extern bool QueryPerformanceFrequency(out long value);

        private static readonly long QpcFrequency = ReadFrequency();

        private static long ReadFrequency() {
            long value;
            if (QueryPerformanceFrequency(out value) && value > 0) return value;
            return Math.Max(1, Stopwatch.Frequency);
        }

        private static long Now() {
            long counter;
            if (QueryPerformanceCounter(out counter) && counter >= 0)
                return counter / QpcFrequency * TicksPerSecond + counter % QpcFrequency * TicksPerSecond / QpcFrequency;
            long ticks = Stopwatch.GetTimestamp();
            return ticks / Stopwatch.Frequency * TicksPerSecond + ticks % Stopwatch.Frequency * TicksPerSecond / Stopwatch.Frequency;
        }

        private static string Ms(long ticks) { return (ticks / 10000m).ToString(CultureInfo.InvariantCulture); }

        private static string CodeFor(int hr) {
            if (hr == E_ACCESSDENIED) return Faults.PermissionDenied;
            if (hr == ERROR_NOT_FOUND || hr == AUDCLNT_E_ENDPOINT_CREATE_FAILED) return Faults.NoDevice;
            if (hr == AUDCLNT_E_DEVICE_INVALIDATED || hr == AUDCLNT_E_RESOURCES_INVALIDATED) return Faults.DeviceInvalidated;
            if (hr == AUDCLNT_E_SERVICE_NOT_RUNNING) return Faults.ServiceUnavailable;
            if (hr == ERROR_DISK_FULL) return Faults.DiskFull;
            if (hr == AUDCLNT_E_UNSUPPORTED_FORMAT) return Faults.UnsupportedFormat;
            return Faults.Internal;
        }

        private static bool DeviceLost(int hr) {
            return hr == AUDCLNT_E_DEVICE_INVALIDATED || hr == AUDCLNT_E_RESOURCES_INVALIDATED;
        }

        private static void Check(int hr, string action) {
            if (hr >= 0) return;
            string code = CodeFor(hr);
            throw new RecorderFault(code, action + " failed (HRESULT 0x" + hr.ToString("X8") + ")");
        }

        private static void Release(object value) { if (value != null) Marshal.ReleaseComObject(value); }

        private sealed class Format : IEquatable<Format> {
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

            private Format(int rate, int channels, int bits, bool isFloat) {
                Tag = isFloat ? 3 : 1;
                Rate = rate;
                Channels = channels;
                Bits = bits;
                IsFloat = isFloat;
                Align = channels * (bits / 8);
                Bytes = Build(rate, channels, bits, isFloat);
            }

            private static byte[] Build(int rate, int channels, int bits, bool isFloat) {
                // WAVEFORMATEX: 16 bytes for PCM, 18 bytes (cbSize = 0) for IEEE float.
                byte[] bytes = new byte[isFloat ? 18 : 16];
                BitConverter.GetBytes((ushort)(isFloat ? 3 : 1)).CopyTo(bytes, 0);
                BitConverter.GetBytes((ushort)channels).CopyTo(bytes, 2);
                BitConverter.GetBytes(rate).CopyTo(bytes, 4);
                BitConverter.GetBytes(rate * channels * (bits / 8)).CopyTo(bytes, 8);
                BitConverter.GetBytes((ushort)(channels * (bits / 8))).CopyTo(bytes, 12);
                BitConverter.GetBytes((ushort)bits).CopyTo(bytes, 14);
                if (isFloat) BitConverter.GetBytes((ushort)0).CopyTo(bytes, 16);
                return bytes;
            }

            // Process-loopback clients do not implement GetMixFormat; the caller must supply a
            // format and let WASAPI auto-convert (AUTOCONVERTPCM | SRC_DEFAULT_QUALITY).
            internal static Format FixedPcm(int rate, int channels, int bits) { return new Format(rate, channels, bits, false); }

            internal static Format FromMixFormat(IntPtr pointer) {
                int tag = (ushort)Marshal.ReadInt16(pointer, 0);
                int size = 18 + (ushort)Marshal.ReadInt16(pointer, 16);
                byte[] bytes = new byte[tag == 1 ? 16 : size];
                Marshal.Copy(pointer, bytes, 0, bytes.Length);
                return new Format(bytes);
            }

            // Cap the on-disk WAV at 48 kHz / 2 channels so a 7.1 32-bit endpoint cannot
            // reach the 4 GiB RIFF ceiling inside a 90-minute meeting.
            internal static Format Cap(Format source) {
                int rate = Math.Min(source.Rate, 48000);
                int channels = Math.Min(source.Channels, 2);
                int bits = source.IsFloat ? Math.Min(source.Bits, 32) : source.Bits;
                if (rate == source.Rate && channels == source.Channels && bits == source.Bits) return source;
                return new Format(rate, channels, bits, source.IsFloat);
            }

            public bool Equals(Format other) {
                return other != null && Rate == other.Rate && Channels == other.Channels &&
                    Bits == other.Bits && IsFloat == other.IsFloat;
            }
            public override bool Equals(object value) { return Equals(value as Format); }
            public override int GetHashCode() { return Rate ^ (Channels << 8) ^ (Bits << 16) ^ (IsFloat ? 1 : 0); }
            public override string ToString() {
                return Rate.ToString(CultureInfo.InvariantCulture) + "Hz/" + Channels + "ch/" + Bits + "bit/" + (IsFloat ? "float" : "pcm");
            }

            internal static float ReadSample(byte[] source, int offset, Format format) {
                if (format.IsFloat) {
                    if (format.Bits == 64) return (float)BitConverter.ToDouble(source, offset);
                    return BitConverter.ToSingle(source, offset);
                }
                int bits = format.Bits;
                if (bits == 8) return (source[offset] - 128) / 128f;
                if (bits == 16) return BitConverter.ToInt16(source, offset) / 32768f;
                if (bits == 24) {
                    int value = source[offset] | (source[offset + 1] << 8) | (source[offset + 2] << 16);
                    if ((value & 0x800000) != 0) value |= unchecked((int)0xFF000000);
                    return value / 8388608f;
                }
                return BitConverter.ToInt32(source, offset) / 2147483648f;
            }
        }

        // Dependency-free linear resampler + channel mapper + sample format converter.
        // It upgrades a hot-swapped endpoint packet to the locked file format so a meeting
        // still produces exactly one microphone.wav and one system-playback.wav.
        private sealed class Resampler {
            private readonly Format from, to;
            private readonly double step;
            private readonly int[][] mapFrom;
            private readonly float[][] mapWeight;
            private float[] work = new float[0];
            private float[] previous;
            private byte[] output = new byte[0];
            private double carry;
            private long converted;

            internal Resampler(Format from, Format to) {
                this.from = from;
                this.to = to;
                step = (double)from.Rate / to.Rate;
                previous = new float[from.Channels];
                int targets = to.Channels;
                mapFrom = new int[targets][];
                mapWeight = new float[targets][];
                for (int channel = 0; channel < targets; channel++) {
                    if (from.Channels == targets) {
                        mapFrom[channel] = new int[] { channel }; mapWeight[channel] = new float[] { 1f };
                    } else if (targets == 1) {
                        mapFrom[channel] = new int[from.Channels]; mapWeight[channel] = new float[from.Channels];
                        for (int i = 0; i < from.Channels; i++) { mapFrom[channel][i] = i; mapWeight[channel][i] = 1f / from.Channels; }
                    } else if (from.Channels > targets) {
                        int count = 0;
                        for (int i = 0; i < from.Channels; i++) if (i % targets == channel) count++;
                        mapFrom[channel] = new int[count]; mapWeight[channel] = new float[count];
                        int at = 0;
                        for (int i = 0; i < from.Channels; i++) if (i % targets == channel) { mapFrom[channel][at] = i; mapWeight[channel][at] = 1f / count; at++; }
                    } else {
                        mapFrom[channel] = new int[] { channel % from.Channels }; mapWeight[channel] = new float[] { 1f };
                    }
                }
            }

            internal long Conversions { get { return converted; } }

            private static float Read(byte[] source, int offset, Format format) {
                return Format.ReadSample(source, offset, format);
            }

            private static void Write(byte[] target, int offset, Format format, float value) {
                if (value > 1f) value = 1f; else if (value < -1f) value = -1f;
                if (format.IsFloat) { BitConverter.GetBytes(value).CopyTo(target, offset); return; }
                int bits = format.Bits;
                if (bits == 8) { target[offset] = (byte)(value * 127f + 128f); return; }
                if (bits == 16) { BitConverter.GetBytes((short)(value * 32767f)).CopyTo(target, offset); return; }
                if (bits == 24) {
                    int sample = (int)(value * 8388607f);
                    target[offset] = (byte)(sample & 0xFF);
                    target[offset + 1] = (byte)((sample >> 8) & 0xFF);
                    target[offset + 2] = (byte)((sample >> 16) & 0xFF);
                    return;
                }
                BitConverter.GetBytes((int)(value * 2147483647f)).CopyTo(target, offset);
            }

            internal byte[] Convert(byte[] source, int frames, out int outputFrames) {
                outputFrames = 0;
                if (frames <= 0) return output;
                int sourceChannels = from.Channels, targetChannels = to.Channels;
                int need = (frames + 1) * sourceChannels;
                if (work.Length < need) work = new float[need];
                Array.Copy(previous, 0, work, 0, sourceChannels);
                for (int frame = 0; frame < frames; frame++)
                    for (int channel = 0; channel < sourceChannels; channel++)
                        work[sourceChannels + frame * sourceChannels + channel] =
                            Read(source, (frame * sourceChannels + channel) * (from.Bits / 8), from);
                int capacity = (int)Math.Ceiling(frames * (double)to.Rate / from.Rate) + 2;
                int bytes = capacity * to.Align;
                if (output.Length < bytes) output = new byte[bytes];
                int count = 0;
                int last = frames - 1;
                double position = carry;
                while (position <= last && count < capacity) {
                    int low = (int)Math.Floor(position);
                    if (low < -1) low = -1;
                    double fraction = position - low;
                    int high = low + 1 <= last ? low + 1 : low;
                    int offset = count * to.Align;
                    for (int channel = 0; channel < targetChannels; channel++) {
                        float value = 0f;
                        int[] indices = mapFrom[channel];
                        float[] weights = mapWeight[channel];
                        for (int i = 0; i < indices.Length; i++) {
                            int index = indices[i];
                            float a = work[sourceChannels + low * sourceChannels + index];
                            float b = work[sourceChannels + high * sourceChannels + index];
                            value += (a + (b - a) * (float)fraction) * weights[i];
                        }
                        Write(output, offset + channel * (to.Bits / 8), to, value);
                    }
                    count++;
                    position += step;
                }
                carry = position - frames;
                if (carry < -1) carry = -1;
                Array.Copy(work, sourceChannels + last * sourceChannels, previous, 0, sourceChannels);
                converted++;
                outputFrames = count;
                return output;
            }
        }

        // What the capture loop and the probe need from a system track. Track keeps its proven
        // single-endpoint surface and is exposed through TrackStream; OutputFollow implements it
        // with every active render endpoint at once.
        private interface IStream : IDisposable {
            Format Target { get; }
            string DeviceId { get; }
            string DeviceName { get; }
            bool IsCommunications { get; }
            int SessionCount { get; }
            bool OnlySilence { get; }
            long NonSilentPackets { get; }
            bool Lost { get; }
            bool Degraded { get; }
            bool UsedFallback { get; }
            bool CommEndpointDiffers { get; }
            bool Resampled { get; }
            int Switches { get; }
            long LostSince { get; }
            long NextAttempt { get; set; }
            Func<string> MetadataExtra { get; }
            bool TryReopen();
            void MarkLost(long at);
            void MarkDegraded();
            bool Start();
            void Stop();
            bool Drain(Action<byte[], int, uint, ulong> append);
            double TakeRms();
            void RefreshSessions();
            string TelemetryState();
        }

        private sealed class TrackStream : IStream {
            private readonly Track track;
            internal TrackStream(Track track) { this.track = track; }
            public Format Target { get { return track.Target; } }
            public string DeviceId { get { return track.DeviceId; } }
            public string DeviceName { get { return track.DeviceName; } }
            public bool IsCommunications { get { return track.IsCommunications; } }
            public int SessionCount { get { return track.SessionCount; } }
            public bool OnlySilence { get { return track.OnlySilence; } }
            public long NonSilentPackets { get { return track.NonSilentPackets; } }
            public bool Lost { get { return track.Lost; } }
            public bool Degraded { get { return track.Degraded; } }
            public bool UsedFallback { get { return track.UsedFallback; } }
            public bool CommEndpointDiffers { get { return track.CommEndpointDiffers; } }
            public bool Resampled { get { return track.Resampled; } }
            public int Switches { get { return track.Switches; } }
            public long LostSince { get { return track.LostSince; } }
            public long NextAttempt { get { return track.NextAttempt; } set { track.NextAttempt = value; } }
            public Func<string> MetadataExtra { get { return track.MetadataExtra; } }
            public bool TryReopen() { return track.TryReopen(); }
            public void MarkLost(long at) { track.MarkLost(at); }
            public void MarkDegraded() { track.MarkDegraded(); }
            public bool Start() { return track.Start(); }
            public void Stop() { track.Stop(); }
            public bool Drain(Action<byte[], int, uint, ulong> append) { return track.Drain(append); }
            public double TakeRms() { return track.TakeRms(); }
            public void RefreshSessions() { track.RefreshSessions(); }
            public string TelemetryState() { return track.TelemetryState(); }
            public void Dispose() { track.Dispose(); }
        }

        private sealed class Track : IDisposable {
            private readonly string name;
            private readonly bool loopback;
            private readonly string preferredId;
            private readonly bool followCommunications;
            private readonly uint processPid; // >0 = process-loopback mode instead of endpoint capture
            // forced locks the file format so several outputs can share one track; strict never
            // falls back to the console default (an output that cannot be captured is simply absent).
            private readonly Format forced;
            private readonly bool strict;
            private IntPtr processEvent = IntPtr.Zero;
            private IDevices enumerator;
            private IAudioClient audio;
            private ICaptureClient capture;
            private Format source;
            private Resampler resampler;
            private byte[] packet = new byte[0];
            private bool started, lost, degraded, commDiffers, usedFallback;
            private long lostSince, nextAttempt;
            private int switches;
            private double rmsTotal;
            private long rmsFrames;
            internal Format Target { get; private set; }
            internal string DeviceId { get; private set; }
            // preferredId pins an explicit endpoint ("" = follow the Windows default).
            // followCommunications is the "auto" render policy: prefer the communications
            // endpoint (where Teams/Zoom route call audio) and fall back to console.
            internal Track(IDevices enumerator, bool loopback, string preferredId, bool followCommunications)
                : this(enumerator, loopback, preferredId, followCommunications, 0) { }

            internal Track(IDevices enumerator, bool loopback, string preferredId, bool followCommunications, uint processPid)
                : this(enumerator, loopback, preferredId, followCommunications, processPid, null, false) { }

            internal Track(IDevices enumerator, bool loopback, string preferredId, bool followCommunications, uint processPid, Format forced, bool strict) {
                this.enumerator = enumerator;
                this.loopback = loopback;
                this.preferredId = string.IsNullOrEmpty(preferredId) ? null : preferredId;
                this.followCommunications = followCommunications;
                this.processPid = processPid;
                this.forced = forced;
                this.strict = strict;
                name = loopback ? "system-playback" : "microphone";
                Open(true);
            }

            internal bool Lost { get { return lost; } }
            internal bool Degraded { get { return degraded; } }
            internal bool UsedFallback { get { return usedFallback; } }
            internal long LostSince { get { return lostSince; } }
            internal long NextAttempt { get { return nextAttempt; } set { nextAttempt = value; } }
            internal int Switches { get { return switches; } }
            internal bool Resampled { get { return resampler != null; } }
            internal bool CommEndpointDiffers { get { return commDiffers; } }
            // Which endpoint we really opened, whether it is the communications endpoint, how
            // many audio sessions sit on it and whether any non-silent audio ever arrived.
            // Silent packets alone must never look healthy.
            internal string DeviceName = string.Empty;
            internal bool IsCommunications { get; private set; }
            internal int SessionCount { get; private set; }
            private long nonSilentPackets, silentPackets;
            internal bool OnlySilence { get { return silentPackets > 0 && nonSilentPackets == 0; } }
            internal long NonSilentPackets { get { return nonSilentPackets; } }
            internal long TotalPackets { get { return nonSilentPackets + silentPackets; } }
            internal void RefreshSessions() {
                if (!loopback || audio == null || processPid > 0) return;
                ISessionManager manager = null;
                ISessionEnumerator sessions = null;
                try {
                    Guid managerId = typeof(ISessionManager).GUID;
                    object service;
                    if (((IAudioClientServices)audio).GetService(ref managerId, out service) < 0 || service == null) return;
                    manager = (ISessionManager)service;
                    if (manager.GetSessionEnumerator(out sessions) < 0 || sessions == null) return;
                    int count;
                    if (sessions.GetCount(out count) < 0) return;
                    int active = 0;
                    for (int i = 0; i < count; i++) {
                        ISessionControl control;
                        if (sessions.GetSession(i, out control) < 0 || control == null) continue;
                        try {
                            int state;
                            // AudioSessionStateExpired == 2: a stale session is not "in use".
                            if (control.GetState(out state) >= 0 && state != 2) active++;
                        } finally { Release(control); }
                    }
                    SessionCount = active;
                } catch (Exception) {
                    // Session accounting is diagnostic only; never fail a recording over it.
                } finally {
                    Release(sessions);
                    Release(manager);
                }
            }

            internal double TakeRms() {
                if (rmsFrames == 0) return 0;
                double value = Math.Sqrt(rmsTotal / rmsFrames);
                rmsTotal = 0; rmsFrames = 0;
                return value;
            }

            private void Close() {
                try { if (started && audio != null) audio.Stop(); }
                catch { }
                started = false;
                try { Release(capture); } catch { }
                try { Release(audio); } catch { }
                capture = null;
                audio = null;
                if (processEvent != IntPtr.Zero) { CloseHandle(processEvent); processEvent = IntPtr.Zero; }
            }

            // Endpoint resolution order: explicit pin > auto-communications (render only) >
            // console default. A pinned or auto-selected endpoint that cannot open falls back
            // to the console default once per open, so a stale settings id never kills a meeting.
            private IDevice ResolveEndpoint() {
                int flow = loopback ? RenderFlow : CaptureFlow;
                if (preferredId != null) {
                    IDevice pinned;
                    if (enumerator.GetDevice(preferredId, out pinned) >= 0 && pinned != null) {
                        usedFallback = false;
                        return pinned;
                    }
                    Release(pinned);
                    if (strict) throw new RecorderFault(Faults.NoDevice, name + ": endpoint is no longer active");
                    usedFallback = true;
                } else if (loopback && followCommunications) {
                    IDevice comm;
                    if (enumerator.GetDefaultAudioEndpoint(flow, CommunicationsRole, out comm) >= 0 && comm != null) {
                        usedFallback = false;
                        return comm;
                    }
                    Release(comm);
                }
                IDevice device;
                Check(enumerator.GetDefaultAudioEndpoint(flow, ConsoleRole, out device), name + ": default endpoint");
                if (device == null) throw new RecorderFault(Faults.NoDevice, name + ": no default endpoint");
                return device;
            }

            private void OpenClient(IDevice device, bool first) {
                IntPtr mix = IntPtr.Zero;
                try {
                    Guid audioId = typeof(IAudioClient).GUID;
                    IAudioClient client;
                    Check(device.Activate(ref audioId, 23 /* CLSCTX_ALL */, IntPtr.Zero, out client), name + ": activate audio client");
                    audio = client;
                    Check(audio.GetMixFormat(out mix), name + ": get mix format");
                    source = Format.FromMixFormat(mix);
                    if (first) Target = forced ?? Format.Cap(source);
                    resampler = Target.Equals(source) ? null : new Resampler(source, Target);
                    Check(audio.Initialize(0 /* shared */, loopback ? Loopback : 0u, 2000000 /* 200ms */, 0, mix, IntPtr.Zero),
                        name + ": initialize shared capture");
                    Guid captureId = typeof(ICaptureClient).GUID;
                    ICaptureClient service;
                    Check(audio.GetService(ref captureId, out service), name + ": get capture service");
                    capture = service;
                } catch {
                    if (mix != IntPtr.Zero) Marshal.FreeCoTaskMem(mix);
                    throw;
                }
                if (mix != IntPtr.Zero) Marshal.FreeCoTaskMem(mix);
            }

            // Process-loopback activation: captures audio rendered by the target process tree.
            // Only streams created AFTER activation are tapped; pre-existing streams yield silence.
            private void OpenProcess(bool first) {
                IntPtr mix = IntPtr.Zero;
                try {
                    audio = ActivateProcessLoopback(processPid, true, 10000);
                    source = Format.FixedPcm(44100, 2, 16);
                    if (first) Target = Format.Cap(source);
                    resampler = Target.Equals(source) ? null : new Resampler(source, Target);
                    mix = Marshal.AllocCoTaskMem(source.Bytes.Length);
                    Marshal.Copy(source.Bytes, 0, mix, source.Bytes.Length);
                    const uint AutoConvertPcm = 0x80000000;
                    Check(audio.Initialize(0 /* shared */, Loopback | AutoConvertPcm, 2000000 /* 200ms */, 0, mix, IntPtr.Zero),
                        name + ": initialize process loopback");
                    Guid captureId = typeof(ICaptureClient).GUID;
                    ICaptureClient service;
                    Check(audio.GetService(ref captureId, out service), name + ": get capture service");
                    capture = service;
                    DeviceId = "process:" + processPid.ToString(CultureInfo.InvariantCulture);
                    DeviceName = "Process Loopback (PID " + processPid.ToString(CultureInfo.InvariantCulture) + ")";
                    IsCommunications = true;
                    commDiffers = false;
                } catch {
                    if (mix != IntPtr.Zero) Marshal.FreeCoTaskMem(mix);
                    if (processEvent != IntPtr.Zero) { CloseHandle(processEvent); processEvent = IntPtr.Zero; }
                    throw;
                }
                if (mix != IntPtr.Zero) Marshal.FreeCoTaskMem(mix);
            }

            private void Open(bool first) {
                if (processPid > 0) { OpenProcess(first); return; }
                IDevice device = null;
                try {
                    device = ResolveEndpoint();
                    try {
                        OpenClient(device, first);
                    } catch (RecorderFault fault) {
                        // A pinned/auto endpoint may exist but refuse activation (exclusive-mode
                        // driver, disconnected virtual cable). Retry once on the console default.
                        if (strict) throw;
                        if (preferredId == null && !(loopback && followCommunications)) throw;
                        if (fault.Code == Faults.PermissionDenied || fault.Code == Faults.DiskFull) throw;
                        Close();
                        Release(device);
                        device = null;
                        Check(enumerator.GetDefaultAudioEndpoint(loopback ? RenderFlow : CaptureFlow, ConsoleRole, out device),
                            name + ": fallback default endpoint");
                        if (device == null) throw new RecorderFault(Faults.NoDevice, name + ": no fallback endpoint");
                        usedFallback = true;
                        OpenClient(device, first);
                    }
                    string id;
                    if (device.GetId(out id) >= 0) DeviceId = id;
                    DeviceName = DeviceNameOf(device);
                    // Diagnostic only: with an explicit pin or the auto-communications policy the
                    // captured endpoint may differ from the console default; record that fact.
                    if (loopback) {
                        commDiffers = DetectCommEndpointDiffers();
                        IsCommunications = !commDiffers;
                        RefreshSessions();
                    }
                } catch {
                    Close();
                    throw;
                } finally {
                    Release(device);
                }
            }

            // True when the captured render endpoint is not the communications default:
            // call audio (Teams/Zoom) may then be playing on an endpoint we do not capture.
            private bool DetectCommEndpointDiffers() {
                IDevice comm = null;
                try {
                    if (enumerator.GetDefaultAudioEndpoint(RenderFlow, CommunicationsRole, out comm) < 0 || comm == null)
                        return false;
                    string id;
                    if (comm.GetId(out id) < 0 || string.IsNullOrEmpty(id)) return false;
                    return !string.Equals(id, DeviceId, StringComparison.OrdinalIgnoreCase);
                } catch (Exception) {
                    return false;
                } finally { Release(comm); }
            }

            internal bool TryReopen() {
                // Keep the previous client and its format bound until the new endpoint is fully open.
                IAudioClient previousAudio = audio;
                ICaptureClient previousCapture = capture;
                Format previousSource = source;
                Resampler previousResampler = resampler;
                audio = null;
                capture = null;
                try {
                    Open(false);
                    Release(previousCapture);
                    Release(previousAudio);
                    lost = degraded = false;
                    lostSince = 0;
                    switches++;
                    started = false;
                    return true;
                } catch (Exception fault) {
                    if (!(fault is RecorderFault) && !(fault is COMException)) throw;
                    Release(capture);
                    Release(audio);
                    audio = previousAudio;
                    capture = previousCapture;
                    source = previousSource;
                    resampler = previousResampler;
                    return false;
                }
            }

            internal void MarkLost(long at) {
                if (lost) return;
                Close();
                lost = true;
                lostSince = at;
                nextAttempt = at + ReconnectRetryTicks;
            }

            internal void MarkDegraded() {
                degraded = true;
            }

            internal bool Start() {
                if (lost) return false;
                if (started) return true;
                try {
                    Check(audio.Start(), name + ": start");
                    started = true;
                    return true;
                } catch (RecorderFault fault) {
                    if (fault.Code == Faults.DeviceInvalidated) return false;
                    throw;
                }
            }

            internal void Stop() {
                if (audio == null) { started = false; return; }
                try { if (started) audio.Stop(); }
                catch (COMException) { }
                finally {
                    started = false;
                    try { audio.Reset(); } catch (COMException) { }
                }
            }

            // Returns false when the endpoint disappeared; the caller enters the reconnect window.
            internal bool Drain(Action<byte[], int, uint, ulong> append) {
                if (lost || capture == null) return false;
                try {
                    for (int i = 0; i < 64; i++) {
                        uint frames;
                        Check(capture.GetNextPacketSize(out frames), name + ": next packet");
                        if (frames == 0) return true;
                        IntPtr data;
                        uint flags;
                        ulong position, qpc;
                        Check(capture.GetBuffer(out data, out frames, out flags, out position, out qpc), name + ": acquire buffer");
                        if (frames == 0) return true; // AUDCLNT_S_BUFFER_EMPTY; no buffer to release
                        int targetFrames;
                        byte[] payload;
                        try {
                            int count = checked((int)frames * source.Align);
                            if (packet.Length < count) packet = new byte[count];
                            if ((flags & Silent) == 0) {
                                Marshal.Copy(data, packet, 0, count);
                                Measure(packet, count, source);
                                nonSilentPackets++;
                            } else {
                                silentPackets++;
                                Array.Clear(packet, 0, count);
                            }
                            if (resampler == null) {
                                payload = packet;
                                targetFrames = (int)frames;
                            } else {
                                payload = resampler.Convert(packet, (int)frames, out targetFrames);
                            }
                        } finally {
                            Check(capture.ReleaseBuffer(frames), name + ": release buffer");
                        }
                        if (targetFrames > 0) append(payload, targetFrames, flags, qpc);
                    }
                    return true;
                } catch (RecorderFault fault) {
                    if (fault.Code == Faults.DeviceInvalidated) return false;
                    throw;
                }
            }

            private void Measure(byte[] data, int count, Format format) {
                // Cheap loudness sample for the UI meter: every 16th frame of a packet.
                // Data is still in the capture `source` format prior to resampling.
                int bytesPerSample = format.Bits / 8;
                if (bytesPerSample <= 0 || format.Align <= 0 || format.Channels <= 0) return;
                int stride = format.Align * 16;
                for (int offset = 0; offset + format.Align <= count; offset += stride) {
                    for (int ch = 0; ch < format.Channels; ch++) {
                        float value = Format.ReadSample(data, offset + ch * bytesPerSample, format);
                        rmsTotal += value * value;
                        rmsFrames++;
                    }
                }
            }

            internal string TelemetryState() { return degraded ? "degraded" : lost ? "reconnecting" : "ok"; }

            internal string MetadataExtra() {
                return "\"targetFormat\":" + Quote(Target.ToString()) +
                    ",\"sourceFormat\":" + Quote(source == null ? string.Empty : source.ToString()) +
                    ",\"resampled\":" + (resampler != null ? "true" : "false") +
                    ",\"deviceSwitches\":" + switches +
                    ",\"commEndpointDiffers\":" + (commDiffers ? "true" : "false") +
                    ",\"usedFallback\":" + (usedFallback ? "true" : "false") +
                    ",\"degraded\":" + (degraded ? "true" : "false");
            }

            public void Dispose() { Close(); }
        }

        // The system track when no device is pinned: every active render endpoint is captured
        // at once and their audio is summed onto one timeline. Which output a meeting app picks,
        // or a headset being plugged in mid-call, then no longer decides whether the other side
        // is recorded. Track and Wave are untouched: this class only hands Wave one ordered
        // packet stream that trails wall time by a short delay, so a slower endpoint still lands
        // before its range is written. Pause and stop flush the remainder.
        private sealed class OutputFollow : IStream {
            private const int MaxOutputs = 8;
            private const int BlockFrames = 2048;
            // Consecutive packets of one output snap together instead of drifting by rounding.
            private const int SnapFrames = 8;
            private sealed class Chunk { internal byte[] Data; internal int Offset, Frames; internal long Start; internal bool Silent; }
            private sealed class Output {
                internal Track Track;
                internal string Id;
                // Frames received but not yet summed, oldest first, in the locked file format.
                internal List<Chunk> Pending = new List<Chunk>();
                internal long End;
                internal bool Anchored;
            }
            private readonly IDevices enumerator;
            private readonly List<Output> outputs = new List<Output>();
            private readonly byte[] block;
            private Action<byte[], int, uint, ulong> sink;
            private Format target;
            private long origin, mixed = -1;
            private bool lost, degraded, running;
            private long lostSince, nextAttempt;
            private int switches;

            internal OutputFollow(IDevices enumerator) {
                this.enumerator = enumerator;
                origin = Now();
                bool changed = false;
                if (!Refresh(ref changed))
                    throw new RecorderFault(Faults.NoDevice, "system-playback: no active render endpoint can be captured");
                block = new byte[BlockFrames * target.Align];
            }

            public Format Target { get { return target; } }
            public string DeviceId { get { return outputs.Count == 0 ? null : outputs[0].Track.DeviceId; } }
            public string DeviceName { get { return outputs.Count == 0 ? string.Empty : outputs[0].Track.DeviceName; } }
            public bool IsCommunications { get { return outputs.Count != 0 && outputs[0].Track.IsCommunications; } }
            public int SessionCount { get { int count = 0; foreach (Output output in outputs) count += output.Track.SessionCount; return count; } }
            public bool OnlySilence {
                get { foreach (Output output in outputs) if (!output.Track.OnlySilence) return false; return outputs.Count != 0; }
            }
            private long totalNonSilentPackets;
            public long NonSilentPackets {
                get { return totalNonSilentPackets; }
            }
            public bool Lost { get { return lost; } }
            public bool Degraded { get { return degraded; } }
            public bool UsedFallback { get { return false; } }
            // Every output is captured, so a console/communications split cannot hide call audio.
            public bool CommEndpointDiffers { get { return false; } }
            public bool Resampled { get { foreach (Output output in outputs) if (output.Track.Resampled) return true; return false; } }
            public int Switches { get { return switches; } }
            public long LostSince { get { return lostSince; } }
            public long NextAttempt { get { return nextAttempt; } set { nextAttempt = value; } }
            public Func<string> MetadataExtra { get { return Metadata; } }

            internal int Count { get { return outputs.Count; } }
            internal List<string> Names() {
                var names = new List<string>();
                foreach (Output output in outputs) names.Add(output.Track.DeviceName ?? string.Empty);
                return names;
            }

            private static bool Same(string left, string right) {
                return !string.IsNullOrEmpty(right) && string.Equals(left, right, StringComparison.OrdinalIgnoreCase);
            }

            private void Drop(int index) { outputs[index].Track.Dispose(); outputs.RemoveAt(index); }

            private static bool Start(Track track) {
                try { return track.Start(); }
                catch (Exception fault) { if (!(fault is RecorderFault) && !(fault is COMException)) throw; return false; }
            }

            // Reconcile the followed set with the endpoints Windows reports as active. The console
            // default opens first and fixes the file format; every other output is converted to it.
            private bool Refresh(ref bool changed) {
                var active = new List<string>();
                IntPtr collectionPtr;
                if (enumerator.EnumAudioEndpoints(RenderFlow, 1 /* DEVICE_STATE_ACTIVE */, out collectionPtr) >= 0 && collectionPtr != IntPtr.Zero) {
                    IDeviceCollection collection = null;
                    try {
                        collection = (IDeviceCollection)Marshal.GetObjectForIUnknown(collectionPtr);
                        uint count;
                        if (collection.GetCount(out count) >= 0)
                            for (uint i = 0; i < count && i < 32; i++) {
                                IDevice device;
                                if (collection.Item(i, out device) < 0 || device == null) continue;
                                try { string id; if (device.GetId(out id) >= 0 && !string.IsNullOrEmpty(id)) active.Add(id); }
                                finally { Release(device); }
                            }
                    } finally { if (collection != null) Release(collection); Marshal.Release(collectionPtr); }
                }
                string console = DefaultEndpointId(enumerator, RenderFlow, ConsoleRole);
                string comm = DefaultEndpointId(enumerator, RenderFlow, CommunicationsRole);
                var ordered = new List<string>();
                foreach (string id in active) if (Same(id, console)) ordered.Add(id);
                foreach (string id in active) if (!Same(id, console) && Same(id, comm)) ordered.Add(id);
                foreach (string id in active) if (!Same(id, console) && !Same(id, comm)) ordered.Add(id);
                for (int i = outputs.Count - 1; i >= 0; i--)
                    if (!ordered.Exists(id => Same(id, outputs[i].Id))) { Drop(i); changed = true; }
                foreach (string id in ordered) {
                    if (outputs.Count >= MaxOutputs) break;
                    if (outputs.Exists(output => Same(output.Id, id))) continue;
                    Track track = null;
                    try {
                        track = new Track(enumerator, true, id, false, 0, target, true);
                        if (running && !Start(track)) { track.Dispose(); track = null; }
                    } catch (Exception fault) {
                        if (!(fault is RecorderFault) && !(fault is COMException)) throw;
                        if (track != null) track.Dispose();
                        track = null;
                    }
                    // An endpoint that refuses loopback is simply not followed; the next rescan retries.
                    if (track == null) continue;
                    if (target == null) target = track.Target;
                    outputs.Add(new Output { Track = track, Id = id });
                    changed = true;
                }
                outputs.Sort((left, right) => ordered.FindIndex(id => Same(id, left.Id)).CompareTo(ordered.FindIndex(id => Same(id, right.Id))));
                return outputs.Count != 0;
            }

            // The endpoint set moved under us (default changed, headset plugged in, profile switch).
            // Reconcile in place: healthy outputs keep streaming, so there is no gap to pad.
            internal void Rescan() {
                try {
                    bool changed = false;
                    if (Refresh(ref changed)) { lost = false; if (changed) switches++; return; }
                } catch (Exception fault) { if (!(fault is RecorderFault) && !(fault is COMException)) throw; }
                MarkLost(Now());
            }

            public bool TryReopen() {
                bool changed = false;
                if (!Refresh(ref changed)) return false;
                lost = degraded = false;
                lostSince = 0;
                if (changed) switches++;
                return true;
            }

            public void MarkLost(long at) {
                if (lost) return;
                lost = true;
                lostSince = at;
                nextAttempt = at + ReconnectRetryTicks;
            }

            public void MarkDegraded() { degraded = true; }

            public bool Start() {
                running = true;
                bool any = false;
                for (int i = outputs.Count - 1; i >= 0; i--) {
                    if (Start(outputs[i].Track)) any = true;
                    else Drop(i);
                }
                return any;
            }

            public void Stop() {
                running = false;
                // Called right after the final drain: emit what the delay still holds so the
                // last words before a pause or stop are kept.
                if (sink != null) { Mix(sink, long.MaxValue); sink = null; }
                foreach (Output output in outputs) output.Track.Stop();
            }

            // Returns false only when nothing is left to capture; an output that died is replaced
            // or dropped here without interrupting the outputs that keep streaming.
            public bool Drain(Action<byte[], int, uint, ulong> append) {
                sink = append;
                bool died = false;
                for (int i = outputs.Count - 1; i >= 0; i--) {
                    Output output = outputs[i];
                    if (!output.Track.Drain((data, count, flags, qpc) => Offer(output, data, count, flags, qpc))) { Drop(i); died = true; }
                }
                if (died) Rescan();
                if (outputs.Count != 0) Mix(append, Grid(Now()) - target.Rate * 12 / 100);
                return outputs.Count != 0;
            }

            public double TakeRms() {
                // The meter shows the loudest output, which is the one being heard.
                double loudest = 0;
                foreach (Output output in outputs) loudest = Math.Max(loudest, output.Track.TakeRms());
                return loudest;
            }

            public void RefreshSessions() { foreach (Output output in outputs) output.Track.RefreshSessions(); }
            public string TelemetryState() { return degraded ? "degraded" : lost ? "reconnecting" : "ok"; }

            // Wave.Metadata appends "," + extra + "}": like Track.MetadataExtra this is a bare
            // field list. Wrapping it in braces produced an unparseable checkpoint, which made
            // every stop fail in finalization.
            private string Metadata() {
                var text = new StringBuilder("\"targetFormat\":").Append(Quote(target.ToString()));
                text.Append(",\"sourceFormat\":").Append(Quote(target.ToString()));
                text.Append(",\"resampled\":").Append(Resampled ? "true" : "false");
                text.Append(",\"deviceSwitches\":").Append(switches.ToString(CultureInfo.InvariantCulture));
                text.Append(",\"commEndpointDiffers\":false,\"usedFallback\":false,\"degraded\":").Append(degraded ? "true" : "false");
                text.Append(",\"captureMode\":\"all-outputs\",\"outputs\":[");
                for (int i = 0; i < outputs.Count; i++) {
                    if (i != 0) text.Append(',');
                    text.Append("{\"id\":").Append(Quote(outputs[i].Track.DeviceId ?? string.Empty));
                    text.Append(",\"name\":").Append(Quote(outputs[i].Track.DeviceName ?? string.Empty));
                    text.Append(",\"packets\":").Append(outputs[i].Track.TotalPackets.ToString(CultureInfo.InvariantCulture));
                    text.Append(",\"resampled\":").Append(outputs[i].Track.Resampled ? "true" : "false").Append('}');
                }
                return text.Append(']').ToString();
            }

            public void Dispose() { foreach (Output output in outputs) output.Track.Dispose(); outputs.Clear(); }

            private long Grid(long ticks) {
                return (long)Math.Round((double)(ticks - origin) * target.Rate / TicksPerSecond);
            }
            private ulong Stamp(long frame) {
                return (ulong)Math.Max(0, origin + (long)Math.Round((double)frame * TicksPerSecond / target.Rate));
            }

            private void Offer(Output output, byte[] data, int count, uint flags, ulong qpc) {
                long nowTicks = Now();
                long safeQpc = (long)qpc;
                if ((flags & TimestampError) != 0 || safeQpc <= 0 || safeQpc > nowTicks + 5000000L || safeQpc < origin - 3000000L) {
                    safeQpc = nowTicks;
                }
                long start = Grid(safeQpc);
                // One output stays continuous on the shared grid: consecutive packets snap together
                // and never step backwards (a packet overlap is trimmed, as Wave would do).
                if (output.Anchored && Math.Abs(start - output.End) <= SnapFrames) start = output.End;
                else if (output.Anchored && start < output.End) start = output.End;
                output.Anchored = true;
                output.End = start + count;
                if (output.Pending.Count >= 512) output.Pending.RemoveRange(0, output.Pending.Count - 256);
                // Track reuses its packet buffer for the next packet, so hold a private copy.
                byte[] copy = new byte[checked(count * target.Align)];
                Buffer.BlockCopy(data, 0, copy, 0, copy.Length);
                output.Pending.Add(new Chunk { Data = copy, Offset = 0, Frames = count, Start = start, Silent = (flags & Silent) != 0 });
            }

            // Sum what the outputs hold, in grid order, up to the limit (exclusive). Silence between
            // chunks is left for the writer to pad, exactly like an idle single endpoint. One
            // output alone passes through bit-exact; a second live output is summed into it.
            private void Mix(Action<byte[], int, uint, ulong> append, long limit) {
                int align = target.Align;
                for (;;) {
                    foreach (Output output in outputs)
                        while (output.Pending.Count != 0) {
                            Chunk head = output.Pending[0];
                            if (head.Start + head.Frames - head.Offset <= mixed) { output.Pending.RemoveAt(0); continue; }
                            if (head.Start < mixed) {
                                int trim = (int)Math.Min(head.Frames - head.Offset, mixed - head.Start);
                                head.Offset += trim;
                                head.Start += trim;
                            }
                            break;
                        }
                    long first = long.MaxValue;
                    foreach (Output output in outputs)
                        if (output.Pending.Count != 0) first = Math.Min(first, output.Pending[0].Start);
                    if (first == long.MaxValue) { mixed = -1; return; }
                    if (mixed < 0 || first > mixed) mixed = first;
                    if (mixed >= limit) return;
                    long end = limit;
                    foreach (Output output in outputs) {
                        // An output that only starts later contributes silence until then; it
                        // must not cap the block at its own start (that would never advance).
                        if (output.Pending.Count == 0 || output.Pending[0].Start > mixed) continue;
                        long cursor = mixed;
                        foreach (Chunk chunk in output.Pending) {
                            if (chunk.Start > cursor) break;
                            cursor = chunk.Start + chunk.Frames - chunk.Offset;
                            if (cursor >= limit) { cursor = limit; break; }
                        }
                        end = Math.Min(end, cursor);
                    }
                    end = Math.Min(end, mixed + BlockFrames);
                    // The block buffer is reused: start every range from silence so nothing of the
                    // previous block is summed into this one. Adding to zero is exact for a lone output.
                    Array.Clear(block, 0, (int)(end - mixed) * align);
                    bool allSilent = true;
                    foreach (Output output in outputs)
                        foreach (Chunk chunk in output.Pending) {
                            if (chunk.Start >= end || chunk.Start + chunk.Frames - chunk.Offset <= mixed) continue;
                            int at = (int)(chunk.Start - mixed), frames = chunk.Frames - chunk.Offset;
                            if (at < 0) { frames += at; at = 0; }
                            frames = (int)Math.Min(frames, end - mixed - at);
                            if (frames <= 0) continue;
                            int from = chunk.Offset + (int)(Math.Max(chunk.Start, mixed) - chunk.Start);
                            if (!chunk.Silent) {
                                Add(chunk.Data, from, at, frames);
                                allSilent = false;
                            }
                        }
                    long fromFrame = mixed;
                    mixed = end;
                    foreach (Output output in outputs)
                        foreach (Chunk chunk in output.Pending) {
                            if (chunk.Start >= end) continue;
                            int used = (int)Math.Min(end, chunk.Start + chunk.Frames - chunk.Offset) - (int)chunk.Start;
                            chunk.Offset += used;
                            chunk.Start += used;
                        }
                    if (!allSilent) totalNonSilentPackets++;
                    append(block, (int)(end - fromFrame), allSilent ? Silent : 0, Stamp(fromFrame));
                }
            }

            private void Add(byte[] data, int from, int at, int frames) {
                int width = target.Bits / 8;
                for (int frame = 0; frame < frames; frame++)
                    for (int channel = 0; channel < target.Channels; channel++) {
                        int source = (from + frame) * target.Align + channel * width;
                        int dest = (at + frame) * target.Align + channel * width;
                        Write(block, dest, Format.ReadSample(block, dest, target) + Format.ReadSample(data, source, target));
                    }
            }

            // Integer targets saturate at full scale; float targets keep the summed value.
            private void Write(byte[] buffer, int offset, float value) {
                if (target.IsFloat) {
                    if (target.Bits == 64) BitConverter.GetBytes((double)value).CopyTo(buffer, offset);
                    else BitConverter.GetBytes(value).CopyTo(buffer, offset);
                    return;
                }
                value = Math.Max(-1f, Math.Min(0.999f, value));
                if (target.Bits == 8) buffer[offset] = (byte)(Math.Round(value * 128f) + 128);
                else if (target.Bits == 16) BitConverter.GetBytes((short)Math.Round(value * 32768f)).CopyTo(buffer, offset);
                else if (target.Bits == 24) {
                    int scaled = (int)Math.Round(value * 8388608f);
                    buffer[offset] = (byte)scaled; buffer[offset + 1] = (byte)(scaled >> 8); buffer[offset + 2] = (byte)(scaled >> 16);
                } else BitConverter.GetBytes((int)Math.Round(value * 2147483648f)).CopyTo(buffer, offset);
            }
        }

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
            private readonly Stack<byte[]> pool = new Stack<byte[]>();
            private long endOfLastPacket;
            private long frames, audioFrames, silentFrames, paddingFrames, overlapFrames;
            private long packets, discontinuities, badTimestamps;
            private long? firstCapturedFrame, firstSkew;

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
            internal long Bytes { get { return stream.Length; } }
            internal long Frames { get { return frames; } }
            internal long Packets { get { return packets; } }
            internal long SilentFrames { get { return silentFrames; } }
            internal long BadTimestamps { get { return badTimestamps; } }
            internal long? FirstSkew { get { return firstSkew; } }

            private byte[] Rent(int length) {
                while (pool.Count > 0) {
                    byte[] candidate = pool.Pop();
                    if (candidate.Length >= length) return candidate;
                }
                return new byte[length];
            }

            internal void Receive(byte[] bytes, int count, uint flags, ulong qpc, long origin, long activeStart) {
                long now = Now();
                bool timestampValid = (flags & TimestampError) == 0 && qpc > 0 &&
                    qpc <= (ulong)(now + 500000) && qpc >= (ulong)Math.Max(0, origin - 3000000);
                // First valid device timestamp doubles as the clock calibration sample:
                // a large offset means the endpoint is on a different QPC origin than the host.
                if (timestampValid && !firstSkew.HasValue) firstSkew = now - (long)qpc;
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
                    data = Rent(checked((int)count * format.Align));
                    Buffer.BlockCopy(bytes, 0, data, 0, data.Length);
                }
                queue.Enqueue(new Packet { Data = data, Start = start, Frames = count, Offset = trim, Silent = isSilent });
                endOfLastPacket = start + count;
            }

            private void WriteSilence(long count) {
                while (count > 0) {
                    int chunk = (int)Math.Min(count, silence.Length / format.Align);
                    writer.Write(silence, 0, chunk * format.Align);
                    count -= chunk;
                }
            }

            private void Recycle(Packet packet) {
                if (packet.Data != null && pool.Count < 256) pool.Push(packet.Data);
                packet.Data = null;
            }

            // Commit only up to a common timeline cursor. Preserve native sample bytes and rates;
            // pad uncovered timeline regions and trim overlaps without resampling either endpoint.
            internal void Commit(long activeTicks, bool endSegment) {
                long goal = Frame(activeTicks);
                long length = stream.Position + (goal - frames) * format.Align;
                if (length + length % 2 - 8 > RiffLimitBytes)
                    throw new RecorderFault(Faults.RiffLimit, file + ": RIFF size limit reached");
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
                    if (packet.Offset == packet.Frames) { Recycle(queue.Dequeue()); continue; }
                    if (start > frames) { WriteSilence(start - frames); paddingFrames += start - frames; frames = start; }
                    int take = (int)Math.Min(packet.Frames - packet.Offset, goal - frames);
                    if (!firstCapturedFrame.HasValue) firstCapturedFrame = frames;
                    if (packet.Silent) { WriteSilence(take); silentFrames += take; }
                    else writer.Write(packet.Data, packet.Offset * format.Align, take * format.Align);
                    audioFrames += take;
                    frames += take;
                    packet.Offset += take;
                    if (packet.Offset == packet.Frames) Recycle(queue.Dequeue());
                }
                if (goal > frames) { WriteSilence(goal - frames); paddingFrames += goal - frames; frames = goal; }
                if (endSegment) { while (queue.Count != 0) Recycle(queue.Dequeue()); endOfLastPacket = frames; }
                writer.Flush(); stream.Flush(true);
            }

            internal Func<string> Extra;

            internal string Metadata(string id) {
                string extra = Extra == null ? string.Empty : Extra();
                return "{\"id\":" + Quote(id) + ",\"file\":" + Quote(file) + ",\"sampleRate\":" + format.Rate +
                    ",\"channels\":" + format.Channels + ",\"bitsPerSample\":" + format.Bits +
                    ",\"encoding\":" + Quote(format.IsFloat ? "ieee-float" : "pcm") + ",\"frames\":" + frames +
                    ",\"capturedFrames\":" + audioFrames + ",\"silentFrames\":" + silentFrames + ",\"paddingFrames\":" + paddingFrames +
                    ",\"overlapFrames\":" + overlapFrames + ",\"packetsObserved\":" + packets +
                    ",\"discontinuityPackets\":" + discontinuities + ",\"timestampFallbackPackets\":" + badTimestamps +
                    ",\"firstQpcSkewMs\":" + (firstSkew.HasValue ? (firstSkew.Value / 10000m).ToString(CultureInfo.InvariantCulture) : "null") +
                    ",\"firstCapturedFrame\":" + (firstCapturedFrame.HasValue ? firstCapturedFrame.Value.ToString(CultureInfo.InvariantCulture) : "null") +
                    (extra.Length == 0 ? string.Empty : "," + extra) + "}";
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
                        throw new RecorderFault(Faults.CheckpointLocked,
                            "Recorder checkpoint publication failed (Windows error " + error + ")");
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
                    try { File.Delete(temp); } catch (IOException) { } catch (UnauthorizedAccessException) { }
                }
            }
        }

        private static void EnsureDiskSpace(string directory) {
            long free;
            try {
                string rootPath = Path.GetPathRoot(Path.GetFullPath(directory));
                free = new DriveInfo(rootPath).AvailableFreeSpace;
            } catch (Exception) { return; } // unknown volume: the RIFF guard still applies
            if (free < MinFreeBytesToStart)
                throw new RecorderFault(Faults.DiskFull, "Recorder disk space is below the 256 MiB start threshold");
        }

        // The PowerShell entry point runs this on an MTA thread. The input thread never touches COM.
        public static void Run(string directory) {
            Run(directory, null, null, "default");
        }

        public static void Run(string directory, string micDeviceId, string systemDeviceId, string systemPolicy) {
            try {
                RunCore(directory, micDeviceId, systemDeviceId, systemPolicy);
            } catch (RecorderFault fault) {
                Console.WriteLine("error " + fault.Code + " " + fault.Message);
                Console.Out.Flush();
                throw;
            }
        }

        // Test tone playback for the settings page. The tone MUST land on the very endpoint the
        // probe captures: System.Media.SoundPlayer cannot choose a device and would silently play
        // to the console default, which is exactly how a "passing" test hid a wrong endpoint.
        public static void PlayTone(string endpointId, string wavPath) {
            if (string.IsNullOrEmpty(wavPath) || !File.Exists(wavPath)) throw new RecorderFault(Faults.Internal, "Test tone file is missing.");
            IDevices enumerator = (IDevices)new DeviceEnumerator();
            IDevice device = null;
            IAudioClient client = null;
            IRenderClient render = null;
            IntPtr mix = IntPtr.Zero;
            try {
                bool opened = false;
                if (!string.IsNullOrEmpty(endpointId)) {
                    IDevice pinned;
                    if (enumerator.GetDevice(endpointId, out pinned) >= 0 && pinned != null) {
                        device = pinned;
                        try {
                            Guid audioId = typeof(IAudioClient).GUID;
                            IAudioClient candidate;
                            Check(device.Activate(ref audioId, 23 /* CLSCTX_ALL */, IntPtr.Zero, out candidate), "tone: activate render client");
                            client = candidate;
                            Check(client.GetMixFormat(out mix), "tone: get mix format");
                            Check(client.Initialize(0 /* shared */, 0u, 2000000, 0, mix, IntPtr.Zero), "tone: initialize render");
                            opened = true;
                        } catch (Exception) {
                            Release(client); client = null; client = null;
                            Release(device); device = null;
                            opened = false;
                        }
                    }
                }
                // Never pretend: report the endpoint the tone really rendered to.
                if (!opened) {
                    Check(enumerator.GetDefaultAudioEndpoint(RenderFlow, ConsoleRole, out device), "tone: default endpoint");
                    Guid audioId = typeof(IAudioClient).GUID;
                    IAudioClient candidate;
                    Check(device.Activate(ref audioId, 23, IntPtr.Zero, out candidate), "tone: activate render client");
                    client = candidate;
                    Check(client.GetMixFormat(out mix), "tone: get mix format");
                    Check(client.Initialize(0 /* shared */, 0u, 2000000, 0, mix, IntPtr.Zero), "tone: initialize render");
                }
                Guid renderId = typeof(IRenderClient).GUID;
                object service;
                Check(((IAudioClientServices)client).GetService(ref renderId, out service), "tone: get render service");
                render = (IRenderClient)service;
                string playedId;
                device.GetId(out playedId);
                WavSource wave = WavSource.Load(wavPath);
                Format mixFormat = Format.FromMixFormat(mix);
                Resampler converter = mixFormat.Equals(wave.Format) ? null : new Resampler(wave.Format, mixFormat);
                uint bufferFrames;
                Check(client.GetBufferSize(out bufferFrames), "tone: buffer size");
                Check(client.Start(), "tone: start");
                try {
                    long written = Render(wave, client, render, bufferFrames, converter, mixFormat);
                    // Let the endpoint drain before we stop the client.
                    Thread.Sleep(120);
                    Console.WriteLine("tone-played {\"endpointId\":" + Quote(playedId ?? string.Empty) +
                        ",\"endpointName\":" + Quote(DeviceName(device)) + ",\"frames\":" + written + "}");
                    Console.Out.Flush();
                } finally {
                    try { client.Stop(); } catch (COMException) { }
                }
            } finally {
                if (mix != IntPtr.Zero) Marshal.FreeCoTaskMem(mix);
                Release(render);
                Release(client);
                Release(device);
                Release(enumerator);
            }
        }

        // Fills the endpoint from the source in small input chunks and carries whatever the
        // converter produced but the endpoint had no room for yet. The output frame count only
        // equals the input count when both formats share a rate: asking the endpoint for N frames
        // and then writing a resampled N overran the buffer on upsampling and truncated the tone.
        private static long Render(WavSource wave, IAudioClient client, IRenderClient render,
            uint bufferFrames, Resampler converter, Format mixFormat) {
            const int inputChunk = 1024;
            long total = 0;
            int frameBytes = mixFormat.Align, position = 0, pending = 0, offset = 0;
            byte[] carry = null;
            while (position < wave.Frames || pending > 0) {
                if (pending == 0) {
                    int left = Math.Min(inputChunk, wave.Frames - position);
                    byte[] slice = wave.Slice(position, left);
                    int frames;
                    if (converter == null) { carry = slice; frames = left; }
                    else carry = converter.Convert(slice, left, out frames);
                    position += left; offset = 0; pending = frames;
                }
                uint padding;
                if (client.GetCurrentPadding(out padding) < 0) break;
                uint free = padding >= bufferFrames ? 0 : bufferFrames - padding;
                if (free == 0) { Thread.Sleep(5); continue; }
                uint want = Math.Min(free, (uint)pending);
                IntPtr data;
                if (render.GetBuffer(want, out data) < 0 || data == IntPtr.Zero) break;
                int bytes = (int)want * frameBytes;
                try { Marshal.Copy(carry, offset, data, bytes); }
                finally { render.ReleaseBuffer(want, 0); }
                offset += bytes; pending -= (int)want; total += want;
                // Keep roughly 20 ms of audio queued without spinning the CPU.
                Thread.Sleep(5);
            }
            return total;
        }

        // Minimal PCM WAV reader: the test tone is produced by the host, so only the canonical
        // 16-bit stereo layout is required. Anything else is a structured fault, not a crash.
        private sealed class WavSource {
            internal Format Format;
            internal int Frames;
            private byte[] data;
            private int dataOffset;

            internal static WavSource Load(string path) {
                byte[] raw = File.ReadAllBytes(path);
                if (raw.Length < 44 || Encoding.ASCII.GetString(raw, 0, 4) != "RIFF" || Encoding.ASCII.GetString(raw, 8, 4) != "WAVE")
                    throw new RecorderFault(Faults.UnsupportedFormat, "Test tone is not a RIFF WAVE file.");
                int offset = 12, dataOffset = 0, dataLength = 0;
                byte[] formatBytes = null;
                while (offset + 8 <= raw.Length) {
                    string id = Encoding.ASCII.GetString(raw, offset, 4);
                    int size = BitConverter.ToInt32(raw, offset + 4);
                    if (size < 0) break;
                    int body = offset + 8;
                    if (id == "fmt " && size >= 16 && body + 16 <= raw.Length) {
                        formatBytes = new byte[Math.Max(16, Math.Min(size, 18))];
                        Array.Copy(raw, body, formatBytes, 0, Math.Min(formatBytes.Length, raw.Length - body));
                    } else if (id == "data") {
                        dataOffset = body;
                        dataLength = Math.Min(size, raw.Length - body);
                        break;
                    }
                    offset = body + size + (size & 1);
                }
                if (formatBytes == null || dataLength <= 0)
                    throw new RecorderFault(Faults.UnsupportedFormat, "Test tone WAV headers are incomplete.");
                var format = new Format(formatBytes);
                return new WavSource { Format = format, data = raw, dataOffset = dataOffset,
                    Frames = dataLength / format.Align };
            }

            internal byte[] Slice(int frame, int frames) {
                byte[] slice = new byte[frames * Format.Align];
                Array.Copy(data, dataOffset + frame * Format.Align, slice, 0, slice.Length);
                return slice;
            }
        }

        // Standalone process-loopback validation: activate for one PID, capture for a bounded
        // time, print packet/loudness telemetry. Writes no files. Used to prove the path works
        // before wiring it into the recording pipeline.
        public static void ProbeProcessLoopback(int processId, int durationMs) {
            if (durationMs < 500) durationMs = 500;
            if (durationMs > 30000) durationMs = 30000;
            int mfhr = MFStartup(0x00020070 /* MF_VERSION */, 1 /* MFSTARTUP_LITE */);
            IAudioClient client = null;
            ICaptureClient capture = null;
            IntPtr mix = IntPtr.Zero;
            IntPtr evt = IntPtr.Zero;
            try {
                client = ActivateProcessLoopback((uint)processId, true, 10000);
                Console.WriteLine("event {\"type\":\"process-activated\",\"pid\":" + processId + "}");
                // Process loopback has no mix format; request 48 kHz stereo float32 and let WASAPI convert.
                Format source = Format.FixedPcm(44100, 2, 16);
                mix = Marshal.AllocCoTaskMem(source.Bytes.Length);
                Marshal.Copy(source.Bytes, 0, mix, source.Bytes.Length);
                const uint AutoConvertPcm = 0x80000000;
                Check(client.Initialize(0 /* shared */, Loopback | AutoConvertPcm, 2000000 /* 200ms */, 0, mix, IntPtr.Zero), "process-loopback: initialize");
                // Polling mode: no event callback needed for process loopback on this OS build.
                Guid captureId = typeof(ICaptureClient).GUID;
                Check(client.GetService(ref captureId, out capture), "process-loopback: capture service");
                Check(client.Start(), "process-loopback: start");
                long deadline = Now() + durationMs * 10000L;
                long packets = 0, silent = 0, framesTotal = 0;
                double rmsTotal = 0; long rmsFrames = 0; float peak = 0;
                byte[] buffer = new byte[0];
                while (Now() < deadline) {
                    uint size;
                    Check(capture.GetNextPacketSize(out size), "process-loopback: packet size");
                    if (size == 0) { Thread.Sleep(5); continue; }
                    IntPtr data; uint flags; ulong pos, qpc;
                    Check(capture.GetBuffer(out data, out size, out flags, out pos, out qpc), "process-loopback: buffer");
                    if (size == 0) continue;
                    packets++;
                    int count = checked((int)size * source.Align);
                    if ((flags & Silent) != 0) { silent++; }
                    else {
                        if (buffer.Length < count) buffer = new byte[count];
                        Marshal.Copy(data, buffer, 0, count);
                        int stride = source.Align * 16;
                        int bps = source.Bits / 8;
                        for (int offset = 0; offset + source.Align <= count; offset += stride)
                            for (int ch = 0; ch < source.Channels; ch++) {
                                float v = Format.ReadSample(buffer, offset + ch * bps, source);
                                if (Math.Abs(v) > peak) peak = Math.Abs(v);
                                rmsTotal += v * v; rmsFrames++;
                            }
                    }
                    framesTotal += size;
                    Check(capture.ReleaseBuffer(size), "process-loopback: release");
                }
                try { client.Stop(); } catch (COMException) { }
                double rms = rmsFrames == 0 ? 0 : Math.Sqrt(rmsTotal / rmsFrames);
                Console.WriteLine("process-probe-done {\"packets\":" + packets + ",\"silent\":" + silent +
                    ",\"frames\":" + framesTotal + ",\"rms\":" + rms.ToString("F4", CultureInfo.InvariantCulture) + ",\"peak\":" + peak.ToString("F4", CultureInfo.InvariantCulture) +
                    ",\"format\":" + Quote(source.ToString()) + "}");
                Console.Out.Flush();
            } catch (RecorderFault fault) {
                Console.WriteLine("error " + fault.Code + " " + fault.Message);
                Console.Out.Flush();
                throw;
            } finally {
                if (mix != IntPtr.Zero) Marshal.FreeCoTaskMem(mix);
                Release(capture);
                Release(client);
                MFShutdown();
            }
        }

        // Settings-page level probe: opens the same endpoints the recorder would open,
        // meters for a bounded time and prints telemetry lines. It writes no files and
        // takes no .recorder-lock, but the host still refuses it during a live recording.
        public static void Probe(string micDeviceId, string systemDeviceId, string systemPolicy, int durationMs) {
            Probe(micDeviceId, systemDeviceId, systemPolicy, durationMs, "both");
        }

        public static void Probe(string micDeviceId, string systemDeviceId, string systemPolicy, int durationMs, string probeTrack) {
            if (durationMs < 500) durationMs = 500;
            if (durationMs > 15000) durationMs = 15000;
            string trackMode = string.IsNullOrEmpty(probeTrack) ? "both" : probeTrack.ToLowerInvariant();
            bool wantMic = trackMode != "system";
            bool wantSys = trackMode != "mic";
            IDevices enumerator = (IDevices)new DeviceEnumerator();
            Track mic = null;
            IStream playback = null;
            try {
                bool autoComm = systemPolicy == "auto-comm";
                // The probe opens exactly what a recording opens: every output unless a device is
                // pinned or process loopback was chosen.
                bool follow = systemPolicy != "process" && string.IsNullOrEmpty(systemDeviceId);
                if (wantMic) mic = new Track(enumerator, false, micDeviceId, false);
                if (wantSys) playback = follow ? (IStream)new OutputFollow(enumerator)
                    : new TrackStream(new Track(enumerator, true, systemDeviceId, autoComm));
                if (playback != null) playback.RefreshSessions();
                var followed = playback as OutputFollow;
                var names = new StringBuilder("[");
                if (followed != null)
                    for (int i = 0; i < followed.Count; i++) { if (i != 0) names.Append(','); names.Append(Quote(followed.Names()[i])); }
                names.Append(']');
                Console.WriteLine("event {\"type\":\"probe-open\",\"micFallback\":" + (mic != null && mic.UsedFallback ? "true" : "false") +
                    ",\"sysFallback\":" + (playback != null && playback.UsedFallback ? "true" : "false") +
                    ",\"commEndpointDiffers\":" + (playback != null && playback.CommEndpointDiffers ? "true" : "false") +
                    ",\"sysEndpointId\":" + Quote(playback != null ? (playback.DeviceId ?? string.Empty) : string.Empty) +
                    ",\"sysEndpointName\":" + Quote(followed != null ? "" : (playback != null ? (playback.DeviceName ?? string.Empty) : string.Empty)) +
                    ",\"sysIsComm\":" + (playback != null && playback.IsCommunications ? "true" : "false") +
                    ",\"sysSessionCount\":" + (playback != null ? playback.SessionCount : 0).ToString(CultureInfo.InvariantCulture) +
                    (followed != null ? ",\"sysFollow\":true,\"sysFollowedNames\":" + names : "") + "}");
                if (mic != null) mic.Start();
                if (playback != null) playback.Start();
                long deadline = Now() + durationMs * 10000L;
                long lastReport = 0;
                while (Now() < deadline) {
                    if (mic != null) mic.Drain((data, count, flags, qpc) => { });
                    if (playback != null) playback.Drain((data, count, flags, qpc) => { });
                    long now = Now();
                    if (now - lastReport >= 3000000L) {
                        lastReport = now;
                        if (playback != null) playback.RefreshSessions();
                        double micRms = mic != null ? mic.TakeRms() : 0, sysRms = playback != null ? playback.TakeRms() : 0;
                        Console.WriteLine("telemetry {\"ms\":" + ((now - (deadline - durationMs * 10000L)) / 10000m).ToString(CultureInfo.InvariantCulture) +
                            ",\"micRms\":" + micRms.ToString("F4", CultureInfo.InvariantCulture) +
                            ",\"sysRms\":" + sysRms.ToString("F4", CultureInfo.InvariantCulture) +
                            ",\"micState\":\"" + (mic != null ? mic.TelemetryState() : "skipped") + "\",\"sysState\":\"" + (playback != null ? playback.TelemetryState() : "skipped") + "\"" +
                            ",\"sysSessionCount\":" + (playback != null ? playback.SessionCount : 0).ToString(CultureInfo.InvariantCulture) +
                            ",\"sysSilentOnly\":" + (playback != null && playback.OnlySilence ? "true" : "false") + "}");
                        Console.Out.Flush();
                    }
                    Thread.Sleep(5);
                }
                if (playback != null) playback.Stop();
                if (mic != null) mic.Stop();
                Console.WriteLine("probe-done");
                Console.Out.Flush();
            } catch (RecorderFault fault) {
                Console.WriteLine("error " + fault.Code + " " + fault.Message);
                Console.Out.Flush();
                throw;
            } finally {
                if (playback != null) playback.Dispose();
                if (mic != null) mic.Dispose();
                Release(enumerator);
            }
        }

        private static void RunCore(string directory, string micDeviceId, string systemDeviceId, string systemPolicy) {
            EnsureDiskSpace(directory);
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
                var watcher = new DeviceWatcher();
                bool subscribed = false;
                bool processMode = systemPolicy == "process";
                try {
                    // Hot-swap is an enhancement: a machine that refuses the callback still records.
                    try {
                        Check(enumerator.RegisterEndpointNotificationCallback(watcher), "register endpoint notifications");
                        subscribed = true;
                    } catch (Exception) {
                        // Marshaling or policy failures must degrade, not abort the recording.
                        Console.WriteLine("warn RECORDER_NO_DEVICE_NOTIFICATIONS endpoint notifications unavailable");
                    }
                    bool autoComm = systemPolicy == "auto-comm";
                    uint processPid = 0;
                    if (processMode) {
                        string foundName;
                        string pidEnv = Environment.GetEnvironmentVariable("MEETING_RECORDER_PROCESS_PID");
                        uint explicitPid;
                        if (!string.IsNullOrEmpty(pidEnv) && uint.TryParse(pidEnv, out explicitPid) && explicitPid > 0) {
                            processPid = explicitPid; foundName = "explicit";
                        } else {
                            processPid = FindMeetingProcess(out foundName);
                        }
                        if (processPid == 0) throw new RecorderFault(Faults.NoDevice, "No running meeting client found for process-loopback recording.");
                        Console.WriteLine("event {\"type\":\"process-target\",\"pid\":" + processPid + ",\"name\":" + Quote(foundName) + "}");
                        MFStartup(0x00020070 /* MF_VERSION */, 1 /* MFSTARTUP_LITE */);
                    }
                    // Without a usable pin the system track follows every output: meeting apps pick
                    // their own endpoint and move to a headset plugged in mid-call.
                    IStream playback;
                    if (processMode) {
                        try { playback = new TrackStream(new Track(enumerator, true, systemDeviceId, autoComm, processPid)); }
                        catch (Exception fault) {
                            // Process loopback is not available on every Windows build (verified to fail
                            // with E_INVALIDARG on 26300). Never fail a meeting over a legacy mode.
                            if (!(fault is RecorderFault) && !(fault is COMException)) throw;
                            Console.WriteLine("warn RECORDER_PROCESS_UNSUPPORTED process loopback is not available here; following every output");
                            playback = new OutputFollow(enumerator);
                        }
                    }
                    else if (string.IsNullOrEmpty(systemDeviceId)) playback = new OutputFollow(enumerator);
                    else {
                        try { playback = new TrackStream(new Track(enumerator, true, systemDeviceId, false, 0, null, true)); }
                        catch (Exception fault) {
                            if (!(fault is RecorderFault) && !(fault is COMException)) throw;
                            // A stale pin must never silence a meeting: follow every output instead.
                            Console.WriteLine("warn RECORDER_DEVICE_FALLBACK pinned playback endpoint unavailable; following every output");
                            Console.WriteLine("event {\"type\":\"device-fallback\",\"mic\":false,\"system\":true}");
                            playback = new OutputFollow(enumerator);
                        }
                    }
                    var followedFromStart = playback as OutputFollow;
                    if (followedFromStart != null)
                        Console.WriteLine("event {\"type\":\"capture-mode\",\"mode\":\"all-outputs\",\"outputs\":" + followedFromStart.Count + "}");
                    using (playback)
                    using (var mic = new Track(enumerator, false, micDeviceId, false))
                    using (var micWave = new Wave(directory, "microphone.wav", mic.Target))
                    using (var playbackWave = new Wave(directory, "system-playback.wav", playback.Target)) {
                        micWave.Extra = mic.MetadataExtra;
                        playbackWave.Extra = playback.MetadataExtra;
                        if (mic.UsedFallback || playback.UsedFallback) {
                            Console.WriteLine("warn RECORDER_DEVICE_FALLBACK preferred audio endpoint unavailable; recording on the Windows default");
                            Console.WriteLine("event {\"type\":\"device-fallback\",\"mic\":" + (mic.UsedFallback ? "true" : "false") +
                                ",\"system\":" + (playback.UsedFallback ? "true" : "false") + "}");
                        }
                        // Diagnostic only: the captured render endpoint differs from the
                        // communications default, so call audio may play somewhere else.
                        if (playback.CommEndpointDiffers) {
                            Console.WriteLine("warn RECORDER_ENDPOINT_MISMATCH communications render endpoint differs from captured playback");
                            Console.WriteLine("event {\"type\":\"endpoint-mismatch\",\"track\":\"system\"}");
                        }
                        if (!commands.IsEmpty) return;
                        Capture(directory, commands, enumerator, watcher, mic, playback, micWave, playbackWave);
                    }
                } finally {
                    if (subscribed) { try { enumerator.UnregisterEndpointNotificationCallback(watcher); } catch (Exception) { } }
                    Release(enumerator);
                    if (processMode) MFShutdown();
                }
            }
        }

        private static void Capture(string directory, ConcurrentQueue<string> commands, IDevices enumerator,
            DeviceWatcher watcher, Track mic, IStream playback, Wave micWave, Wave playbackWave) {
            var segments = new List<Segment>();
            long wallOrigin = Now(), cursor = 0, lastHeartbeat = wallOrigin;
            long lastTelemetry = 0, checkpoints = 0, lastDriftWarn = 0, lastDiskWarn = 0;
            long windowStart = Now(), windowPackets = 0, windowBad = 0;
            // Sustained-silence watchdog for the system track: a wrong render endpoint
            // produces zero packets while the mic keeps working. Packet flow (even silent
            // packets) proves the endpoint is alive; only a total absence of packets for
            // 20 s of continuous recording raises the user-facing warning.
            long sysNoPacketsSince = 0, sysLastPackets = 0; bool sysSilentWarned = false;
            long sysSilentSince = 0, sysLastNonSilent = 0, sysSilentWindowPackets = 0, sysWarnedNonSilent = 0, sysNoSessionSince = 0;
            // Last moment this endpoint carried non-silent audio. Covers both kinds of quiet: no
            // packets at all (nothing renders on it) and packets that were flagged silent.
            long sysLastSound = 0;
            long dualBytesPerSec = (long)mic.Target.Rate * mic.Target.Align + (long)playback.Target.Rate * playback.Target.Align;
            long earlyWarnBytes = Math.Max(512L * 1024 * 1024, MinFreeBytesToContinue + dualBytesPerSec * 300);
            bool skewChecked = false;
            Segment segment = null;
            bool running = false, limitReached = false, deviceLost = false;
            // The loop addresses both tracks through IStream; the adapter forwards to the same Track.
            var micStream = new TrackStream(mic);
            Action<IStream, string> markLost = (track, label) => {
                if (track.Lost) return;
                track.MarkLost(Now());
                Console.WriteLine("event {\"type\":\"device-reconnecting\",\"track\":\"" + label + "\"}");
            };
            Action drain = () => {
                if (!mic.Lost &&
                    !mic.Drain((data, count, flags, qpc) => micWave.Receive(data, count, flags, qpc, segment.Start, segment.Offset)))
                    markLost(micStream, "mic");
                if (!playback.Lost &&
                    !playback.Drain((data, count, flags, qpc) => playbackWave.Receive(data, count, flags, qpc, segment.Start, segment.Offset)))
                    markLost(playback, "system");
            };
            // A followed system track reconciles its outputs without always counting a switch,
            // so "device switched" is reported only when the followed set really moved.
            int[] seenSwitches = { 0, 0 };
            Action reconnect = () => {
                long now = Now();
                for (int pass = 0; pass < 2; pass++) {
                    IStream track = pass == 0 ? micStream : playback;
                    if (!track.Lost || now < track.NextAttempt) continue;
                    bool reopened = track.TryReopen();
                    if (reopened && running) {
                        reopened = track.Start();
                        if (!reopened) track.MarkLost(now);
                    }
                    if (reopened && track.Switches != seenSwitches[pass]) {
                        seenSwitches[pass] = track.Switches;
                        Console.WriteLine("event {\"type\":\"device-switched\",\"track\":\"" + (pass == 0 ? "mic" : "system") +
                            "\",\"resampled\":" + (track.Resampled ? "true" : "false") + ",\"switches\":" + track.Switches + "}");
                        if (pass == 1 && track.CommEndpointDiffers) {
                            Console.WriteLine("warn RECORDER_ENDPOINT_MISMATCH communications render endpoint differs from captured playback");
                            Console.WriteLine("event {\"type\":\"endpoint-mismatch\",\"track\":\"system\"}");
                        }
                    }
                    if (!reopened && now - track.LostSince > ReconnectWindowTicks && !track.Degraded) {
                        track.MarkDegraded();
                        Console.WriteLine("warn RECORDER_DEVICE_DEGRADED " + (pass == 0 ? "microphone" : "system-playback") +
                            " device unavailable; timeline padded with silence");
                    }
                    track.NextAttempt = now + ReconnectRetryTicks;
                }
                // One degraded track still produces a usable meeting; only a full outage stops it.
                if (mic.Lost && playback.Lost && mic.Degraded && playback.Degraded) deviceLost = true;
            };
            Action begin = () => {
                long start = Now();
                reconnect();
                bool micStarted = mic.Start();
                bool playbackStarted = playback.Start();
                if (!micStarted) markLost(micStream, "mic");
                if (!playbackStarted) markLost(playback, "system");
                segment = new Segment { Start = start, End = start, Offset = cursor };
                segments.Add(segment);
                running = true;
            };
            Action<string, string, long, bool> save = (status, reason, until, endSegment) => {
                if (running) {
                    segment.End = Math.Max(segment.End, until);
                    cursor = segment.Offset + segment.End - segment.Start;
                }
                try {
                    micWave.Commit(cursor, endSegment); playbackWave.Commit(cursor, endSegment);
                } catch (RecorderFault fault) {
                    if (fault.Code != Faults.RiffLimit) throw;
                    limitReached = true;
                    status = "stopped";
                    reason = "limit-reached";
                    Console.WriteLine("warn RECORDER_RIFF_LIMIT " + fault.Message);
                }
                Checkpoint(directory, status, wallOrigin, cursor, segments, micWave, playbackWave, reason, running && !endSegment ? drain : null);
            };
            // This runs on the capture/control thread, not an independent timer: a stalled
            // drain, flush, or checkpoint rename must not advertise a healthy recorder.
            Action heartbeat = () => {
                Console.WriteLine("heartbeat " + Ms(cursor));
                lastHeartbeat = Now();
            };
            Action telemetry = () => {
                long window = 1500;
                if (Now() - lastTelemetry < window * 10000L) return;
                lastTelemetry = Now();
                double micRms = mic.TakeRms(), sysRms = playback.TakeRms();
                long bytes = Math.Max(micWave.Bytes, playbackWave.Bytes);
                long freeMb = -1;
                try { freeMb = new DriveInfo(Path.GetPathRoot(Path.GetFullPath(directory))).AvailableFreeSpace / (1024 * 1024); }
                catch (Exception) { }
                double riffPct = bytes * 100.0 / RiffLimitBytes;
                Console.WriteLine("telemetry {\"ms\":" + Ms(cursor) + ",\"micRms\":" + micRms.ToString("F4", CultureInfo.InvariantCulture) +
                    ",\"sysRms\":" + sysRms.ToString("F4", CultureInfo.InvariantCulture) +
                    // Milliseconds since this endpoint last carried non-silent audio. One quiet window
                    // is a gap in a conversation; the UI only calls it "muted" after seconds of this.
                    ",\"sysSilentMs\":" + (sysLastSound == 0 ? 0L : (Now() - sysLastSound) / 10000L) + ",\"diskFreeMb\":" + freeMb +
                    ",\"riffPct\":" + riffPct.ToString("F2", CultureInfo.InvariantCulture) +
                    ",\"micState\":\"" + mic.TelemetryState() + "\",\"sysState\":\"" + playback.TelemetryState() +
                    "\",\"sysFollow\":" + (playback is OutputFollow ? "true" : "false") + "}");
            };
            Action disk = () => {
                long bytes = Math.Max(micWave.Bytes, playbackWave.Bytes);
                if (bytes >= (long)(RiffLimitBytes * RiffWarnRatio)) {
                    Console.WriteLine("warn RECORDER_RIFF_LIMIT approaching the 4 GiB WAV ceiling");
                }
                long freeBytes = -1;
                try { freeBytes = new DriveInfo(Path.GetPathRoot(Path.GetFullPath(directory))).AvailableFreeSpace; }
                catch (Exception) { return; }
                if (freeBytes >= 0 && freeBytes < MinFreeBytesToContinue) {
                    long end = Now();
                    drain(); playback.Stop(); mic.Stop();
                    save("paused", "disk-low", end, true);
                    running = false;
                    heartbeat();
                    Console.WriteLine("warn RECORDER_DISK_AUTO_PAUSED free space below 150 MiB; recording paused");
                    Console.WriteLine("paused " + Ms(cursor));
                    Console.Out.Flush();
                } else if (freeBytes >= 0 && freeBytes < earlyWarnBytes && Now() - lastDiskWarn >= 60 * TicksPerSecond) {
                    lastDiskWarn = Now();
                    Console.WriteLine("warn RECORDER_DISK_LOW free space low (under 5 min headroom)");
                    Console.Out.Flush();
                }
            };
            Checkpoint(directory, "starting", wallOrigin, cursor, segments, micWave, playbackWave, "start", null);
            if (!commands.IsEmpty) return;
            begin();
            heartbeat(); // The starting manifest confirms the initial zero cursor.
            Console.WriteLine("recording 0");
            for (;;) {
                string cmd;
                if (commands.TryDequeue(out cmd)) {
                    if (cmd == "pause") {
                        if (running) {
                            Console.WriteLine("pausing " + Ms(cursor));
                            Console.Out.Flush();
                            long end = Now();
                            drain(); playback.Stop(); mic.Stop();
                            save("paused", "pause", end, true);
                            running = false;
                            heartbeat();
                        } else {
                            heartbeat();
                        }
                        Console.WriteLine("paused " + Ms(cursor));
                        Console.Out.Flush();
                    } else if (cmd == "stop" || cmd == "eof") {
                        Console.WriteLine("stopping " + Ms(cursor));
                        Console.Out.Flush();
                        long end = Now();
                        if (running) { drain(); playback.Stop(); mic.Stop(); }
                        save("stopped", cmd, end, true);
                        running = false;
                        heartbeat();
                        Console.WriteLine("stopped " + Ms(cursor));
                        Console.Out.Flush();
                        return;
                    } else if (cmd == "resume" && !running) {
                        string next;
                        if (commands.TryPeek(out next) && (next == "stop" || next == "eof")) continue;
                        long freeBytes = MinFreeBytesToContinue;
                        try { freeBytes = new DriveInfo(Path.GetPathRoot(Path.GetFullPath(directory))).AvailableFreeSpace; }
                        catch (Exception) { }
                        if (freeBytes < MinFreeBytesToContinue) {
                            Console.WriteLine("warn RECORDER_DISK_AUTO_PAUSED free space below 150 MiB; recording paused");
                            Console.WriteLine("paused " + Ms(cursor));
                            Console.Out.Flush();
                            continue;
                        }
                        sysNoPacketsSince = 0; sysSilentSince = 0; sysNoSessionSince = 0; sysLastNonSilent = playback.NonSilentPackets; sysSilentWindowPackets = playbackWave.Packets;
                        sysLastSound = Now();
                        Console.WriteLine("resuming " + Ms(cursor));
                        Console.Out.Flush();
                        begin();
                        lastHeartbeat = Now();
                        heartbeat();
                        Console.WriteLine("recording " + Ms(cursor));
                        Console.Out.Flush();
                    } else throw new RecorderFault(Faults.Internal, "Invalid recorder command/state.");
                }
                if (running) {
                    if (watcher.TakeCapture()) markLost(micStream, "mic");
                    // A followed system track already captures every output, so a new default or a
                    // newly arrived endpoint only means "follow this too": no outage, no gap.
                    var follow = playback as OutputFollow;
                    if (follow != null) { if (watcher.TakeRender() || watcher.TakeRenderTopology()) follow.Rescan(); }
                    else if (watcher.TakeRender()) markLost(playback, "system");
                    drain();
                    reconnect();
                    if (deviceLost) {
                        save("stopped", "device-lost", Now(), true);
                        heartbeat();
                        throw new RecorderFault(Faults.DeviceLost, "Both audio endpoints were lost for more than 15 seconds");
                    }
                }
                if (limitReached) { heartbeat(); Console.WriteLine("stopped " + Ms(cursor)); return; }
                long now = Now();
                if (now - lastHeartbeat >= TicksPerSecond) {
                    // Leave 250 ms of packet delivery slack at periodic checkpoints.
                    if (running) save("recording", "checkpoint", now - 2500000, false);
                    // While paused the committed cursor is unchanged, but the loop is responsive.
                    heartbeat();
                    // No audible sound for 20 seconds raises a brief warning that clears on recovery.
                    // ENDPOINT_UNUSED remains pinned-device-only; follow mode has no single endpoint.
                    if (running) {
                        long sysPackets = playbackWave.Packets;
                        long nonSilent = playback.NonSilentPackets;
                        // Update before recovery changes sysLastNonSilent and before publishing this frame.
                        if (sysLastSound == 0 || nonSilent != sysLastNonSilent) sysLastSound = now;
                        bool isFollow = playback is OutputFollow;
                        if (sysSilentWarned && nonSilent > sysWarnedNonSilent) {
                            sysSilentWarned = false;
                            sysNoPacketsSince = 0; sysSilentSince = 0; sysNoSessionSince = 0;
                            sysLastNonSilent = nonSilent; sysSilentWindowPackets = sysPackets;
                            Console.WriteLine("event {\"type\":\"system-sound-resumed\",\"track\":\"system\"}");
                        }
                        if (sysPackets != sysLastPackets) { sysLastPackets = sysPackets; sysNoPacketsSince = 0; }
                        else if (sysNoPacketsSince == 0) { sysNoPacketsSince = now; }
                        if (nonSilent != sysLastNonSilent) {
                            sysLastNonSilent = nonSilent;
                            sysSilentWindowPackets = sysPackets;
                            sysSilentSince = 0;
                        } else if (sysPackets > sysSilentWindowPackets && sysNoPacketsSince == 0) {
                            if (sysSilentSince == 0) sysSilentSince = now;
                        } else if (sysNoPacketsSince != 0 && now - sysNoPacketsSince >= 2 * TicksPerSecond) {
                            sysSilentSince = 0;
                        }
                        if (playback.SessionCount > 0) sysNoSessionSince = 0;
                        else if (sysNoSessionSince == 0 && sysPackets > 0) sysNoSessionSince = now;
                        if (!sysSilentWarned && !isFollow && sysNoPacketsSince != 0 && now - sysNoPacketsSince >= 20 * TicksPerSecond) {
                            sysSilentWarned = true;
                            sysWarnedNonSilent = nonSilent;
                            Console.WriteLine("warn RECORDER_SYSTEM_NO_PACKETS system playback received no data for 20 seconds");
                            Console.WriteLine("event {\"type\":\"system-no-packets\",\"track\":\"system\"}");
                        } else if (!sysSilentWarned && sysSilentSince != 0 && now - sysSilentSince >= 20 * TicksPerSecond &&
                            (sysPackets - sysSilentWindowPackets) > 100) {
                            sysSilentWarned = true;
                            sysWarnedNonSilent = nonSilent;
                            Console.WriteLine("warn RECORDER_SYSTEM_SILENT system playback delivered only silent packets for 20 seconds");
                            Console.WriteLine("event {\"type\":\"system-silent\",\"track\":\"system\"}");
                        } else if (!sysSilentWarned && !isFollow && sysNoSessionSince != 0 &&
                            now - sysNoSessionSince >= 20 * TicksPerSecond && playback.SessionCount == 0 && playback.OnlySilence) {
                            sysSilentWarned = true;
                            sysWarnedNonSilent = nonSilent;
                            Console.WriteLine("warn RECORDER_SYSTEM_ENDPOINT_UNUSED no application is playing on the pinned system endpoint");
                            Console.WriteLine("event {\"type\":\"endpoint-unused\",\"track\":\"system\"}");
                        }
                    }
                    telemetry();
                    if (running && !skewChecked) {
                        long? skew = micWave.FirstSkew ?? playbackWave.FirstSkew;
                        if (skew.HasValue) {
                            skewChecked = true;
                            if (Math.Abs(skew.Value) > 5000000L)
                                Console.WriteLine("warn RECORDER_TIMESTAMP_SKEW first packet deviates more than 500 ms from the host clock");
                        }
                    }
                    long totalPackets = micWave.Packets + playbackWave.Packets;
                    long totalBad = micWave.BadTimestamps + playbackWave.BadTimestamps;
                    if (now - windowStart >= 60 * TicksPerSecond) {
                        long packetDelta = totalPackets - windowPackets;
                        long badDelta = totalBad - windowBad;
                        if (packetDelta > 100 && badDelta * 100.0 / packetDelta > 5.0 &&
                            now - lastDriftWarn > 5 * 60 * TicksPerSecond) {
                            lastDriftWarn = now;
                            Console.WriteLine("warn RECORDER_TIMESTAMP_DRIFT timestamp fallback above 5% in the last minute");
                        }
                        windowStart = now; windowPackets = totalPackets; windowBad = totalBad;
                    }
                    if (running && ++checkpoints % 10 == 0) {
                        try { disk(); }
                        catch (RecorderFault fault) {
                            if (fault.Code != Faults.DiskFull) throw;
                            try { save("stopped", "disk-full", Now(), true); }
                            catch (IOException) { }
                            heartbeat();
                            Console.WriteLine("error RECORDER_DISK_FULL " + fault.Message);
                            return;
                        }
                    }
                    if (limitReached) { Console.WriteLine("stopped " + Ms(cursor)); return; }
                }
                Thread.Sleep(5);
            }
        }
    }
}
