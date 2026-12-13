# Windows meeting recorder

The host owns the recorder; a browser neither opens capture devices nor controls the process directly. The controller starts Windows PowerShell in a hidden MTA process only on `start(dir)`. A separate pipe message must explicitly say `start` before the sidecar initializes WASAPI. The caller must gate start and resume on deliberate user actions and provide a fresh, private directory per meeting. The sidecar will not overwrite previous capture artifacts.

## Files and timeline

- `microphone.wav`: default console microphone, shared-mode WASAPI capture.
- `system-playback.wav`: every active render endpoint captured by WASAPI loopback and summed onto one timeline (since 0.3.0; a pinned device limits it to that endpoint). It is system playback, not application-isolated.
- `recorder-checkpoint.json`: relative file names, checkpoint status and reason, shared duration and segments, per-track target/source format, device switch count, whether the console and communications render endpoints differed, first-packet QPC skew, degraded flag, packet counters and padding/trimming counts. The marker `.recorder-lock` also reserves the directory against reuse.

Each track locks its file format at the first successful open. That format is capped at **48 kHz / 2 channels** (encoding preserved) so a 7.1 32-bit endpoint cannot reach the 4 GiB RIFF ceiling inside a 90-minute meeting; capped 48 kHz/2ch/32-bit float is about 2.0 GB per track for 90 minutes. WASAPI QPC timestamps place packets on one monotonic active timeline (fallback placement and discontinuities are counted). Uncovered positions are written as format-correct silence, and overlapping positions are trimmed. Both tracks have the same active duration to within their sample rounding. Segment metadata maps active timeline offsets to relative wall-time offsets: paused time is removed from the WAVs. Both clients are stopped and reset during pause.

### Device hot-swap

The recorder subscribes to `IMMNotificationClient` and also treats `AUDCLNT_E_DEVICE_INVALIDATED` / `AUDCLNT_E_RESOURCES_INVALIDATED` as a lost endpoint. The lost track is closed, its timeline keeps filling with silence, and the default `eConsole` endpoint is re-opened every 500 ms for up to **15 s**. If the new endpoint's mix format differs from the locked file format (for example 16 kHz mono Bluetooth HFP after a 48 kHz stereo headset), a dependency-free linear resampler down-mixes or duplicates channels and converts sample encoding, so the meeting still produces exactly `microphone.wav` and `system-playback.wav`. A track that stays unavailable is marked `degraded` and keeps padding the timeline while the other track continues; only a double outage beyond the window checkpoints and exits. No device name is ever printed.

### Structured stdout contract

The original `heartbeat|recording|paused|stopped <ms>` lines are extended with immediate two-stage interim acks `pausing|resuming|stopping <ms>` (legacy mocks emitting `paused|recording|stopped` directly remain supported). The sidecar may additionally emit, and the host parses:

```text
telemetry {"ms":125000,"micRms":0.021,"sysRms":0.004,"diskFreeMb":42100,"riffPct":3.2,"micState":"ok","sysState":"ok"}
warn RECORDER_DEVICE_DEGRADED microphone device unavailable; timeline padded with silence
event {"type":"device-switched","track":"mic","resampled":true,"switches":1}
error RECORDER_DEVICE_LOST both endpoints lost for more than 15 seconds
```

Telemetry carries numeric levels and disk headroom only (`Track.Measure` decodes 8/16/24/32-bit PCM and 32/64-bit float in capture source format; UI gates levels below `-55 dBFS` as silence). Warnings and errors use the `RECORDER_[A-Z_]+` vocabulary that `recorder-errors.js` maps to user-facing Chinese guidance. Disk space is checked before start (below 256 MiB refuses) and every ~10 s while recording (warns under ~5 min headroom, auto-pauses below 150 MiB to preserve captured audio); a track above 90% of the RIFF ceiling stops the segment and publishes it.

## Shutdown and recovery

Recording writes exclusively held `.wav.partial` files. During recording, about once per second the sidecar flushes both payloads and atomically replaces the manifest; the committed cursor trails wall time by about 250 ms for packet delivery. Pause and stop checkpoint immediately. Stop waits for the child to exit, repairs WAV headers at the exact recorded frame counts and publishes the final WAVs. The returned result exposes track paths, timeline and actual diagnostics. A valid but entirely padded peer track is identified explicitly; padding alone never counts as a usable recording.

Aborting the host-provided signal closes stdin. EOF also stops capture if the host process exits; the sidecar attempts a final checkpoint, and watchdogs bound shutdown to about five seconds even if the host has already exited. If a crash, forced kill or I/O error prevents a final checkpoint, the last durable checkpoint is authoritative: uncommitted audio tails are not returned. Once the sidecar is gone, call `recoverRecording(dir)` (or `recorder.recover(dir)`) to validate and salvage checkpointed WAVs without opening endpoints. Recovery is repeatable and fails if no usable audio track can be verified. The WAV container is conventional RIFF (4 GiB limit per track); capture stops on limit/error rather than silently wrapping or corrupting sizes.

## Microsoft Teams reminder (read-only probe)

