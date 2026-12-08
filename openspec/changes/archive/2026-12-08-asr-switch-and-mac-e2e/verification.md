# Verification: asr-switch-and-mac-e2e

## 1. 审查与审计闭环（1+1）
- **左移审计（Left-Shift Spec Auditor, `pro`）**：`PASS WITH CONDITIONS`（C1 授权状态泄漏、C2 `prepare` 诊断与 `unprepared` 本地化、C3 下拉去重、C4 macOS E2E 方案均已于编码/测试阶段逐条闭环）。
- **独立只读盲审 v1（Blind Code Reviewer, `pro`）**：`BLOCK`（指出 `prepare()` `started` 假阳性、`value.phase` 英文泄漏、`prepare` RPC 抛错未写入 `speechError`、及 `meeting-host.test.mjs` / `meeting-ui-overlay.test.mjs` 断言缺口）。
- **独立只读盲审 v2（Blind Code Reviewer v2, `pro`）**：**`PASS`**（确认上述全部 3 项阻塞均已修复并通过测试验证）。

## 2. macOS 真实宿主 E2E 实测证据（DeepSeek Harness 0.2.2-rc.5 + Chrome CDP）
在 macOS 本机通过 `scripts/stage-meeting-bundle.mjs` 打包当前源码，安装至隔离 `DSH_HOME=/tmp/dsh-mac-e2e`，启动 `/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh web --no-open --port 0` 并使用真实 Chrome CDP 驱动完整闭环：
- 真实插件加载：`[data-meeting-workspace]` 可见，`initialOptions` 同时包含 `sensevoice-local`（「本机 SenseVoice（DSH 内置）」）与 `external-api`（「外部 ASR API（OpenAI 兼容接口）」）。
- 本机模型诊断：点击「准备本机转写模型」后界面渲染 `本机转写状态：宿主未启用 本机 SenseVoice 模型由 DSH 宿主统一托管下载与运行；当前宿主未启用本机语音服务，可先切换至「外部 ASR API」使用。`
- 外部 ASR 与往返切回：切换 `external-api`，API Key 显隐切换 `password -> text`，填写本地 Mock 服务并点击「测试连接」返回 `连接成功（协议：openai-chat-audio · 耗时 20 ms）`（`mockHits: 1`），点击「保存设置」后验证 `select[name="asrProvider"]` 仍保留 `sensevoice-local`；切回 `sensevoice-local` 并保存，核对磁盘 `settings.json` 已持久化 `{ asrProvider: "sensevoice-local", allowAudioUpload: false }`。
- Golden 文本导入：通过真实 `<input type="file" name="meetingImport">` 导入 `tests/golden/requirements_review_transcript.txt`，成功创建会议记录（`ab44ec2a-b52b-4a73-a702-67d32620c525`）。

## 3. 自动化测试与 Gate 报告
- **Node 全量测试**：`node --test tests/meeting-engine.test.mjs tests/meeting-host.test.mjs tests/meeting-workflow.test.mjs tests/meeting-ui-overlay.test.mjs tests/meeting-teams.test.mjs tests/meeting-bundle.test.mjs plugins/meeting-workspace/native/recorder-health.test.js plugins/meeting-workspace/native/recorder-recovery.test.js plugins/meeting-workspace/native/teams-monitor.test.js`
  - 结果：**59 tests: 58 pass, 0 fail, 1 skipped**（`decodes local MP3 and MP4 with ffmpeg when installed` 因本机未安装 `ffmpeg` 跳过）。
- **Python Golden/对抗单测**：`python3 -B -X utf8 -m unittest discover -s tests -p test_meeting_guard.py` -> **14/14 OK**。
- **OpenSpec Gate**：
  - `python3 scripts/run_gate.py run --run-id gate-asr-switch-e2e-v2` -> **PASS**（`SC-MS-01`..`SC-MS-04` 全 PASS，`treeDigest: c11f74fe16e2403b6f4af007edc8bb8af0e45e9eb6615333a98fa2f57a683a58`）
  - `python3 scripts/run_gate.py archive-check --report .gate/gate-asr-switch-e2e-v2/report.json` -> **PASS**

## 4. 明确未覆盖的外部/硬件边界
- **Electron 主进程 Document PiP 拦截**：当前宿主提示「当前宿主环境拦截了桌面置顶小窗，已保持应用内悬浮控制」，需在 DSH Electron 宿主仓库的 `setWindowOpenHandler` 中放行 Document PiP 窗口。
- **Windows 硬件独占项**：WASAPI 双轨采集热插拔、`-55 dBFS` 实时电平及 Microsoft Teams 实况提醒仍需 Windows 真机环境验收。
