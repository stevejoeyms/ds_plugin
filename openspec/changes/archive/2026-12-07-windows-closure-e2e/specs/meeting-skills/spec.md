## ADDED Requirements

### Requirement: Windows 原生双轨采集加固、两阶段异步控制与安装包校验 (REQ-MS-06)
系统 MUST 在 Windows 双轨采集中提供热插拔恢复（格式锁定 ≤48 kHz/2 ch 与线性重采样）、`<150 MiB` 磁盘低水线自动暂停、两阶段异步控制（`pausing`/`resuming`/`stopping` 即时确认、`stop` 抢占与 `ECONNRESET` 幂等恢复）、`-55 dBFS` 门限实时电平、经 `recorder-errors.js` 与 `safeError` 收敛的安全错误文案，以及基于 `manifest-sha256.json` 的安装产物校验。

#### Scenario: SC-MS-06 两阶段异步控制、安全错误与包完整性校验
- **AC-16**: 当 sidecar 先输出 `pausing <ms>` 再延迟输出 `paused <ms>` 时，`recorder.js` MUST 快速确认且不误判 `stale`；当 `pausing` 期间触发 `stop` 时 MUST 立即抢占且不发生状态回退；当磁盘低水线触发 `RECORDER_DISK_LOW` 或 `endpoint-mismatch` 事件时 MUST 上报 `health.warnings` 与前端状态。
- **AC-17（安全错误与包校验反例拒绝）**: 当 sidecar 拒绝启动或发生结构化错误时，用户可见错误文案 MUST 为结构化恢复指引且不得包含 `HRESULT` 或内部堆栈；当安装副本缺失文件或文件 SHA-256 与 `manifest-sha256.json` 不一致时，`verify-installed-bundle.mjs` MUST 明确失败退出。

### Requirement: Microsoft Teams 轻量开会提醒与零内容读取边界 (REQ-MS-07)
系统 MUST 通过只读 WASAPI 会话探测提供零音频采集、零读屏的 Teams 开会提醒：仅 `win32 && settings.teamsReminder && !recording` 时允许返回 `prompt`；执行 8 s 进入 / 12 s 离开防抖、`render` 24 s（6 采样）防误报及忽略/30 min 暂缓/180 s 冷却；提供 `teams_status`/`teams_dismiss` RPC 且 `teamsReminder` 不在 `policyKeys`；浮球气泡优先级 `readyBubble > teamsPrompt`，点击开录仍走显式确认链路。

#### Scenario: SC-MS-07 Teams 探测状态机、RPC 校验与气泡优先级
- **AC-18**: 在 `teams-monitor` 中连续收到 2 次采集信号后进入提示，连续 3 次静默后清除；仅收到渲染信号时需连续 6 次采样（24 s）才提示；触发 `ignore`/`snooze`/录音中/停录冷却或关闭 `teamsReminder` 时 MUST 立即抑制提示，非 Windows 平台 MUST 返回 `supported: false` 且不拉起子进程。
- **AC-19（非法输入与安全边界拒绝）**: 当调用 `teams_dismiss` 传入非法 `mode` 或空白 `callId` 时，`service.js` MUST 明确拒绝且不修改状态；`TeamsDetector.cs` 不得包含音频缓冲读取或屏幕内容采集调用。

### Requirement: 外部 OpenAI 兼容 ASR API、开始确认记忆与交互对齐 (REQ-MS-08)
系统 MUST 支持 `asrProvider === 'external-api'`（校验 `http(s)://` Base URL、非空 API Key 与模型名，向 `/audio/transcriptions` 发送分片并绑定检查点哈希，配置变更中止在途任务，非 `external-api` 云端提供方仍须显式允许音频外发），对齐悬浮胶囊/停靠速记/Enter-Blur 保存，并允许用户显式勾选（默认不勾选）将开始确认偏好记忆于 `localStorage`。

#### Scenario: SC-MS-08 外部 ASR API 校验、转写执行与确认记忆
- **AC-20**: 当保存 `asrProvider: 'external-api'` 且提供合法 `http(s)://` Base URL、API Key 与模型名时，设置保存成功且后续修改 `externalAsrBaseUrl`/`externalAsrApiKey`/`externalAsrModel` MUST 中止在途处理任务；`transcribeTracks` MUST 向 `<baseUrl>/audio/transcriptions` 发送 `Bearer` 鉴权与 `model` 参数，且当 `baseUrl` 或 `model` 变更时旧检查点失效拒绝复用。
- **AC-21（外部 ASR 非法配置与 HTTP 失败反例拒绝）**: 当 `asrProvider === 'external-api'` 缺失有效 `http(s)://` URL、缺失 API Key 或缺失模型名时，`settings` 与 `transcribeTracks` MUST 明确拒绝且不发起网络请求、不写入损坏设置；当外部接口返回非 2xx 状态时 MUST 抛出包含 HTTP 状态码的错误且不推进检查点。
