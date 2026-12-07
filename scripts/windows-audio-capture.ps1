# Windows-only probe. No endpoint is opened without an explicit -Start.
[CmdletBinding(DefaultParameterSetName = 'Help', PositionalBinding = $false)]
param(
    [Parameter(ParameterSetName = 'Live')][switch]$Start,
    [Parameter(ParameterSetName = 'Synthetic')][switch]$Synthetic,
    [Parameter(ParameterSetName = 'Compile')][switch]$CompileOnly,
    [Parameter(ParameterSetName = 'Live')]
    [Parameter(ParameterSetName = 'Synthetic')]
    [ValidateRange(1, 60)][int]$DurationSeconds = 5,
    [Parameter(ParameterSetName = 'Live')]
    [Parameter(ParameterSetName = 'Synthetic')]
    [string]$OutputDirectory
)

$ErrorActionPreference = 'Stop'
if (-not ($Start -or $Synthetic -or $CompileOnly)) {
    [ordered]@{
        mode = 'no-action'; audioAccess = $false
        usage = '-CompileOnly | -Synthetic -OutputDirectory <existing local directory> | -Start -OutputDirectory <existing local directory> (authorized use only)'
    } | ConvertTo-Json -Compress
    return
}

if ($Start -and -not [Environment]::OSVersion.Platform.Equals([PlatformID]::Win32NT)) {
    throw 'Live WASAPI capture requires Windows.'
}

if (-not $CompileOnly) {
    if ([string]::IsNullOrWhiteSpace($OutputDirectory)) {
        throw 'Specify -OutputDirectory as an existing local directory for the output WAV files.'
    }
    $outputRoot = Get-Item -LiteralPath $OutputDirectory -Force
    if ($outputRoot -isnot [IO.DirectoryInfo]) {
        throw '-OutputDirectory must be a filesystem directory.'
    }
    $drivePath = [IO.Path]::GetPathRoot($outputRoot.FullName)
    if ([Environment]::OSVersion.Platform.Equals([PlatformID]::Win32NT) -and $drivePath -notmatch '^[A-Za-z]:[\\/]$') {
        throw '-OutputDirectory must be on a local drive, not a UNC path.'
    }
    if ([IO.DriveInfo]::new($drivePath).DriveType -ne [IO.DriveType]::Fixed) {
        throw '-OutputDirectory must be on a fixed local drive.'
    }
    for ($ancestor = $outputRoot; $null -ne $ancestor; $ancestor = $ancestor.Parent) {
        if ($ancestor.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw '-OutputDirectory and its parents must not be reparse points.'
        }
    }
}

if (-not ('MeetingProbe.WindowsAudioCapture' -as [type])) {
    Add-Type -Path (Join-Path $PSScriptRoot 'windows-audio-capture.cs')
}
if ($CompileOnly) {
    [ordered]@{ mode = 'compile-only'; audioAccess = $false; compiled = $true } | ConvertTo-Json -Compress
    return
}

$runName = 'windows-audio-' + [Guid]::NewGuid().ToString('N')
$runPath = Join-Path $outputRoot.FullName $runName
$null = New-Item -ItemType Directory -Path $runPath
if ($Start) {
    Write-Warning 'Capturing the default microphone and system playback, including other apps using the default output.'
    $mode = 'live-wasapi'
} else {
    $mode = 'synthetic'
}
try {
    $tracks = if ($Start) {
        [MeetingProbe.WindowsAudioCapture]::Record($runPath, $DurationSeconds)
    } else {
        [MeetingProbe.WindowsAudioCapture]::GenerateFixture($runPath, $DurationSeconds)
    }
} catch {
    throw "Audio probe failed in '$runPath': $($_.Exception.GetBaseException().Message) Any output left in this directory is incomplete."
}

[ordered]@{
    mode = $mode; audioAccess = [bool]$Start; outputDirectory = $runPath
    requestedDurationSeconds = $DurationSeconds
    bothTracksHaveFrames = @($tracks | Where-Object frames -gt 0).Count -eq 2
    tracks = @($tracks)
} | ConvertTo-Json -Depth 5
