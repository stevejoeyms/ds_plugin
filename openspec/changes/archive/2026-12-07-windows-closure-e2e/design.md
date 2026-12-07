# Design: windows-closure-e2e

## 1. 模块边界与唯一权威归属（SSOT）

| 能力域 | 权威归属（SSOT） | 消费点 | 不变量 |
|---|---|---|---|
| 结构化错误码与安全文案 | `plugins/meeting-workspace/recorder-errors.js` + `service.js` `safeError` | `WindowsRecorder.cs`、`recorder.js`、`client.js` | 面向用户的错误/告警不得包含堆栈、本机路径或 `HRESULT` |
| 两阶段录制控制与 `stop` 抢占 | `WindowsRecorder.cs` -> `recorder.js` -> `service.js` -> `client.js` `createRecordingStore` | 悬浮球、会议详情控制栏、`ui-workspace-live-record.mjs` | `stop` 永不被 `busy` 门控；传输层 `ECONNRESET` 通过 `clientOpId` 轮询 + 最多 1 次幂等重试收敛 |
| Teams 提醒状态机 | `plugins/meeting-workspace/teams-monitor.js` | `TeamsDetector.cs`、`service.js`、`index.js`、`client.js` | 仅 `win32 && settings.teamsReminder && !recording` 才吐出 `prompt`；`teamsReminder` 不在 `policyKeys` 内 |
| 外部 ASR 配置与检查点 | `plugins/meeting-workspace/service.js` + `host-engine.js` `externalAsrConfig` | `Settings` UI、`transcribeTracks` | 缺省/非法 URL/Key/Model 在保存与执行前均 Fail-Closed；`asrRoute` 与 `checkpoint.key` 绑定 `baseUrl` + `model` |
| 安装包完整性 | `scripts/stage-meeting-bundle.mjs` + `scripts/verify-installed-bundle.mjs` | Desktop 打包与安装校验 | `package.json` 版本与 `manifest-sha256.json` 全量匹配 |

## 2. 并发、故障恢复与兼容边界

- **状态与控制冲突裁决**：`stop` 抢占队列中未执行的 `pause`/`resume`；`pausing`/`resuming` 期间允许直接点击 `结束录音`；服务端 `record` 按 `clientOpId` 去重，避免网络抖动重放产生双开/错停。
- **写后故障恢复**：录制中磁盘剩余 `< 150 MiB` 时先自动 `paused` 并持久化检查点与 `RECORDER_DISK_LOW`，不丢弃已录轨；`recorder-checkpoint.json` 保持 `version: 1`，新增字段（`targetFormat`、`firstQpcSkewMs`、`commEndpointDiffers`、`degraded`）只增不改，旧版可安全忽略。
- **外部 ASR 与隐私边界（T1）**：`externalAsrApiKey` 仅存储于用户本机 `settings.json`（`0o600`，T1 受信任本机模型），与 `externalAsrBaseUrl` 均支持最高 2048 字符；`normalizeExternalAsrUrl` 为 URL 归一化权威入口；UI 选择 `external-api` 时提交 `allowAudioUpload: true`（显式传 `false` 则拒绝），非 `external-api` 云端提供方仍保留显式 `allowAudioUpload` 同意开关与服务端校验。
- **开始录音确认记忆**：`mw.skipStartConfirm` 仅保存在浏览器 `localStorage` 且默认不勾选（`false`），首次仍必须经 `.mw-modal-mask` 合规确认并显式勾选「下次不再提示」后方可跳过后续普通开录弹窗；Teams 提醒点击仍强制走 `.mw-modal-mask` 显式确认，服务端 `record('start', { confirmed: true })` 契约不变。

## 3. 暂不扩展的边界

- 不在 macOS 环境模拟 WASAPI COM/Teams 进程，相关 C# 逻辑通过协议/状态机/反射单测验证，真机行为归档为 Windows Hardware-Gated 现场门禁。
