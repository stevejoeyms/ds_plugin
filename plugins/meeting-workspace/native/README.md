# Windows meeting recorder

The host owns the recorder; a browser neither opens capture devices nor controls the process directly. The controller starts Windows PowerShell in a hidden MTA process only on `start(dir)`. A separate pipe message must explicitly say `start` before the sidecar initializes WASAPI. The caller must gate start and resume on deliberate user actions and provide a fresh, private directory per meeting. The sidecar will not overwrite previous capture artifacts.

## Files and timeline

- `microphone.wav`: default console microphone, shared-mode WASAPI capture.
- `system-playback.wav`: default console render endpoint, WASAPI loopback (system playback, not application-isolated).
- `recorder-checkpoint.json`: relative file names, checkpoint status and reason, shared duration and segments, original track formats, packet counters and padding/trimming counts. The marker `.recorder-lock` also reserves the directory against reuse.

The two files preserve each endpoint's native mix format and separate sample bytes. They are not mixed or resampled. WASAPI QPC timestamps place packets on one monotonic active timeline (fallback placement and discontinuities are counted). Uncovered positions are written as format-correct silence, and overlapping positions are trimmed. Both tracks have the same active duration to within their sample rounding. Segment metadata maps active timeline offsets to relative wall-time offsets: paused time is removed from the WAVs. Both clients are stopped and reset during pause. Device switches mid-recording are not followed; a failing endpoint can end the recording, with recovery from the last successful checkpoint.

## Shutdown and recovery

Recording writes exclusively held `.wav.partial` files. During recording, about once per second the sidecar flushes both payloads and atomically replaces the manifest; the committed cursor trails wall time by about 250 ms for packet delivery. Pause and stop checkpoint immediately. Stop waits for the child to exit, repairs WAV headers at the exact recorded frame counts and publishes the final WAVs. The returned result exposes track paths, timeline and actual diagnostics. A valid but entirely padded peer track is identified explicitly; padding alone never counts as a usable recording.

Aborting the host-provided signal closes stdin. EOF also stops capture if the host process exits; the sidecar attempts a final checkpoint, and watchdogs bound shutdown to about five seconds even if the host has already exited. If a crash, forced kill or I/O error prevents a final checkpoint, the last durable checkpoint is authoritative: uncommitted audio tails are not returned. Once the sidecar is gone, call `recoverRecording(dir)` (or `recorder.recover(dir)`) to validate and salvage checkpointed WAVs without opening endpoints. Recovery is repeatable and fails if no usable audio track can be verified. The WAV container is conventional RIFF (4 GiB limit per track); capture stops on limit/error rather than silently wrapping or corrupting sizes.

## Safe verification

From the repository root, `powershell.exe -NoProfile -NonInteractive -MTA -ExecutionPolicy Bypass -File plugins/meeting-workspace/native/recorder.ps1 -CompileOnly` compiles the C# with no device enumeration, capture, or production launch. `node --test plugins/meeting-workspace/native/recorder-recovery.test.js` runs synthetic, file-only WAV recovery tests.
