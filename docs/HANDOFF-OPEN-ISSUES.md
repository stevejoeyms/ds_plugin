# Meeting Workspace — Open Issues & Closure Status (`0.2.2`)

**Branch**: `feat/windows-closure`  
**Version**: `0.2.2`

## Resolved in This Batch

| # | Issue | Resolution |
|---|---|---|
| 1 | Busy window silently drops `stop` / action clicks | `client.js` `createRecordingStore` never gates `stop` on `busy`; `stop` preempts queued actions, `pause`/`resume` queue cleanly, and `act()` always returns a structured sentinel object. |
| 2 | Sidecar `pause`/`stop` 5s timeout vs ~4s WASAPI `Stop()` | `WindowsRecorder.cs` emits `pausing`/`resuming`/`stopping <ms>` immediately before `Stop()`; `recorder.js` uses 5s ack + 15s completion timeout. |
| 3 | Zero UI feedback during 3–5s pause/stop | `STATUS` & `RecordControls` display `正在暂停…` / `正在恢复…` / `正在停止并保存…`, keeping `结束录音` enabled during `pausing`/`resuming`. |
| 4 | HTTP `ECONNRESET` treated as business failure | `client.js` classifies transport errors, displays `已提交，正在确认…`, and polls `list` + issues 1 idempotent retry; `service.js` `record` is idempotent. |
| 5 | E2E `ui-workspace-live-record.mjs` pause failure | Scoped `.mw-rail-head` locators, 3x `read()` retry, `try/catch` around `postDataJSON()`, and `waitForServerState()` state polling. |
| 6 | Uncommitted `client.js` / `package.json` / E2E changes | Integrated and fixed missing `signal` in `client.js` `refresh(id, signal)`. |
| 7 | Sync blocking control chain | Two-stage async protocol across `WindowsRecorder.cs` -> `recorder.js` -> `service.js` (`onAccepted`) -> `client.js`. |
| 8 | `commEndpointDiffers` diagnostic-only | Emits `RECORDER_ENDPOINT_MISMATCH` warning in `WindowsRecorder.cs` / `recorder.js` / `recorder-errors.js` and surfaces badge in `client.js` meeting row. |
| 9 | Loose audio level floor & 24-bit PCM skipped | `Track.Measure` uses shared `Format.ReadSample` on `source` format (8/16/24/32 PCM + 32/64 float); `VolMeter` gates `< -55 dBFS` as silence. |
| 10 | Disk < 150 MiB hard stop | `WindowsRecorder.cs` `disk()` warns under 5-min headroom and auto-pauses (`paused` + `RECORDER_DISK_LOW`) below 150 MiB. |
| 11 | Teams detector 12s ringtone false positive & MSIX/USB | `teams-monitor.js` `renderSamples` raised to `6` (24s); `TeamsDetector.cs` adds active capture endpoint fallback, depth 10 parent walk, and `GetSessionIdentifier` check. |
| 12/13 | Missing post-install bundle verification & pnpm cache trap | Added `scripts/verify-installed-bundle.mjs` (validates `package.json` version + `manifest-sha256.json` including concatenated `client.js` + relative imports). Always bump version and pack from staged dir with `--force`. |

## Remaining External / Hardware-Gated Clauses

- **4.1 G1 (Electron Desktop)** & **4.3 G4 (Electron Desktop lifecycle)**: requires DSH Electron Desktop build installed with an isolated Desktop profile.
- **4.1 G2 (50s / 45–90m long meeting & kill recovery)**: requires operator-authorized live audio run on target hardware.
- **4.2 G3 (Real ASR + LLM handoff)**: requires local SenseVoice model weights and isolated test LLM credentials (`--setup-opt-in`).
- **Real Teams call / Bluetooth HFP / <150 MiB NTFS volume**: requires physical Bluetooth HFP endpoint / live Teams call / constrained VHD to observe live.

## UI/UX, Observability, External ASR & Desktop Pin Closure (`uiux-monitoring-closure`)

| # | Area | Resolution |
|---|---|---|
| 14 | Popover clipping, viewport overflow, `Esc`/outside-click & `.mw-more` | Removed `.mw-minutes ul { overflow: hidden }`, added `usePopoverDismiss` (viewport clamping, `Esc`, outside-click, `[data-popover-trigger]` guard), `closeMore()` on all menu items, and `overflow-x: auto` around rich-text action table. |
| 15 | Floating orb drag, 3-state mutex, `最小化`->capsule, `noteError` & telemetry | Added draggable `.mw-orb` (`dx/dy > 4` click suppression), `mw-sonar` & `.mw-orb-note-dot`, strict `orb`/`capsule`/`notepad` mutex, `最小化`->capsule, independent `noteError`, `micRms`/`sysRms` + `diskFreeMb`, and `< 3` transient `get` jitter tolerance. |
| 16 | Narrow-screen layout, Settings dirty guard, ASR/Teams faults, `SPEAKER_LINE` & scrub | Added `<= 540px` horizontal `.mw-settings-nav`, `.mw-detail-wrap` relative split backdrop/`Esc`, Settings dirty leave modal + partial template save, `speechError`/progress/`preparing` disable, `teams-monitor` `fault` + `lastError` surfacing, `summaryModel` upload warning, strict `SPEAKER_LINE`, scrub drag/keys, and `XHR` import/stage progress. |
| 17 | External ASR Bailian `chat/completions` (`input_audio`) & Test Connection | Added `externalAsrProtocol` (`auto`/`openai-transcriptions`/`openai-chat-audio`) in `host-engine.js`/`service.js`/`client.js`, checkpoint/`asrRoute` binding, `test_external_asr` 10s zero-disk probe with key scrubbing, and `--external-asr-mock` flow in `scripts/ui-workspace-e2e.mjs`. |
| 18 | Plugin-native Desktop Pin (`Document Picture-in-Picture`) | Added `window.documentPictureInPicture.requestWindow` + lazy `createPortal` desktop pin in `RecordingOverlay` with `OVERLAY_CSS` injection, single-window & zero-duplicate-dispatch guards, `pagehide`/unmount cleanup, and graceful inline fallback if Electron blocks PiP. |

> Note: macOS (`darwin`) recording/Teams adaptation and Windows C# UI sidecars (`DesktopOverlay.cs`) were explicitly excluded per user alignment (UI stays in the DSH plugin frontend).
