# Verification: windows-local-asr-download

## 1. 审查与审计闭环（1+1）
- **左移审计（Left-Shift Spec Auditor, `pro`）**：发现 `transcribeTracks` 主链路路由、`dataDir`/`life.signal` 注入、`tar` / `localPath` / `mirrorUrl` 安全校验与 `REQ-MS-13` 兼容性边界，已全部补入 `design.md` 并于 T2–T3 逐条落实。
- **独立只读盲审 v1–v3**：先后拦截并修复了 `pipeline` 流句柄释放、`tar -tf` + `tar -tvf` 含空格路径与链接双检、`checkReadySync`/`waitReady` 磁盘实查降级、`promoteFromDir` `.staging-promote-*` 清理、`sherpa-onnx-v1.10.30` `stderr` JSON 识别输出兼容、以及 `accept-encoding: identity` 与预置超时。
- **独立只读盲审 v4（Blind Code Reviewer v4, `pro`）**：**`PASS`**。

## 2. 自动化测试与 Gate 报告（最终代码版本）
- **Node 全量单测**：`node --test tests/meeting-engine.test.mjs tests/meeting-host.test.mjs tests/meeting-workflow.test.mjs tests/meeting-ui-overlay.test.mjs tests/meeting-teams.test.mjs tests/meeting-bundle.test.mjs tests/meeting-local-asr.test.mjs plugins/meeting-workspace/native/recorder-health.test.js plugins/meeting-workspace/native/recorder-recovery.test.js plugins/meeting-workspace/native/teams-monitor.test.js`
  - 结果：**64 tests: 63 pass, 0 fail, 1 skipped**（`decodes local MP3 and MP4 with ffmpeg when installed` 因本机未安装 `ffmpeg` 跳过）。
- **Python Golden/对抗测试**：`python3 -B -X utf8 -m unittest discover -s tests -p test_meeting_guard.py` -> **14/14 OK**。
- **OpenSpec Gate**：
  - `python3 scripts/run_gate.py run --run-id gate-win-local-asr-v4` -> **PASS**（`SC-MS-01`..`SC-MS-04` 全 PASS，`treeDigest: 0a7905189fa2ab93f1018728fb909a2d3ecc01d8ac1d65c3dfaf78f81382eb37`）
  - `python3 scripts/run_gate.py archive-check --report .gate/gate-win-local-asr-v4/report.json` -> **PASS**

## 3. 明确未覆盖的 Windows 真机边界
- macOS 本机无 Windows `tar.exe` 与 `sherpa-onnx-offline.exe` 真机二进制，真实公网下载 ModelScope / GitHub Release 压缩包及真机 CPU 推理需在 Windows 真机按 [WINDOWS-NATIVE-FLOATING-CAPSULE-PLAN.md](docs/WINDOWS-NATIVE-FLOATING-CAPSULE-PLAN.md) 第三节完成实测。
