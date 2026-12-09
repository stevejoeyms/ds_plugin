# Windows verification (in progress; not archive-ready)

- Review handoff: `docs/WINDOWS-CAPSULE-E2E-STATUS-2026-12-09.md` (什么做了、什么没做、测试结果、复现命令); evidence copies under `docs/evidence/windows-capsule-2026-12-09/`.
- Integration base: `da3159244338f6e90398f4658bc0f3bbfbb91001`; branch `windows-wpf-asr-e2e`; Windows 11 Pro build 26300; .NET Framework 4.8.10008; 120 DPI (125%); installed production DSH Desktop 0.2.2-rc.5. No settings, installed bundle or production meeting data changed.
- Baseline `.gate/windows-upstream-baseline/report.json`: digest `94c6929ec334fdd04a0a4f57319f971f07dd37a71845fb8971a1050fc024ec5a`, captured before implementation.
- Gate `.gate/windows-e2e/report.json` (re-run after adding the evidence scripts): PASS, `complete: true`, tree digest `0f7f3a1f021b72c66b3af203cbf828d6b757cd7aa983cc3d8612f0d27a4be804`; `archive-check` PASS on the same digest.

| Layer | Status | Evidence and boundary |
|---|---|---|
| 1 unit/contracts | PASS (available scope) | Whole-repo `node --test`: 85 tests, 84 pass, 1 skipped (ffmpeg absent). Capsule protocol, Client takeover/return, ASR A/B lock and bundle/manifest checks are covered by fixtures, not the official GUI. |
| 1 WPF compile + window | PASS (standalone) | `mvp-evidence/windows-capsule-smoke-2026-12-09.json`: real HWND, topmost, no-activate, PerMonitorV2 at 125%, no foreground change, placement restore, split UTF-8 framing, stale-seq rejection, EOF/quit/overlimit close with HWND gone. |
| 1 capsule layout + return | PASS (0.2.8) | `docs/evidence/windows-capsule-2026-12-09/windows-capsule-visual.json`: the window sizes to its content (671×88 px capsule, 480×269 px notepad at 120 DPI) and 0.2.8 replaced the pill with a rounded-rectangle card (panel radius 16, button radius 8); `return-check.json`: 收回 is reachable, emits one `closed`, exits 0 and leaves the foreground window unchanged. |
| 1 strict | PARTIAL | `validate --changes --strict`: 2/2 including this change. `validate --all --strict` still fails the unchanged upstream `meeting-skills` legacy scenario format; not caused by this change and not edited. |
| 2 ASR real inference | PASS (35 s fixture) | `mvp-evidence/windows-asr-real-run.json`: verified official assets (four digests re-checked locally), published id `512bc1ad…1b8a`, real `sherpa-onnx-offline.exe` run 6.36 s, all four synthetic phrases recognised. |
| 2 ASR A→B lock | PASS (real versions) | `mvp-evidence/windows-asr-ab-lock.json`: A `512bc1ad…1b8a` (v1.12.23) pinned into a v2 checkpoint, B `f826cb25…8cd9` (v1.12.21) published afterwards, interrupted job resumed with 4 lines on A, a fresh job used B, A stayed pinnable, and a v1 checkpoint was rejected with “本机转写检查点缺少可信模型版本”. |
| 2 ASR remaining | PENDING | True public-network prepare through the plugin UI, 10-minute slicing timing, Defender scan timing, Chinese user profile path in an installed host, host-vs-plugin source priority on a real host, cancel during extraction. |
| 3 capsule in installed host | PARTIAL | 0.2.6 is installed and verified (36 files, `verify-installed-bundle` ok) and the installed copy compiles its own native sources and opens/closes a real capsule window (`mvp-evidence/windows-installed-bundle-0.2.6.json`). The in-app click path (client → RPC → host) is not verifiable from outside: the Host route returns 401 without page credentials and Electron exposes no accessibility tree to external UIA clients (13 top-level nodes, no controls). Stock rc.5 also has no sender-bound window/activation bridge, so “open meeting” reports a readable failure instead of guessing a window. CAP-P3/N3/C2/C3/U1/U2 still need one manual click pass plus a disposable user/VM for the destructive cases. |
| 4 full workflow | PENDING | Needs isolation, consent, real audio, Teams and separately authorized text summary/handoff. Offline ASR was verified separately above. |

