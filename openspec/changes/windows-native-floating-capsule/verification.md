# Windows verification (in progress; not archive-ready)

- Integration base: `da3159244338f6e90398f4658bc0f3bbfbb91001`; branch `windows-wpf-asr-e2e`; Windows 11 Pro build 26300; .NET Framework 4.8.10008; 120 DPI (125%); installed production DSH Desktop 0.2.2-rc.5. No settings, installed bundle or production meeting data changed.
- Baseline `.gate/windows-upstream-baseline/report.json`: digest `94c6929ec334fdd04a0a4f57319f971f07dd37a71845fb8971a1050fc024ec5a`, captured before implementation.
- Gate `.gate/windows-e2e/report.json`: PASS, `complete: true`, tree digest `deb50ff0dcaa9ce192d05cd820a4f9c636cb51a624a01b75e47b7903e6aacc29`; `archive-check` PASS.

| Layer | Status | Evidence and boundary |
|---|---|---|
| 1 unit/contracts | PASS (available scope) | Whole-repo `node --test`: 85 tests, 84 pass, 1 skipped (ffmpeg absent). Capsule protocol, Client takeover/return, ASR A/B lock and bundle/manifest checks are covered by fixtures, not the official GUI. |
| 1 WPF compile + window | PASS (standalone) | `mvp-evidence/windows-capsule-smoke-2026-12-09.json`: real HWND, topmost, no-activate, PerMonitorV2 at 125%, no foreground change, placement restore, split UTF-8 framing, stale-seq rejection, EOF/quit/overlimit close with HWND gone. |
| 1 strict | PARTIAL | `validate --changes --strict`: 2/2 including this change. `validate --all --strict` still fails the unchanged upstream `meeting-skills` legacy scenario format; not caused by this change and not edited. |
| 2 ASR real inference | PASS (35 s fixture) | `mvp-evidence/windows-asr-real-run.json`: verified official assets (four digests re-checked locally), published id `512bc1ad…1b8a`, real `sherpa-onnx-offline.exe` run 6.36 s, all four synthetic phrases recognised. |
| 2 ASR A→B lock | PASS (real versions) | `mvp-evidence/windows-asr-ab-lock.json`: A `512bc1ad…1b8a` (v1.12.23) pinned into a v2 checkpoint, B `f826cb25…8cd9` (v1.12.21) published afterwards, interrupted job resumed with 4 lines on A, a fresh job used B, A stayed pinnable, and a v1 checkpoint was rejected with “本机转写检查点缺少可信模型版本”. |
| 2 ASR remaining | PENDING | True public-network prepare through the plugin UI, 10-minute slicing timing, Defender scan timing, Chinese user profile path in an installed host, host-vs-plugin source priority on a real host, cancel during extraction. |
| 3 capsule in installed host | PARTIAL | 0.2.6 is installed and verified (36 files, `verify-installed-bundle` ok) and the installed copy compiles its own native sources and opens/closes a real capsule window (`mvp-evidence/windows-installed-bundle-0.2.6.json`). The in-app click path (client → RPC → host) is not verifiable from outside: the Host route returns 401 without page credentials and Electron exposes no accessibility tree to external UIA clients (13 top-level nodes, no controls). Stock rc.5 also has no sender-bound window/activation bridge, so “open meeting” reports a readable failure instead of guessing a window. CAP-P3/N3/C2/C3/U1/U2 still need one manual click pass plus a disposable user/VM for the destructive cases. |
| 4 full workflow | PENDING | Needs isolation, consent, real audio, Teams and separately authorized text summary/handoff. Offline ASR was verified separately above. |

Cross-cutting fix recorded in `mvp-evidence/windows-capsule-asr-2026-12-09.md`: concurrent reads of `meeting.json` made the Windows atomic rename fail with `EPERM` (152/300 writes under an aggressive reader; 0 after serializing reads and extending the retry). This affected real recordings because the capsule polls every 500 ms.
