#Requires -Version 5.1
<#!
.SYNOPSIS
Creates synthetic offline ASR WAV fixtures using installed Windows desktop TTS.
.EXAMPLE
powershell.exe -NoProfile -File scripts/windows-asr-golden-fixture.ps1 -ListVoices
.EXAMPLE
powershell.exe -NoProfile -File scripts/windows-asr-golden-fixture.ps1 -OutputDirectory C:\Temp\existing-test-dir -IncludeLong
.NOTES
Run with Windows PowerShell 5.1 (System.Speech). No microphone, playback, model,
network or host application is needed. Files are fixture inputs, not ASR results.
Voice engine builds affect waveform bytes; timings fix the clip offsets only.
#>
[CmdletBinding(DefaultParameterSetName = 'Generate')]
param(
    [Parameter(Mandatory, ParameterSetName = 'Generate')]
    [string] $OutputDirectory,
    [Parameter(ParameterSetName = 'Generate')]
    [switch] $IncludeLong,
    [Parameter(Mandatory, ParameterSetName = 'Inventory')]
    [switch] $ListVoices
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT' -or $PSVersionTable.PSEdition -ne 'Desktop') {
    throw 'Run this fixture with Windows PowerShell 5.1 (powershell.exe).'
}

function Get-LocalOutputDirectory([string] $Path) {
    $absolute = [IO.Path]::GetFullPath($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Path))
    $root = [IO.Path]::GetPathRoot($absolute)
    if ($root -notmatch '^[A-Za-z]:\\$' -or [IO.DriveInfo]::new($root).DriveType -notin @('Fixed', 'Removable', 'Ram')) {
        throw 'OutputDirectory must be on a local Windows drive.'
    }
    # Reject junctions, symlinks, and mount points before probing their children.
    $directory = $root
    foreach ($part in ($absolute.Substring($root.Length) -split '\\' | Where-Object { $_ })) {
        $directory = [IO.Path]::Combine($directory, $part)
        $attributes = [IO.File]::GetAttributes($directory)
        if (-not ($attributes -band [IO.FileAttributes]::Directory) -or
            ($attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'OutputDirectory must be an existing local directory without reparse points.'
        }
    }
    return $directory
}

function Write-PcmWave([string] $Path, [byte[]] $Pcm, [int] $Seconds) {
    $byteCount = $Seconds * $bytesPerSecond
    $stream = [IO.File]::Open($Path, 'CreateNew', 'Write', 'None')
    try {
        $writer = [IO.BinaryWriter]::new($stream)
        try {
            $writer.Write([Text.Encoding]::ASCII.GetBytes('RIFF'))
            $writer.Write([int] (36 + $byteCount))
            $writer.Write([Text.Encoding]::ASCII.GetBytes('WAVEfmt '))
            $writer.Write([int] 16)
            $writer.Write([int16] 1) # Linear PCM
            $writer.Write([int16] 1) # mono
            $writer.Write([int] $sampleRate)
            $writer.Write([int] $bytesPerSecond)
            $writer.Write([int16] 2) # block alignment
            $writer.Write([int16] 16)
            $writer.Write([Text.Encoding]::ASCII.GetBytes('data'))
            $writer.Write([int] $byteCount)
            # Reuse exactly the same PCM; no repeated TTS calls for the long fixture.
            for ($remaining = $byteCount; $remaining -gt 0; $remaining -= $count) {
                $count = [Math]::Min($Pcm.Length, $remaining)
                $writer.Write($Pcm, 0, $count)
            }
        } finally {
            $writer.Dispose()
        }
    } finally {
        $stream.Dispose()
    }
}