Cross-cutting fix recorded in `mvp-evidence/windows-capsule-asr-2026-12-09.md`: concurrent reads of `meeting.json` made the Windows atomic rename fail with `EPERM` (152/300 writes under an aggressive reader; 0 after serializing reads and extending the retry). This affected real recordings because the capsule polls every 500 ms.

Evidence-generator defect fixed during the handoff: the ASR scripts wrote their JSON before assigning `status`, so the two files recorded `"status": "fail"` despite successful runs. The scripts now compute the status first; both were re-run and pass, with the same transcript SHA-256 (`881b4a48…7f58`).

## Post-review hardening & UI/UX + REQ-MS-14 alignment (macOS gate, pending Windows re-run)
- **WPF UI/UX & Windows interaction fixes** (`native/MeetingFloatingCapsule*.cs`):
  - Fixed P0 self-cancelling Stop/Return confirmation prompt when `editor` has focus (`OpenPrompt` calls `LeaveEditor(false)` and `padStop`/`padReturn` pass `keepFocus: true` so `SetForegroundWindow` doesn't fire `Deactivated` / foreground mismatch).
  - Fixed P1 `pausing`/`resuming` transitions showing `"待命"` and hiding clock/meters/stop preemption; fixed `Prompt.Start` button color (`Ink` `#14171f` vs `Red` `#e11d48`); fixed 12s `pending` timeout + client-side control-char/surrogate sanitization so `pending` cannot permanently wedge the capsule.
  - Aligned P2 minimalist UI/UX: hid `diskBadge` when healthy (`>= 500 MB`) with `<150 MB`/`<500 MB` thresholds; kept non-fatal `warning` out of orb `"!"` alert; aligned `capPanel` `CornerRadius(16)` + idle `HorizontalAlignment`; added horizontal `ScrollViewer` on `capPanel` for narrow high-DPI screens; added notepad placeholder, `ContextMenu` focus guard, and stale-draft editability.
- **Protocol, Client & Service fixes** (`floating-overlay.js`, `client.js`, `service.js`):
  - Returned negative `ack` for identifiable invalid actions instead of silently dropping; armed `launchTimeoutMs` before `startChild()`.
  - Fixed `client.js` unclosable `native_overlay` error banner (transition-only `setPipNotice`), stopped 1s poll when `supported === false`, mapped `execution` in `SPEECH_REASON_LABELS`, preserved `Notes` draft across `nativeReady` mount/unmount, and rendered `renderConfirmModal()` in `nativeReady` mode.
  - Preserved `plugin-local` routing in `service.js` when resuming a meeting with a `v2` `assetId` checkpoint.
- **Local ASR & Download fixes** (`local-asr.js`):
  - Restored `DEFAULT_MODELSCOPE_BASE` + `ghfast.top` mirror fallback in `obtain()` while keeping model and GitHub CLI sources independent.
  - Fixed cancel -> immediate retry returning `phase: 'preparing'` instead of `'cancelled'`; quarantined damaged version directories during `publish()` so UI re-download repairs them; classified `tar` timeouts (`timeout`), corrupted archives (`integrity`), and missing adjacent `model.int8.onnx`/`tokens.txt` (`integrity`); added startup `.staging-*`/`chunk-*.wav` cleanup and stat-cached `verifyVersion()` during chunked `transcribe()`.
- **Checks run on macOS after final edit**:
  - `node --test`: 87 tests, 85 passed, 0 failed, 2 skipped (`ffmpeg not installed`, `Requires Windows desktop TTS`).
  - `python3 scripts/run_gate.py run --run-id macos-review-hardening`: PASS (`complete: true`, 14 Python tests OK, `treeDigest: 2e9fc7ababec624fa1cbd62e44de59e8dc4ad02ff9e580d855f25b43570e9c3f`).
  - `openspec validate --changes --strict`: 2 passed, 0 failed (`windows-native-floating-capsule`, `windows-text-mvp`).
  - **Pending on Windows**: `MeetingFloatingCapsule*.cs` compilation (`csc.exe`), `node scripts/windows-capsule-smoke.mjs`, `node scripts/windows-asr-real-run.mjs`, `node scripts/windows-asr-ab-lock.mjs`, and real DSH Desktop E2E per `docs/WINDOWS-E2E-TEST-CASES.md`.

## Windows E2E Run A/B/C (on `574714d`, ref `origin/e2e/574714d-glm-run-c-report` / `a943513`) & Defect Fixes
- **Verified on Windows 11 + Chrome 158 + isolated DSH host (`574714d`, plugin v0.2.8)**:
  - Layer 1 offline `node --test` (with FFmpeg 9.1): 87/87 passed, 0 failed, 0 skipped.
  - **Run A (real AMI audio -> local SenseVoice ASR -> privacy boundary -> 00:10 evidence seek & private WAV playback)**: PASS (via `.gate/e2e-wav-run.mjs` wrapper).
  - **Run B (real LLM calls)**: `codex` hit `QUOTA`; `deepseek-account` hit `max-tokens` (5/6) and 1x `ERR_MISSING_EVIDENCE` fail-closed rejection (verifying R-FACT-03).
  - **Run C (`glm-5.3-flash` via isolated `cordis.patch.yml` `llm-pi-ai` / `zai-glm`)**:
    - **C-1**: real AMI 60s kickoff audio -> local SenseVoice ASR -> `glm-5.3-flash` `ready` on attempt 1 (honest empty: 0 decisions/actions) -> `meeting_guard.py validate-artifact` PASS -> Mode A 00:10 evidence seek & private WAV playback PASS.
    - **C-2 (v1/v2)**: `tests/golden/requirements_review_transcript.txt` -> `glm-5.3-flash` `ready` -> `meeting_guard.py validate-artifact` PASS x2 -> review (0->1) -> handoff composer PASS (via `.gate/e2e-run-c2.mjs` wrapper).
- **Defects fixed after Run A/B/C**:
  - **D1** (`plugins/meeting-workspace/client.js`): Added `controls: true, inert: '', 'aria-hidden': true` to `<audio className="mw-audio-hidden">` so Chrome UA `audio:not([controls]){display:none!important}` no longer hides the 1x1 automation audio element from Playwright `visible` checks while keeping UA Shadow DOM controls out of keyboard Tab order and AT tree; updated `tests/meeting-ui-overlay.test.mjs`.
  - **D3 & D3b** (`scripts/ui-workspace-e2e.mjs`): Replaced invalid chained `minutes.locator('.mw-minutes > section')` with `workspace.locator('.mw-minutes > section')`; replaced unsupported `waitFor({state:'checked'/'unchecked'})` with `waitChecked()` re-locating by `reviewLabel` / `excludedStatement`; waited for Settings ASR status line before checking readiness and matched Windows plugin-managed ASR download/retry labels without re-triggering `重新下载本机模型`.
  - **D2** (deferred, route-specific): `deepseek-account` reasoning models can exhaust the `8192` output cap in `host-engine.js`; `glm-5.3-flash` passed 3/3 without truncation. Left `8192` unchanged to avoid shrinking usable input context on 32K models; if DeepSeek reasoning support is needed later, address via reasoning-budget / continuation design.
- **Still pending before release/archive**:
  - Re-run `scripts/ui-workspace-e2e.mjs` directly on Windows to confirm D1/D3/D3b fixes without wrapper workarounds.
  - Re-run Windows native capsule verification (`MeetingFloatingCapsule*.cs` compile, `windows-capsule-smoke.mjs`, `windows-asr-real-run.mjs`, `windows-asr-ab-lock.mjs`, and `CAP-P3/N3/C2/C3/U1/U2` on `574714d`+).

## Windows Closure Run on `3d405a1` & Blind-Review Triage (2026-12-09)
- **Source**: `origin/e2e/3d405a1-closure-results` (`8c58cf2`) + `mvp-evidence/windows-e2e-closure-report-2026-12-09.md`.
- **Verified on Windows 11 Pro (build 26300, 120 DPI, FFmpeg 9.1, Chrome 158, isolated `DeepSeek Harness.exe` `--profile e2e`)**:
  - `MeetingFloatingCapsule*.cs` compiled with `csc.exe /target:winexe /optimize+ /warnaserror+` (0 warnings/errors); `node scripts/windows-capsule-smoke.mjs --run` PASS.
  - `node scripts/windows-asr-real-run.mjs` PASS (`mvp-evidence/windows-asr-real-run.json`, asset `512bc1ad…`, 4211 ms, 4/4 keywords).
  - `node scripts/windows-asr-ab-lock.mjs` PASS (`mvp-evidence/windows-asr-ab-lock.json`, A→B version lock, interrupted resume on A, legacy checkpoint rejected).
  - Original `scripts/ui-workspace-e2e.mjs` (no wrapper scripts): mode1 (`--wav --text-only-no-provider`) PASS on first run (D1 verified, `mvp-evidence/workspace-local-audio.png`); mode2 (`--setup-opt-in`) PASS on run 2 (D3/D3b verified) after normalizing CRLF evidence lookup in `plugins/meeting-workspace/workflow.js` and adding bounded `--summary-timeout-ms` wait in `scripts/ui-workspace-e2e.mjs`.
  - Full Windows `node --test` (with FFmpeg 9.1): 88 passed, 0 failed, 0 skipped.
- **Independent Read-Only Blind Review & Hardening on `main`**:
  - **Rejected `56c152c` (P0)**: The closure branch's `case 0x001C:` handler in `MeetingFloatingCapsule.Window.cs` handled `WM_ACTIVATEAPP` (whose `lParam` is `dwThreadId`, not `HWND`) rather than `WM_ACTIVATE` (`0x0006`, whose `lParam` is also `NULL` across processes), and `--uia-disposable-vm` never tested cross-process activation recovery. `56c152c` was **not merged** into `main`.
  - **Hardened `workflow.js` & `tests/meeting-workflow.test.mjs`**: Normalized `quote` and `note.text` line endings alongside `comparable`/`segmentComparable` in `evidenceFor()` while keeping stored/returned `transcript` and `evidence_quote` byte-identical; added single-pass, progressive-chunk, and `user_note` CRLF/LF regression tests.
  - **Hardened `scripts/ui-workspace-e2e.mjs`**: Validated `--summary-timeout-ms` (> 0 finite number) and inspected `.mw-error-card` instead of matching header `处理失败` status text.
- **Remaining pending before OpenSpec archive / release**:
  - Implement and Windows-verify real cross-process foreground guard (`WM_ACTIVATE` `0x0006` / foreground tracking) + cross-process activation test in `windows-capsule-smoke.mjs` (Task `1.2`).
  - Run `CAP-P3/N3/C2/C3/U1/U2` inside an isolated real installed Desktop shell (`profileName === 'desktop'`, no competing GUI instance), plus Teams/PPT focus, Chinese IME, and mixed-DPI checks (Tasks `1.4`, `3.3`, `3.4`).
  - Residual D2 (`deepseek-account` reasoning `max-tokens` / multi-line quote) remains route-specific and deferred.
