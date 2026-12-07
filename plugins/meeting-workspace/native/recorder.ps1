[CmdletBinding()]
param([switch]$CompileOnly)
$ErrorActionPreference = 'Stop'
try {
    Add-Type -Path (Join-Path $PSScriptRoot 'WindowsRecorder.cs')
    if ($CompileOnly) { Write-Output 'WindowsRecorder compiled (no capture)'; exit 0 }
    if (-not [Console]::IsInputRedirected -or -not [Console]::IsOutputRedirected) {
        throw 'Recorder requires the host control pipes.'
    }
    $directory = $env:MEETING_RECORDER_DIRECTORY
    if (-not $directory -or -not [IO.Path]::IsPathRooted($directory) -or -not [IO.Directory]::Exists($directory)) {
        throw 'Recorder output directory does not exist.'
    }
    [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
    [MeetingWorkspace.WindowsRecorder]::Run($directory)
} catch {
    [Console]::Error.WriteLine($_.Exception.GetBaseException().Message)
    exit 1
}