function Write-Report($Report) {
    $previousEncoding = [Console]::OutputEncoding
    try {
        [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
        Write-Output (ConvertTo-Json -InputObject $Report -Depth 6)
    } finally {
        [Console]::OutputEncoding = $previousEncoding
    }
}

Add-Type -AssemblyName System.Speech
$sampleRate = 16000
$bytesPerSecond = $sampleRate * 2
$shortSeconds = 35
$longSeconds = 600
$synth = [System.Speech.Synthesis.SpeechSynthesizer]::new()
try {
    $voices = @($synth.GetInstalledVoices() | ForEach-Object {
        $info = $_.VoiceInfo
        [pscustomobject]@{ name = $info.Name; culture = $info.Culture.Name; enabled = $_.Enabled; vendor = $info.AdditionalInfo['Vendor'] }
    } | Sort-Object name, culture)
    # Limit synthesis to Microsoft desktop voices, not OneCore, cloud, or third-party providers.
    $desktop = @($voices | Where-Object { $_.enabled -and $_.vendor -eq 'Microsoft' -and $_.name -like 'Microsoft * Desktop' })
    $selected = [ordered]@{
        en = $desktop | Where-Object { $_.culture -like 'en-*' } | Sort-Object @{ Expression = { $_.culture -ne 'en-US' } }, name | Select-Object -First 1
        zh = $desktop | Where-Object { $_.culture -like 'zh-*' } | Sort-Object @{ Expression = { $_.culture -ne 'zh-CN' } }, name | Select-Object -First 1
    }
    $report = [ordered]@{ engine = 'System.Speech'; voices = $voices; selected = $selected }
    if ($ListVoices) {
        Write-Report $report
        return
    }
    if (-not $selected.en -or -not $selected.zh) {
        $missing = @('en', 'zh' | Where-Object { -not $selected[$_] }) -join ', '
        $available = @($voices | Where-Object enabled | ForEach-Object { "$($_.name) [$($_.culture)]" }) -join '; '
        if (-not $available) { $available = '(none)' }
        throw "Missing offline Microsoft desktop TTS voice(s): $missing. Enabled voices: $available. Run with -ListVoices for full inventory."
    }

    $directory = Get-LocalOutputDirectory $OutputDirectory
    $shortPath = [IO.Path]::Combine($directory, 'asr-golden-35s.wav')
    $longPath = [IO.Path]::Combine($directory, 'asr-golden-10m.wav')
    $outputPaths = @($shortPath)
    if ($IncludeLong) { $outputPaths += $longPath }
    foreach ($path in $outputPaths) {
        if (Test-Path -LiteralPath $path) { throw "Refusing to overwrite existing path: $path" }
    }

    # JSON escapes keep the source ASCII for Windows PowerShell 5.1 on every code page.
    $phrases = ConvertFrom-Json @'
[
  {"language":"en","startSeconds":1,"slotEndSeconds":5,"text":"The blue folder is ready."},
  {"language":"zh","startSeconds":8,"slotEndSeconds":14,"text":"\u8bf7\u628a\u65e5\u7a0b\u53d1\u7ed9\u5927\u5bb6\u3002"},
  {"language":"en","startSeconds":17,"slotEndSeconds":23,"text":"Review the budget on Friday."},
  {"language":"zh","startSeconds":26,"slotEndSeconds":32,"text":"\u4e0b\u5468\u4e00\u4e0a\u5348\u4e5d\u70b9\u5f00\u4f1a\u3002"}
]
'@
    $format = [System.Speech.AudioFormat.SpeechAudioFormatInfo]::new($sampleRate, 'Sixteen', 'Mono')
    $pcm = [byte[]]::new($shortSeconds * $bytesPerSecond)
    foreach ($phrase in $phrases) {
        $synth.SelectVoice($selected[$phrase.language].name)
        $stream = [IO.MemoryStream]::new()
        try {
            $synth.SetOutputToAudioStream($stream, $format)
            try { $synth.Speak($phrase.text) } finally { $synth.SetOutputToNull() }
            $clip = $stream.ToArray()
        } finally {
            $stream.Dispose()
        }
        $slotBytes = ($phrase.slotEndSeconds - $phrase.startSeconds) * $bytesPerSecond
        if ($clip.Length -eq 0 -or $clip.Length % 2 -ne 0 -or $clip.Length -gt $slotBytes -or
            [Array]::TrueForAll($clip, [Predicate[byte]]{ param($value) $value -eq 0 })) {
            throw "Invalid, silent, or oversized $($phrase.language) speech at $($phrase.startSeconds)s; no WAV was written."
        }
        [Array]::Copy($clip, 0, $pcm, $phrase.startSeconds * $bytesPerSecond, $clip.Length)
    }

    Write-PcmWave $shortPath $pcm $shortSeconds
    if ($IncludeLong) { Write-PcmWave $longPath $pcm $longSeconds }
    # Windows PowerShell 5.1 wraps ConvertFrom-Json arrays in a collection object; force a plain array.
    $report.phrases = @($phrases | ForEach-Object { $_ })
    $report.files = @([ordered]@{ path = $shortPath; seconds = $shortSeconds })
    if ($IncludeLong) { $report.files += [ordered]@{ path = $longPath; seconds = $longSeconds } }
    Write-Report $report
} finally {
    $synth.Dispose()
}
