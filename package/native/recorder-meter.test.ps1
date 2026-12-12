$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$cs = Get-Content (Join-Path $root 'WindowsRecorder.cs') -Raw
Add-Type -TypeDefinition $cs -Language CSharp

$flags = [System.Reflection.BindingFlags]'NonPublic, Public, Static, Instance'
$asm = [MeetingWorkspace.WindowsRecorder].Assembly
$formatType = $asm.GetType('MeetingWorkspace.WindowsRecorder+Format', $true)
$readSample = $formatType.GetMethod('ReadSample', $flags)

# Build a synthetic 24-bit PCM Format (WAVEFORMATEX: tag=1, ch=1, rate=48000, align=3, bits=24)
$fmtBytes = New-Object byte[] 16
[BitConverter]::GetBytes([uint16]1).CopyTo($fmtBytes, 0)
[BitConverter]::GetBytes([uint16]1).CopyTo($fmtBytes, 2)
[BitConverter]::GetBytes([int32]48000).CopyTo($fmtBytes, 4)
[BitConverter]::GetBytes([int32](48000 * 3)).CopyTo($fmtBytes, 8)
[BitConverter]::GetBytes([uint16]3).CopyTo($fmtBytes, 12)
[BitConverter]::GetBytes([uint16]24).CopyTo($fmtBytes, 14)
$ctor = $formatType.GetConstructor($flags, $null, [type[]]@([byte[]]), $null)
$argList = New-Object 'object[]' 1
$argList[0] = [byte[]]$fmtBytes
$fmt24 = $ctor.Invoke($argList)

# Test positive half-scale (+0.5 -> ~0x400000) and negative half-scale (-0.5 -> ~0xC00000) in 24-bit little-endian PCM
$buf = [byte[]]@(0x00, 0x00, 0x40, 0x00, 0x00, 0xC0)
$pos = [float]$readSample.Invoke($null, @([object]$buf, 0, $fmt24))
$neg = [float]$readSample.Invoke($null, @([object]$buf, 3, $fmt24))
if ([Math]::Abs($pos - 0.5) -gt 0.001) { throw "Unexpected +0.5 24-bit sample: $pos" }
if ([Math]::Abs($neg + 0.5) -gt 0.001) { throw "Unexpected -0.5 24-bit sample: $neg" }

# Test Track.Measure via reflection on a 24-bit PCM buffer (64 frames at 0.5 amplitude)
$trackType = $asm.GetType('MeetingWorkspace.WindowsRecorder+Track', $true)
$trackObj = [System.Runtime.Serialization.FormatterServices]::GetUninitializedObject($trackType)
$measure = $trackType.GetMethod('Measure', $flags)
$takeRms = $trackType.GetMethod('TakeRms', $flags)

$frames = 64
$pcm24 = New-Object byte[] ($frames * 3)
for ($i = 0; $i -lt $frames; $i++) {
  $pcm24[$i * 3 + 0] = 0x00
  $pcm24[$i * 3 + 1] = 0x00
  $pcm24[$i * 3 + 2] = 0x40
}
$mArgs = New-Object 'object[]' 3
$mArgs[0] = [byte[]]$pcm24
$mArgs[1] = [int]$pcm24.Length
$mArgs[2] = $fmt24
$null = $measure.Invoke($trackObj, $mArgs)
$rms = [double]$takeRms.Invoke($trackObj, @())
if ([Math]::Abs($rms - 0.5) -gt 0.001) { throw "Unexpected 24-bit PCM RMS: $rms" }

Write-Output "Metering tests passed (24-bit PCM ReadSample + Track.Measure RMS=$rms)"
