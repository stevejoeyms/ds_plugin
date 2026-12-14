param(
  [string]$BridgeRoot = (Join-Path $env:LOCALAPPDATA 'DSHMeetingBridge'),
  [int]$LeaseGraceMs = 30000
)

$ErrorActionPreference = 'Stop'
$null = New-Item -ItemType Directory -Force -Path $BridgeRoot
$sessionsDir = Join-Path $BridgeRoot 'sessions'
$null = New-Item -ItemType Directory -Force -Path $sessionsDir

$recorderPs1 = Join-Path (Split-Path $PSScriptRoot -Parent) 'native\recorder.ps1'
$availPath = Join-Path $BridgeRoot 'availability.json'
$companionId = "$($env:COMPUTERNAME)-$PID"
$stdoutQueue = [System.Collections.Concurrent.ConcurrentQueue[string]]::new()

function Write-JsonAtomic([string]$Path, $Obj) {
  $tmp = "$Path.$PID.tmp"
  $json = $Obj | ConvertTo-Json -Depth 6
  [System.IO.File]::WriteAllText($tmp, $json, [System.Text.UTF8Encoding]::new($false))
  if (Test-Path $Path) { [System.IO.File]::Delete($Path) }
  [System.IO.File]::Move($tmp, $Path)
}

function Get-FileSha256([string]$Path) {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    $stream = [System.IO.File]::OpenRead($Path)
    try {
      $hash = $sha.ComputeHash($stream)
      return ([System.BitConverter]::ToString($hash) -replace '-', '').ToLowerInvariant()
    } finally { $stream.Dispose() }
  } finally { $sha.Dispose() }
}

function Finalize-PartialWav([string]$WorkDir, [string]$OutWav) {
  $cpPath = Join-Path $WorkDir 'recorder-checkpoint.json'
  $partial = Join-Path $WorkDir 'system-playback.wav.partial'
  $final = Join-Path $WorkDir 'system-playback.wav'
  if (Test-Path $final) { Copy-Item -Path $final -Destination $OutWav -Force; return $true }
  if (-not (Test-Path $partial) -or -not (Test-Path $cpPath)) { return $false }
  $cp = Get-Content -Path $cpPath -Raw | ConvertFrom-Json
  $sysMeta = $cp.tracks | Where-Object { $_.id -eq 'system' } | Select-Object -First 1
  if (-not $sysMeta -or $sysMeta.frames -le 0) { return $false }
  $align = [int]$sysMeta.channels * ([int]$sysMeta.bitsPerSample / 8)
  $dataSize = [uint32]([int64]$sysMeta.frames * $align)
  $header = [byte[]]::new(128)
  $fs = [System.IO.File]::Open($partial, [System.IO.FileMode]::Open, [System.IO.FileAccess]::ReadWrite, [System.IO.FileShare]::None)
  try {
    $read = $fs.Read($header, 0, $header.Length)
    $pos = 12
    $dataSizeOffset = -1
    while ($pos + 8 -le $read) {
      $id = [System.Text.Encoding]::ASCII.GetString($header, $pos, 4)
      $len = [BitConverter]::ToInt32($header, $pos + 4)
      if ($id -eq 'data') { $dataSizeOffset = $pos + 4; $dataOffset = $pos + 8; break }
      $pos += 8 + $len + ($len -band 1)
    }
    if ($dataSizeOffset -lt 0) { return $false }
    $totalLen = [int64]$dataOffset + $dataSize + ($dataSize -band 1)
    $fs.SetLength($totalLen)
    $bw = [System.IO.BinaryWriter]::new($fs)
    $fs.Position = 4; $bw.Write([uint32]($totalLen - 8))
    $fs.Position = $dataSizeOffset; $bw.Write($dataSize)
    $bw.Flush()
  } finally { $fs.Dispose() }
  Copy-Item -Path $partial -Destination $OutWav -Force
  return $true
}

Write-Host "[DSH Companion] BridgeRoot: $BridgeRoot"
Write-Host "[DSH Companion] Waiting for recording commands from VDI (Ctrl+C to stop)..."