`TeamsDetector.cs` + `teams-detector.ps1` answer one question every 4 s: does a Teams-owned process own an **active capture session** on the default console or communications capture endpoint? It never calls `IAudioClient::Initialize`, never reads a buffer, a window title, a meeting title, a chat body or a participant list. Session ownership is resolved through `IAudioSessionControl2::GetProcessId` and a tool-help parent chain, so WebView2 child processes are matched to their Teams parent. The host state machine (`teams-monitor.js`) and not the sidecar owns debounce, hysteresis, cooldown, snooze and dismissal.

## Safe verification

From the repository root:

```powershell
# compile only: no device enumeration, no capture, no production launch
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File plugins/meeting-workspace/native/recorder.ps1 -CompileOnly
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File plugins/meeting-workspace/native/teams-detector.ps1 -CompileOnly

# file-only / in-memory suites (safe without any audio hardware)
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File plugins/meeting-workspace/native/recorder-checkpoint.test.ps1
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File plugins/meeting-workspace/native/recorder-resampler.test.ps1
node --test plugins/meeting-workspace/native/recorder-recovery.test.js plugins/meeting-workspace/native/recorder-health.test.js plugins/meeting-workspace/native/recorder-protocol.test.js plugins/meeting-workspace/native/teams-monitor.test.js
```

Real capture and a real Teams call are operator-authorized steps; see [the Windows closure report](../../../docs/WINDOWS-CLOSURE-REPORT.md).


## Device selection, inventory and probe (0.2.10)

The recorder accepts device selection through environment variables (never argv):

- `MEETING_RECORDER_MIC_DEVICE` — capture endpoint ID for the microphone track (empty = console default).
- `MEETING_RECORDER_SYSTEM_DEVICE` — render endpoint ID for the system loopback track (empty = policy resolution).
- `MEETING_RECORDER_SYSTEM_POLICY` — `default` follows every playback output. The historical `auto-comm` value is accepted and behaves like `default`; `process` tries process loopback first and falls back to following every output when the build does not support it (`warn RECORDER_PROCESS_UNSUPPORTED`).

Resolution order: microphone = explicit pin > console default. System = explicit pin > every playback output. A pinned endpoint that cannot be opened no longer silently degrades to one default device: the microphone falls back to the console default, the system track falls back to following every output, and both emit `warn RECORDER_DEVICE_FALLBACK`; checkpoint metadata records `usedFallback`.

Additional modes (exit before any directory/lock handling):

- `recorder.ps1 -ListDevices` — prints one `devices {json}` line with active render/capture endpoints (`id`, `name`) plus `renderDefaultConsole`, `renderDefaultCommunications`, `captureDefaultConsole`, `captureDefaultCommunications`. Read-only; opens no capture streams.
- `recorder.ps1 -Probe [-ProbeMs N]` — opens the same endpoints a real recording would use, meters RMS every 300 ms (`telemetry` lines), emits `event probe-open` / `probe-done`, writes no files and takes no lock. Duration clamped to 500–15000 ms (default 4000). Device selection uses the same environment variables.

During recording, a system track that receives zero packets (including silence packets) for 20 continuous seconds emits `warn RECORDER_SYSTEM_SILENT`; any received packet resets the watchdog. Silence packets alone never trigger it — only a dead/wrong endpoint does.

Device names appear only in the explicit `devices` inventory line; capture stdout remains protocol-only.

## Following every playback output (0.3.0)

Without a pinned system device the recorder no longer bets on one render endpoint. `OutputFollow` opens a loopback capture on **every active render endpoint** (up to 8, ordered console default → communications default → the rest), resamples each to the first endpoint's format and aligns them on the WASAPI QPC timeline into the single `system-playback.wav`. Whichever output a meeting app picks — or a headset plugged in mid-call — is therefore recorded.

- **Trail**: the mix commits up to 120 ms behind wall time so a slower endpoint lands before its range is written. `stop` and `pause` flush the remainder; nothing said in the last moment is lost.
- **Hot-swap**: endpoint notifications re-scan the set; a lost endpoint is retried with backoff while the others keep going.
- **Pinned device**: opens strictly. If it cannot be opened, the recorder switches to following every output and emits `warn RECORDER_DEVICE_FALLBACK` instead of silently recording only the console default.
- **Process loopback**: kept as a compatibility mode for the stored `process` policy. Where `ActivateAudioInterfaceAsync(PROCESS_LOOPBACK)` is unavailable (verified on Windows 26300: `0x80070057`) the recorder follows every output and emits `warn RECORDER_PROCESS_UNSUPPORTED`; the recording never fails over it.
- **Silence watchdog**: a quiet meeting is normal while following outputs, so none of the three system silence warnings may fire — there is no wrong device left to detect. They now apply only to a single pinned device; telemetry carries `sysFollow` so clients can tell the modes apart.
- **Checkpoint metadata**: the system track carries `"captureMode":"all-outputs"` and `outputs:[{…,"resampled":…}]`. The extra is a bare field list — `Wave.Metadata` adds the surrounding braces.
- **Probe**: `recorder.ps1 -Probe` follows the same endpoints, and the `probe-open` event reports `sysFollow:true` with `sysFollowedNames`, so a passing test means the recording will hear the same devices.

`PlayTone` converts the tone in input chunks and carries the remainder, so it is correct for any endpoint mix format: the output frame count only equals the input count when both share a rate.

```powershell
# real sidecar round trip on Windows (start → stop → finalize); MEETING_TEST_HARDWARE=0 skips it
node --test package/native/recorder-roundtrip.test.js
```
