# Design: 转写引擎可逆切换、本机模型诊断与 macOS 真实 E2E

## 1. SSOT 与模块边界（T1 单人本机受信任环境）
- **唯一权威归属（SSOT）**：`plugins/meeting-workspace/service.js` 已将 `defaults.asrProvider = 'sensevoice-local'` 定义为始终合法的默认本机引擎（`!provider && config.asrProvider !== defaults.asrProvider` 才拒绝）。当从 `'external-api'` 切回非 `'external-api'` 提供方且未显式传入 `allowAudioUpload` 时，同步重置 `allowAudioUpload: false`，防止外发授权静默残留。
- **前端对齐（`plugins/meeting-workspace/client.js`）**：
  - `Settings` 中的 `asrProvider` 下拉框选项构成固定四段（去重保护）：
    1. `config.asrProviders` 中宿主下发的已配置项（过滤 `sensevoice-local` 与 `external-api` 避免重复渲染）；
    2. 始终追加固定选项 `value="sensevoice-local"`（优先复用宿主下发 label，否则回退「本机 SenseVoice（DSH 内置）」），不再依赖 `settings.asrProvider !== 'external-api'` 条件；
    3. 仅当 `settings.asrProvider` 既不是 `'sensevoice-local'`、也不是 `'external-api'`、且不在 `config.asrProviders` 中时，追加当前未知值占位选项；
    4. 固定末尾选项 `value="external-api"`（文案「外部 ASR API（OpenAI 兼容接口）」）。
  - 切换 `asrProvider` 离开 `'external-api'` 时同步重置 `allowAudioUpload: false`。

## 2. 本机模型准备状态与故障恢复路径
- 保持 `host-engine.js` 的 `prepareLocalSpeech` 契约不变（返回 `phase`、`step`、`reason`、`percent`）。
- 在 `client.js` 增加 `SPEECH_REASON_LABELS` 映射表（`http` / `network` / `timeout` / `integrity` / `storage` / `unknown`），并在 `speech.phase === 'unavailable'` 或 `speechError` 时向用户展示清晰的中文诊断提示（说明本机 SenseVoice 依赖 DSH 宿主语音能力，失败时可重试或切换外部 ASR API）。
- 当 `speech.phase` 为 `'failed'` 或 `'cancelled'` 时，操作按钮文案显式显示为「重试准备本机模型」。

## 3. macOS 真实宿主 E2E 闭环方案
- 使用 `scripts/stage-meeting-bundle.mjs` 从当前工作树打最新插件包；
- 使用本机 `/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh` 启动完全隔离的 `DSH_HOME` / `DSH_PROFILE` 本地宿主实例（不影响日常 `~/.dsh` 数据）；
- 通过真实无头 Chromium/Chrome（Playwright 或 CDP）访问隔离宿主 URL，验证真实 DOM 中的插件安装加载、设置往返切换（`sensevoice-local` <-> `external-api`）、`prepare` 错误诊断、Golden 文本导入与纪要审核流转。
- 将本次实测命令与限制条件（Electron 主进程 PiP 拦截与 Windows 硬件录音/Teams 边界）记录至 `verification.md`。
