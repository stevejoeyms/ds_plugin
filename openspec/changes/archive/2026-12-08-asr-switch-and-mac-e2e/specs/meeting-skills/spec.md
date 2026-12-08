## ADDED Requirements

### Requirement: 转写引擎可逆切换与本机模型准备诊断 (REQ-MS-13)
桌面工作台设置页（`plugins/meeting-workspace/client.js`）MUST 保证默认本机转写引擎 `sensevoice-local` 在 `config.asrProviders` 为空或未下发该项时仍始终可选，支持从 `external-api` 无损切回，并为本机模型准备状态与失败原因提供明确的可读中文诊断。

#### Scenario: SC-MS-13 转写引擎往返切换、本机诊断与反例保护
- **AC-28（可逆切换）**: **WHEN** 宿主返回 `config.asrProviders = []`（或不含 `sensevoice-local`），用户在设置页将 `asrProvider` 从 `sensevoice-local` 切换为 `external-api` 后再次切回 `sensevoice-local` 并保存
  - **THEN** `<select name="asrProvider">` MUST 始终保留 `sensevoice-local` 选项而不消失；切回并点击「保存设置」后，前端 MUST 发送 `asrProvider: 'sensevoice-local'`，且不强制要求填写 `externalAsrBaseUrl` / `externalAsrApiKey` / `externalAsrModel` 或开启 `allowAudioUpload`。
- **AC-29（本机模型诊断与零静默吞错反例）**: **WHEN** `prepare` 返回 `phase: 'unavailable'` 或 `phase: 'failed'`（`reason` 为 `http`/`network`/`timeout`/`integrity`/`storage`/`unknown`）或 RPC 抛错
  - **THEN** 设置页 MUST 展示可读中文原因说明（明确提示由 DSH 宿主负责本机 SenseVoice 下载与运行，并给出排查或切换 `external-api` 建议），`failed`/`cancelled` 状态按钮文案 MUST 变为「重试准备本机模型」；当存在其他非法未知 `asrProvider` 字符串（非 `sensevoice-local`、非 `external-api` 且不在 `config.asrProviders`）时，仅在当前选中该未知值时显示占位项，切换走后 MUST NOT 残留该非法项。
