# Windows E2E evidence — native capsule + local ASR (2026-12-09)

Environment: Windows 11 Pro build 26300, 1920×1020 work area at 120 DPI (125%), .NET Framework 4.8.10008, Microsoft Zira Desktop (en-US) + Huihui Desktop (zh-CN). Branch `windows-wpf-asr-e2e` from `da3159244338f6e90398f4658bc0f3bbfbb91001`. No installed DSH bundle, production profile, settings or meeting ledger was modified.

## Standalone WPF helper (not installed-host E2E)

`mvp-evidence/windows-capsule-smoke-2026-12-09.json` — status `pass`, 0 bytes stderr:

- `compileAndCachePath`: Framework `csc.exe /target:winexe /warnaserror+` compiled the staged helper and the second call reused the cached EXE.
- `readyAndDefaultGeometry`: one visible helper HWND owned by the launched PID, `topmost=true`, `noActivate=true`, `perMonitorV2=true`, `isForeground=false`, DPI 120, bounds inside the monitor work area, anchored 14 DIP from the bottom-right.
- `splitUtf8AndStateSequence`: a state frame split mid-UTF-8 did not render until its newline; the pad opened only after the frame completed; a stale `seq` was ignored.
- `eof` / `protocolQuit` / `overlimitClosesWithoutEof`: each emitted one `closed`, exited 0, and its HWND was gone; an oversized unterminated frame closed the helper without EOF.
- `savedAndSeededPlacementRestore`: a seeded `{xDip:70,yDip:55,left,top}` placement was restored to 70/55 DIP.
- Not covered: installed Desktop integration and deduplication, IME composition, deliberate editor focus, real meetings, screenshots, mixed hardware DPI, unplug, parent-process death.

## Real local ASR (plugin manager, verified assets)

`mvp-evidence/windows-asr-real-run.json` — status `pass`:

- Assets used were downloaded from the official release and independently re-hashed here before execution: archive `e9d3d9b0…7408` (197,526,119 B), `sherpa-onnx-offline.exe` `9802051b…7eb96` (16,198,656 B), `model.int8.onnx` `c71f0ce0…cd51` (239,233,841 B), `tokens.txt` `f449eb28…a1dc` (315,894 B). All four equal the pinned trusted manifest.
- Import published immutable asset id `512bc1ad3eaf2043fa4668aa0ff3399847db82b8e5d283ac1e80a25e77d61b8a`; `pinVersion()` returned the same id.
- Actual inference on the synthetic 35 s fixture: 6,356 ms, 66 characters, and all four intended phrases were recognised (`The blue folder is ready`, `请把日程发给大家`, `review budget on Friday`, `下周一上午9点开会`).
- A directory containing a hardlink to an official archive was rejected as `integrity` (“导入目录包含链接或特殊条目”), confirming the link defence; a clean archive import succeeded. A missing local path now reports a readable “路径不存在” instead of a storage error.

## Real A→B model lock

`mvp-evidence/windows-asr-ab-lock.json` — status `pass`:

- Published A `512bc1ad…1b8a` (sherpa `v1.12.23`) and pinned it before the first inference; the checkpoint recorded `version 2`, `assetId A`, `next 1`, `total 4`.
- Published B `f826cb25…8cd9` (sherpa `v1.12.21`) afterwards; the store switched `current` to B.
- The interrupted job resumed to 4 lines on A (a checkpoint keyed to a different asset would have been rejected), a fresh job used B, and A remained pinnable and runnable.
- A legacy `version 1` checkpoint was rejected: “本机转写检查点缺少可信模型版本，请重新开始转写。”

## Fixes made while verifying

- **Windows rename contention (real product risk).** Concurrent `readFile` of `meeting.json` made the Windows atomic rename fail with `EPERM`; the aggressive reader repro produced 152 failures / 300 writes before the fix and 0 after. The store now runs reads through the same per-meeting queue as writes, and `atomicJson` retries a held target for about 1 s. The capsule polls every 500 ms, so this mattered for real recordings, not only tests: the host suite had flaked about 1 in 10 runs and is now 0/5 repeats.
- Golden fixture: Windows PowerShell 5.1 wrapped the parsed phrase array as `{value,Count}`; the script now emits a plain array.

## Command results

- `node --test` (whole repo): 85 tests, 84 pass, 0 fail, 1 skipped (`ffmpeg` not installed).
- `python scripts/run_gate.py run --run-id windows-e2e`: PASS; `archive-check`: PASS, `treeDigest=deb50ff0dcaa9ce192d05cd820a4f9c636cb51a624a01b75e47b7903e6aacc29`.
- `openspec validate --changes --strict`: 2/2. `openspec validate --all --strict`: unchanged upstream `meeting-skills` still fails on legacy scenario step format.

## Environment caveat

`powershell.exe -File <script>` inside this workspace tree fails with “AuthorizationManager check failed” even for a trivial local script; the same file runs from Desktop/TEMP. The golden-fixture test therefore passes `-ExecutionPolicy Bypass` for its own child process only. Machine policy and the script are unchanged.

## Still open

- Installed-host E2E (CAP-P3/N3/C2/C3/U1/U2), IME/foreground interaction, screenshots, mixed-DPI/unplug, Teams/PPT, real recording, and the “open meeting” foreground+navigation path: the stock 0.2.2-rc.5 Desktop exposes no sender-bound window/activation bridge, so that path remains unproven by design rather than passed.
