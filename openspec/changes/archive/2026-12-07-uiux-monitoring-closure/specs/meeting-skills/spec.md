## MODIFIED Requirements

### Requirement: 外部 OpenAI 兼容 ASR API、开始确认记忆与交互对齐 (REQ-MS-08)
系统 MUST 支持 `asrProvider === 'external-api'`（校验 `http(s)://` Base URL、非空 API Key 与模型名，按 `externalAsrProtocol` 路由至 `/audio/transcriptions` 或 `/chat/completions` 并绑定检查点哈希，配置变更中止在途任务，非 `external-api` 云端提供方仍须显式允许音频外发），对齐悬浮胶囊/停靠速记/Enter-Blur 保存，并允许用户显式勾选（默认不勾选）将开始确认偏好记忆于 `localStorage`。

#### Scenario: SC-MS-08 外部 ASR API 校验、转写执行与确认记忆
- **AC-20**: 当保存 `asrProvider: 'external-api'` 且提供合法 `http(s)://` Base URL、API Key 与模型名时，设置保存成功且后续修改 `externalAsrBaseUrl`/`externalAsrApiKey`/`externalAsrModel`/`externalAsrProtocol` MUST 中止在途处理任务；`transcribeTracks` MUST 按解析协议发送 `Bearer` 鉴权与 `model` 参数，且当 `baseUrl`、`model` 或协议变更时旧检查点失效拒绝复用。
- **AC-21（外部 ASR 非法配置与 HTTP 失败反例拒绝）**: 当 `asrProvider === 'external-api'` 缺失有效 `http(s)://` URL、缺失 API Key 或缺失模型名时，`settings` 与 `transcribeTracks` MUST 明确拒绝且不发起网络请求、不写入损坏设置；当外部接口返回非 2xx 状态时 MUST 抛出包含 HTTP 状态码的错误且不推进检查点。

## ADDED Requirements

### Requirement: 页面兼容、悬浮互斥与全链路可观测性 (REQ-MS-09)
系统 MUST 修复纪要 Popover 裁剪与视口溢出，实现浮球可拖拽、三态互斥与独立速记报错，提供窄屏响应式导航与抽屉遮罩、双轨电平与磁盘遥测、本地 ASR 与 Teams 故障暴露、Settings 脏拦截与外发提示、队列/导入进度、`SPEAKER_LINE` 精确匹配及播放条拖拽寻址。

#### Scenario: SC-MS-09 页面兼容、可观测性与反例保护
- **AC-22**: `client.js` MUST 移除 `.mw-minutes ul` 裁剪并实现 Popover 视口钳制、`Escape`/外部点击关闭及 `.mw-more` 自动收起；`RecordingOverlay` MUST 支持浮球拖拽（`dx/dy > 4` 抑制点击）、三态互斥、最小化直达胶囊、`micRms`/`sysRms` + `diskFreeMb` 展示与独立 `noteError`；`<= 540px`/`<= 790px` 下设置导航与抽屉遮罩MUST 正常适配；Settings MUST 拦截未保存离开、独立局部保存模板、暴露本地 ASR 进度/报错与 `summaryModel` 外发警告；`SPEAKER_LINE` MUST 识别 `[00:05] Speaker A (我方):` 并拒绝 `注意：`/`http://`/`10:30`；播放条 MUST 支持拖拽与方向键寻址，且转写/总结/导入MUST展示阶段进度。
- **AC-23（静默吞错与无效状态反例拒绝）**: 当 `get` 轮询发生连续 `< 3` 次瞬时网络抖动且 `list` 确认录音仍活跃时，浮球 MUST NOT 转入致命 `error` 态且 `pause`/`resume`/`stop` 仍可操作；当 `teams-monitor` 连续重启超限（5 次）或本地 ASR 轮询失败时，系统 MUST 显式返回 `fault: true` 与报错文案而非静默置空（非 Windows 平台仍保持 `{ enabled: false, supported: false, prompt: null }`）。

### Requirement: 外部 ASR 双协议兼容、连通性探测与 UI E2E (REQ-MS-10)
`host-engine.js` MUST 通过 `externalAsrProtocol`（`auto`/`openai-transcriptions`/`openai-chat-audio`）同时兼容 `/audio/transcriptions` 与百炼 Chat Audio（`/chat/completions` + `input_audio`），提供零落盘、Key 脱敏的 `test_external_asr` 探测 RPC，并将协议绑定至检查点指纹与 `asrRoute`。

#### Scenario: SC-MS-10 外部 ASR 双协议路由、探测与 E2E 闭环
- **AC-24**: 当配置 `baseUrl` 含 `compatible-mode` 或 `model` 匹配 `qwen*-asr*`（或显式 `openai-chat-audio`）时，`transcribeTracks` 与 `test_external_asr` MUST 向 `<baseUrl>/chat/completions` 发送 `data:audio/wav;base64,...` 的 `input_audio` 请求并正确解析 `choices[0].message.content`（允许静音返回 `""`）；`test_external_asr` MUST 支持草稿参数探测并在 `10s` 超时内返回 `{ ok: true, protocol, model, latencyMs }` 且零落盘；Playwright UI E2E MUST 覆盖在 Settings 配置 `external-api`、触发探测并保存。
- **AC-25（非法协议、响应残缺与 Key 泄漏反例拒绝）**: 当 `externalAsrProtocol` 非法、或配置缺失必要字段时，`settings` 与 `test_external_asr` MUST 明确拒绝且零网络请求；当上游返回 HTML 200、缺失 `choices[0].message` 或 HTTP 401 回显 `Bearer sk-...` 时，系统 MUST Fail-Closed 拒绝、不推进检查点并彻底脱敏返回错误中的 `apiKey`/Token/URL。

### Requirement: 插件原生 Document Picture-in-Picture 桌面置顶小窗 (REQ-MS-11)
`RecordingOverlay` MUST 按插件前端模式提供 `window.documentPictureInPicture.requestWindow` 桌面置顶小窗入口，通过懒解析 `createPortal` 共享单一 `createRecordingStore` 渲染控录、双轨电平、Teams 提醒与快捷速记，并在宿主不支持或拦截时无损回退至应用内悬浮控制。

#### Scenario: SC-MS-11 桌面置顶小窗生命周期、单实例与降级保护
- **AC-26**: 在支持 `documentPictureInPicture` 的环境下用户点击「桌面置顶」后，MUST 打开唯一 `pipWin`、注入 `OVERLAY_CSS` 并通过 `createPortal` 渲染同步的控录/Teams 提醒/速记视图，且应用内仅保留只读收回占位条（零重复动作派发）；当 `pipWin` 关闭或宿主 `pagehide` 触发时 MUST 同步清理句柄并恢复应用内浮层。
- **AC-27（宿主拦截、重复点击与无 `react-dom` 降级反例）**: 当 `documentPictureInPicture` 缺失、`requestWindow()` 抛出 `NotAllowedError`/被 Electron 拦截、或测试环境仅 stub `react` 无 `react-dom` 时，系统 MUST 保持 `pipWin = null`、应用内 `RecordingOverlay` 完整可用并显示可关闭降级提示；连续触发置顶时 MUST 复用已有活跃小窗而非打开多窗。
