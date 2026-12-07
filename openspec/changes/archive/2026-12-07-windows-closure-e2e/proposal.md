# Proposal: windows-closure-e2e

**威胁模型档位**：`T1 单人本机受信任桌面环境`（本地 Electron/Web 宿主 + 本地 sidecar 进程；用户自持外部 ASR API Key；无公网多租户暴露）。

## 为什么做（Why）

`feat/windows-closure` 在 `c91e7b1` 之后完成了 Windows 原生双轨采集加固、Microsoft Teams 轻量开会提醒、两阶段异步控制与 `ECONNRESET` 幂等恢复、Figma 悬浮胶囊/速记对齐、安装产物 SHA-256 校验以及外部 OpenAI 兼容 ASR API 接入，但尚缺少对应的 OpenSpec 规格闭环、左移边界审计、新增外部 ASR 契约的自动化单测与右移盲审。

## 可观测结果（What Changes）

1. **Windows 双轨采集加固与两阶段异步控制**：`IMMNotificationClient` 设备热插拔与格式锁定重采样（≤48 kHz/2 ch）、QPC 单调基准与 skew/drift 诊断、`<150 MiB` 磁盘低水线自动暂停、两阶段异步控制（`pausing`/`resuming`/`stopping` 即时确认 + `stop` 抢占 `busy` + `ECONNRESET` 轮询幂等恢复）、24 个结构化安全错误码与 `-55 dBFS` 门限实时电平表，以及 `verify-installed-bundle.mjs` SHA-256 校验。
2. **Teams 轻量开会提醒**：只读 WASAPI `IAudioSessionManager2` 探测（零采集、零读屏）、8 s 进入 / 12 s 离开防抖、`eCommunications` 渲染端 24 s（6 采样）防误报、`teams_status` / `teams_dismiss` RPC、`teamsReminder` 不触发 `policyKeys` 中止，以及 `readyBubble > teamsPrompt` 优先级与显式确认开录。
3. **外部 OpenAI 兼容 ASR API 与端侧微交互**：支持 `asrProvider === 'external-api'`（`externalAsrBaseUrl` / `externalAsrApiKey` / `externalAsrModel` 校验与 `/audio/transcriptions` 分片上传、检查点哈希绑定、配置变更中止在途任务）、开始录音「下次不再提示」本地记忆与悬浮胶囊/停靠速记/Enter-Blur 保存对齐。

## Out of Scope

- P2-1 跨应用置顶浮窗/托盘、P2-2 >2 h 自动无损分片、P2-3 `@会议` 只读 Tools。
- 仅能在实体 Windows 硬件/Teams 通话/Electron Desktop 上执行的 G1/G2/G3/G4 真机验收（在当前 macOS 环境标记为 `Windows Hardware-Gated`，不伪造真机通过）。