$activeSession = $null
$recorderProc = $null
$outEvent = $null
$lastAvailAt = [DateTimeOffset]::MinValue

function Cleanup-Recorder {
  if ($script:outEvent) { Unregister-Event -SourceIdentifier $script:outEvent.Name -ErrorAction SilentlyContinue; $script:outEvent = $null }
  if ($script:recorderProc -and -not $script:recorderProc.HasExited) {
    try { $script:recorderProc.StandardInput.WriteLine('stop'); $script:recorderProc.StandardInput.Flush(); $script:recorderProc.WaitForExit(15000) | Out-Null } catch {}
    if (-not $script:recorderProc.HasExited) { try { $script:recorderProc.Kill() } catch {} }
  }
  $script:recorderProc = $null
}

try {
  while ($true) {
    $now = [DateTimeOffset]::UtcNow
    if (($now - $lastAvailAt).TotalMilliseconds -ge 3000) {
      Write-JsonAtomic $availPath @{
        version = 1
        companionId = $companionId
        endpointName = "$($env:COMPUTERNAME) 本机音频"
        capabilities = @('wasapi-loopback')
        updatedAtUtc = $now.ToString('o')
      }
      $lastAvailAt = $now
    }

    foreach ($dir in (Get-ChildItem -Path $sessionsDir -Directory -ErrorAction SilentlyContinue)) {
      $reqPath = Join-Path $dir.FullName 'request.json'
      $cmdDir = Join-Path $dir.FullName 'commands'
      $ackDir = Join-Path $dir.FullName 'acknowledgments'
      $resPath = Join-Path $dir.FullName 'result.json'
      if (-not (Test-Path $reqPath) -or (Test-Path $resPath)) { continue }
      $null = New-Item -ItemType Directory -Force -Path $ackDir

      $cmds = Get-ChildItem -Path $cmdDir -Filter '*.json' -ErrorAction SilentlyContinue | Sort-Object Name
      foreach ($cmdFile in $cmds) {
        $seqTag = $cmdFile.BaseName.Split('-')[0]
        $ackPath = Join-Path $ackDir "$seqTag.json"
        if (Test-Path $ackPath) { continue }
        $cmd = Get-Content -Path $cmdFile.FullName -Raw | ConvertFrom-Json
        $accepted = $false
        $reason = ''

        if ($cmd.version -ne 1) {
          $reason = 'unsupported_version'
        } elseif ($cmd.operation -eq 'start') {
          if ($activeSession) {
            $reason = if ($activeSession.id -eq $cmd.sessionId -and $activeSession.generation -eq $cmd.generation) { 'already_started' } else { 'busy' }
            $accepted = ($reason -eq 'already_started')
          } else {
            $workDir = Join-Path $dir.FullName 'capture'
            $null = New-Item -ItemType Directory -Force -Path $workDir
            $psi = [System.Diagnostics.ProcessStartInfo]::new('powershell.exe',
              "-NoLogo -NoProfile -NonInteractive -MTA -ExecutionPolicy Bypass -File `"$recorderPs1`"")
            $psi.EnvironmentVariables['MEETING_RECORDER_DIRECTORY'] = $workDir
            $psi.UseShellExecute = $false
            $psi.RedirectStandardInput = $true
            $psi.RedirectStandardOutput = $true
            $psi.RedirectStandardError = $true
            $psi.CreateNoWindow = $true
            $recorderProc = [System.Diagnostics.Process]::Start($psi)
            $outEvent = Register-ObjectEvent -InputObject $recorderProc -EventName OutputDataReceived -Action {
              if ($EventArgs.Data) { $Event.MessageData.Enqueue($EventArgs.Data) }
            } -MessageData $stdoutQueue
            $recorderProc.BeginOutputReadLine()
            $recorderProc.StandardInput.WriteLine('start')
            $recorderProc.StandardInput.Flush()

            $started = $false
            $waitUntil = [DateTimeOffset]::UtcNow.AddSeconds(15)
            while ([DateTimeOffset]::UtcNow -lt $waitUntil) {
              $line = $null
              if ($stdoutQueue.TryDequeue([ref]$line)) {
                if ($line -match '^recording\s+') { $started = $true; break }
                if ($line -match '^error\s+') { $reason = $line; break }
              }
              Start-Sleep -Milliseconds 50
            }
            if ($started) {
              $accepted = $true
              $activeSession = @{
                id = $cmd.sessionId
                generation = $cmd.generation
                lastSeq = [int]$cmd.sequence
                dir = $dir.FullName
                workDir = $workDir
                startedAtUtc = [DateTimeOffset]::UtcNow.ToString('o')
                hbSeq = 0
              }
              Write-Host "[DSH Companion] Started capture for session $($cmd.sessionId)"
            } else {
              Cleanup-Recorder
              if (-not $reason) { $reason = 'start_timeout' }
            }
          }
        } elseif ($activeSession -and $cmd.sessionId -eq $activeSession.id -and $cmd.generation -eq $activeSession.generation -and [int]$cmd.sequence -eq ($activeSession.lastSeq + 1)) {
          $activeSession.lastSeq = [int]$cmd.sequence
          if ($cmd.operation -eq 'pause' -or $cmd.operation -eq 'resume') {
            $recorderProc.StandardInput.WriteLine($cmd.operation)
            $recorderProc.StandardInput.Flush()
            $accepted = $true
          } elseif ($cmd.operation -eq 'stop') {
            Cleanup-Recorder
            $dstWav = Join-Path $activeSession.dir 'system-playback.wav'
            if (Finalize-PartialWav $activeSession.workDir $dstWav) {
              $sha = Get-FileSha256 $dstWav
              Write-JsonAtomic $resPath @{
                version = 1
                sessionId = $activeSession.id
                generation = $activeSession.generation
                startedAtUtc = $activeSession.startedAtUtc
                stoppedAtUtc = [DateTimeOffset]::UtcNow.ToString('o')
                sha256 = $sha
              }
              $accepted = $true
            } else {
              $reason = 'finalize_failed'
            }
            $activeSession = $null
            Write-Host "[DSH Companion] Finalized session $($cmd.sessionId)"
          }
        } else {
          $reason = 'invalid_session_or_sequence'
        }

        Write-JsonAtomic $ackPath @{
          version = 1
          sessionId = $cmd.sessionId
          generation = $cmd.generation
          sequence = $cmd.sequence
          operation = $cmd.operation
          accepted = $accepted
          reason = $reason
          acknowledgedAtUtc = [DateTimeOffset]::UtcNow.ToString('o')
        }
      }
    }

    if ($activeSession -and $recorderProc) {
      $line = $null
      while ($stdoutQueue.TryDequeue([ref]$line)) {
        if ($line -and $line.StartsWith('telemetry ')) {
          try {
            $tel = $line.Substring(10) | ConvertFrom-Json
            $activeSession.hbSeq += 1
            Write-JsonAtomic (Join-Path $activeSession.dir 'heartbeat.json') @{
              version = 1
              sessionId = $activeSession.id
              generation = $activeSession.generation
              sequence = $activeSession.hbSeq
              state = 'recording'
              committedElapsedMs = [int]$tel.ms
              sysRms = [double]$tel.sysRms
              sysSilentMs = [int]($tel.sysSilentMs)
              diskFreeMb = [int]($tel.diskFreeMb)
              updatedAtUtc = [DateTimeOffset]::UtcNow.ToString('o')
            }
          } catch {}
        }
      }
      $req = Get-Content -Path (Join-Path $activeSession.dir 'request.json') -Raw -ErrorAction SilentlyContinue | ConvertFrom-Json
      $expired = (-not $req) -or (-not $req.leaseExpiresAtUtc) -or ($now -gt ([DateTimeOffset]::Parse($req.leaseExpiresAtUtc)).AddMilliseconds($LeaseGraceMs))
      if ($expired) {
        Write-Warning "[DSH Companion] VDI lease expired or missing; stopping capture safely."
        Cleanup-Recorder
        $activeSession = $null
      }
    }

    Start-Sleep -Milliseconds 200
  }
} finally {
  Cleanup-Recorder
}
