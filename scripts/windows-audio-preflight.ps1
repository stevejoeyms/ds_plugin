# Requires PowerShell on Windows. Queries endpoints; never starts capture.
$ErrorActionPreference = 'Stop'
if (-not [Environment]::OSVersion.Platform.Equals([PlatformID]::Win32NT)) {
    throw 'Windows is required.'
}
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class MeetingEndpointProbe {
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    private class EnumeratorClass { }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IEnumerator {
        [PreserveSig] int EnumAudioEndpoints(int flow, uint mask, out IntPtr collection);
        [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IDevice device);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IDevice {
        [PreserveSig] int Activate(ref Guid iid, uint clsctx, IntPtr parameters, out IntPtr result);
        [PreserveSig] int OpenPropertyStore(uint access, out IntPtr result);
        [PreserveSig] int GetId(out IntPtr id);
        [PreserveSig] int GetState(out uint state);
    }

    public sealed class Result {
        public string source { get; set; }
        public uint? deviceState { get; set; }
        public bool active { get { return deviceState == 1; } }
        public string error { get; set; }
    }

    public static Result Query(int flow) {
        var report = new Result { source = flow == 0 ? "system-playback" : "microphone" };
        IEnumerator enumerator = null;
        IDevice device = null;
        try {
            enumerator = (IEnumerator)new EnumeratorClass();
            int hr = enumerator.GetDefaultAudioEndpoint(flow, 0, out device); // eConsole
            Marshal.ThrowExceptionForHR(hr);
            uint state;
            Marshal.ThrowExceptionForHR(device.GetState(out state));
            report.deviceState = state;
        }
        catch (Exception e) {
            report.error = e.GetType().Name + " HRESULT 0x" + e.HResult.ToString("X8");
        }
        finally {
            if (device != null) Marshal.ReleaseComObject(device);
            if (enumerator != null) Marshal.ReleaseComObject(enumerator);
        }
        return report;
    }
}
'@
$endpoints = @([MeetingEndpointProbe]::Query(0), [MeetingEndpointProbe]::Query(1))
[ordered]@{ mode = 'readonly-endpoint-preflight'; service = (Get-Service Audiosrv).Status.ToString(); endpoints = $endpoints } | ConvertTo-Json -Depth 4
if (@($endpoints | Where-Object { -not $_.active }).Count -gt 0) { exit 2 }
