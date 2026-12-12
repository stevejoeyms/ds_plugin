[CmdletBinding()]
param(
    [switch]$CompileOnly,
    [switch]$ListDevices,
    [switch]$Probe,
    [int]$ProbeMs = 4000,
    # Renders a WAV straight to one render endpoint so the settings-page test tone
    # lands on the same device the probe captures.
    [switch]$PlayTone,
    [string]$ToneEndpoint = '',
    [string]$ToneFile = ''
)
$ErrorActionPreference = 'Stop'
try {
    Add-Type -Path (Join-Path $PSScriptRoot 'WindowsRecorder.cs')
    if ($CompileOnly) { Write-Output 'WindowsRecorder compiled (no capture)'; exit 0 }
    if (-not [Console]::IsInputRedirected -or -not [Console]::IsOutputRedirected) {
        throw 'Recorder requires the host control pipes.'
    }
    [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
    $micId = $env:MEETING_RECORDER_MIC_DEVICE
    $sysId = $env:MEETING_RECORDER_SYSTEM_DEVICE
    $sysPolicy = $env:MEETING_RECORDER_SYSTEM_POLICY
    if (-not $sysPolicy) { $sysPolicy = 'default' }
    if ($ListDevices) {
        [MeetingWorkspace.WindowsRecorder]::ListDevices()
        exit 0
    }
    if ($Probe) {
        [MeetingWorkspace.WindowsRecorder]::Probe($micId, $sysId, $sysPolicy, $ProbeMs)
        exit 0
    }
    if ($PlayTone) {
        [MeetingWorkspace.WindowsRecorder]::PlayTone($ToneEndpoint, $ToneFile)
        exit 0
    }
    $directory = $env:MEETING_RECORDER_DIRECTORY
    if (-not $directory -or -not [IO.Path]::IsPathRooted($directory) -or -not [IO.Directory]::Exists($directory)) {
        throw 'Recorder output directory does not exist.'
    }
    [MeetingWorkspace.WindowsRecorder]::Run($directory, $micId, $sysId, $sysPolicy)
} catch {
    [Console]::Error.WriteLine($_.Exception.GetBaseException().Message)
    exit 1
}
