# Standalone, no Pester or hardware. Run: pwsh -NoProfile -File tests/windows-audio-capture.Tests.ps1
$ErrorActionPreference = 'Stop'
$probe = Join-Path (Split-Path -Parent $PSScriptRoot) 'scripts/windows-audio-capture.ps1'

function Assert-True([bool]$condition, [string]$message) {
    if (-not $condition) { throw $message }
}

function Assert-Rejected([scriptblock]$action, [string]$errorPattern) {
    $caught = ''
    try { $null = & $action } catch { $caught = $_.FullyQualifiedErrorId }
    Assert-True ($caught -like $errorPattern) "Expected rejection '$errorPattern'; got '$caught'."
}

function Read-Wav([string]$file) {
    [byte[]]$bytes = [IO.File]::ReadAllBytes($file)
    $text = [Text.Encoding]::ASCII
    Assert-True ($text.GetString($bytes, 0, 4) -eq 'RIFF') "Missing RIFF in '$file'."
    Assert-True ([BitConverter]::ToUInt32($bytes, 4) + 8 -eq $bytes.Length) "Incorrect RIFF length in '$file'."
    Assert-True ($text.GetString($bytes, 8, 4) -eq 'WAVE') "Missing WAVE in '$file'."
    $chunks = @{}
    for ($offset = 12; $offset -lt $bytes.Length;) {
        $id = $text.GetString($bytes, $offset, 4)
        $size = [BitConverter]::ToUInt32($bytes, ($offset + 4))
        $start = $offset + 8
        Assert-True ($start + $size + ($size % 2) -le $bytes.Length) "Truncated chunk '$id' in '$file'."
        Assert-True (-not $chunks.ContainsKey($id)) "Duplicate chunk '$id' in '$file'."
        $chunks[$id] = @{ start = $start; size = $size }
        $offset = $start + $size + ($size % 2)
    }
    Assert-True ($chunks.ContainsKey('fmt ') -and $chunks.ContainsKey('data')) "Missing fmt/data in '$file'."
    $fmt = $chunks['fmt '].start
    $formatTag = [BitConverter]::ToUInt16($bytes, $fmt)
    $subtype = if ($formatTag -eq 0xfffe) { [Guid]::new([byte[]]$bytes[($fmt + 24)..($fmt + 39)]) } else { $null }
    @{
        bytes = $bytes; chunks = $chunks; formatTag = $formatTag; subtype = $subtype
        channels = [BitConverter]::ToUInt16($bytes, ($fmt + 2))
        sampleRate = [BitConverter]::ToUInt32($bytes, ($fmt + 4))
        blockAlign = [BitConverter]::ToUInt16($bytes, ($fmt + 12))
        bits = [BitConverter]::ToUInt16($bytes, ($fmt + 14))
    }
}

$noAction = & $probe | ConvertFrom-Json
Assert-True ($noAction.mode -eq 'no-action' -and $noAction.audioAccess -eq $false) 'Default mode must do nothing.'
Assert-True ($null -eq ('MeetingProbe.WindowsAudioCapture' -as [type])) 'Default mode compiled the capture code.'

Assert-Rejected { & $probe -Synthetic -CompileOnly } 'AmbiguousParameterSet*'
Assert-Rejected { & $probe -Synthetic -DurationSeconds 0 } 'ParameterArgumentValidationError*'
Assert-Rejected { & $probe -Synthetic -DurationSeconds 61 } 'ParameterArgumentValidationError*'
Assert-Rejected { & $probe -Synthetic -OutputDirectory $probe } '-OutputDirectory must be a filesystem directory.*'
$compile = & $probe -CompileOnly | ConvertFrom-Json
Assert-True ($compile.compiled -and $compile.mode -eq 'compile-only' -and $compile.audioAccess -eq $false) 'Compile-only contract failed.'

$testRoot = Join-Path $PSScriptRoot ('.windows-audio-fixture-' + [Guid]::NewGuid().ToString('N'))
$root = New-Item -ItemType Directory -Path $testRoot
try {
    $report = & $probe -Synthetic -OutputDirectory $root.FullName -DurationSeconds 1 | ConvertFrom-Json
    Assert-True ($report.mode -eq 'synthetic' -and $report.audioAccess -eq $false -and $report.bothTracksHaveFrames) 'Synthetic run contract failed.'
    Assert-True ($report.tracks.Count -eq 2) 'Expected separate capture and render track reports.'
    Assert-True (@(Get-ChildItem -LiteralPath $report.outputDirectory -Force).Count -eq 2) 'Expected two finalized WAV files only.'
    $mic = Read-Wav (Join-Path $report.outputDirectory 'microphone.wav')
    $render = Read-Wav (Join-Path $report.outputDirectory 'system-playback.wav')
    Assert-True ($mic.formatTag -eq 1 -and $mic.sampleRate -eq 16000 -and $mic.channels -eq 1 -and $mic.bits -eq 16 -and $mic.blockAlign -eq 2) 'Unexpected microphone format.'
    Assert-True ($render.formatTag -eq 0xfffe -and $render.subtype -eq '00000003-0000-0010-8000-00aa00389b71' -and $render.sampleRate -eq 48000 -and $render.channels -eq 2 -and $render.bits -eq 32 -and $render.blockAlign -eq 8) 'Unexpected playback format.'
    $micData = $mic.chunks['data']
    $renderData = $render.chunks['data']
    Assert-True ($micData.size -eq 32000 -and $renderData.size -eq 384000) 'Unexpected WAV duration/byte lengths.'
    Assert-True ([BitConverter]::ToUInt32($render.bytes, $render.chunks['fact'].start) -eq 48000) 'Non-PCM fact sample count is incorrect.'
    Assert-True ($report.tracks[0].frames -eq 16000 -and $report.tracks[0].silentFrames -eq 8000 -and $report.tracks[1].frames -eq 48000 -and $report.tracks[1].silentFrames -eq 24000) 'Unexpected reported frame counts.'
    Assert-True ([BitConverter]::ToInt16($mic.bytes, ($micData.start + 2)) -ne 0) 'Mic tone missing in first half.'
    foreach ($index in ($micData.start + 16000)..($micData.start + 31999)) {
        if ($mic.bytes[$index] -ne 0) { throw 'Mic second half is not silent.' }
    }
    foreach ($index in $renderData.start..($renderData.start + 191999)) {
        if ($render.bytes[$index] -ne 0) { throw 'Playback first half is not silent.' }
    }
    Assert-True ([BitConverter]::ToSingle($render.bytes, ($renderData.start + 192008)) -gt 0.01) 'Playback tone missing in second half.'
    Write-Output 'PASS: no-op, input rejection, compile-only, independent WAV headers and samples (mic 16000 / playback 48000 frames), no audio access.'
} finally {
    $resolved = (Resolve-Path -LiteralPath $testRoot).ProviderPath
    if ($resolved -ne $testRoot -or (Split-Path -Parent $resolved) -ne $PSScriptRoot) {
        throw "Unexpected fixture path; cleanup refused: $resolved"
    }
    Remove-Item -LiteralPath $resolved -Recurse -Force
}
