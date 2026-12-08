# Proposal: 修复转写引擎单向切换锁死、增强本机模型准备诊断并完成 macOS 真实宿主 E2E 闭环

## Why
1. **单向切换锁死（高优可观测缺陷）**：在 [client.js](plugins/meeting-workspace/client.js) 设置页中，当宿主返回的 `config.asrProviders` 为空或未包含 `sensevoice-local` 时，`<select name="asrProvider">` 仅在 `settings.asrProvider !== 'external-api'` 时渲染回退选项。用户一旦切换至 `external-api`，`sensevoice-local` 即从下拉列表中消失，无法再切回本机转写。
2. **本机模型准备失败诊断不透明**：当前 `prepare` 失败（宿主未启用 `speechToText` 或网络/存储失败）时仅显示英文错误码（如 `http` / `network`），缺少清晰的中文诊断与重试引导，容易被误判为“无法下载”。
3. **真实宿主 E2E 缺口**：此前 UI 测试仅在 Node `vm` + mock `asrProviders` 下执行，未在 macOS 本机已安装的 `DeepSeek Harness.app (0.2.2-rc.5)` + 真实浏览器中验证真实插件加载与设置闭环。

## What Changes
- **可逆转写引擎切换**：保证 `sensevoice-local` 始终作为可用选项出现在 `<select name="asrProvider">` 中，允许用户在 `sensevoice-local` 与 `external-api` 之间任意往返切换并保存生效。
- **本机模型准备诊断与重试提示**：为 `speech.phase` / `speech.reason`（`http` / `network` / `timeout` / `integrity` / `storage` / `unknown` / `unavailable`）提供明确的中文诊断说明，并在 `failed`/`cancelled` 状态提供「重试准备本机模型」引导。
- **macOS 真实宿主 E2E 闭环**：基于本机 `/Applications/DeepSeek Harness.app`（隔离 `DSH_HOME`）与真实浏览器执行插件打包、安装、设置双向切换、Golden 文本导入、纪要审核、富文本预览弹窗、`.mw-toast` 与「继续对话」真实端到端验证。

## Out of Scope
- 在插件内嵌离线 ASR 推理引擎（如 `sherpa-onnx` / `whisper.cpp`）及独立模型文件下载器（本次采用「修切回 + 诊断提示 + 真实 E2E」方案）。
- 修改 DSH Electron 宿主主进程（`setWindowOpenHandler` 放行 Document PiP 小窗属于宿主仓库范围，本变更仅记录宿主边界）。
- Windows 硬件独占路径（WASAPI 双轨采集热插拔与 Microsoft Teams 实况提醒）。
