# meeting-skills Specification

## Purpose
定义 DSH 会议工作台的跨平台原生 Skills（`.dsh/skills/meeting-*`）、SSOT 事实防幻觉与结构化契约（`contracts/`）以及确定性校验门禁基准，使非结构化会议记录能够安全、可追溯地转化为 DSH Agent 可复用的工作上下文。

## Requirements

### Requirement: DSH 原生 Skill 规范、全场景覆盖与混合路由 (REQ-MS-01)
系统 MUST 在 `.dsh/skills/` 提供总控 Skill（`meeting-workspace`）及 5 个场景 Skill（`meeting-minutes`、`meeting-requirements-review`、`meeting-client-discovery`、`meeting-project-sync`、`meeting-tech-design`），Frontmatter 的 `name` 与目录名一致且 `description` 非空。混合会议采用“主场景 + 副场景区块”，低置信度降级 `meeting-minutes`。契约与路由 MUST 支持自定义模板重生成纠偏及可选 `user_notes` 自然融合，并严格遵守 `R-FACT-01`~`R-FACT-05`。

#### Scenario: SC-MS-01 全场景 Skill 结构、元数据与 SSOT 引用合规
- **AC-01**: 当校验器扫描 `.dsh/skills/meeting-*/SKILL.md` 时，6 个核心会议 Skill 均存在且 `name` 与目录名一致，`description` 非空且明确声明触发场景；所有 Skill 引用的 `R-FACT-*` 规则 ID 均存在于 `contracts/meeting-rules.json` 中（含 `R-FACT-01`~`R-FACT-05`），无悬空或缺失引用。
- **AC-02（反例拒绝）**: 当任意 Skill 缺失 `name`/`description`、`name` 与目录名不一致、缺失 `R-FACT-05` 等已注册规则、或引用了未在 `contracts/meeting-rules.json` 定义的规则 ID 时，校验器 MUST 判定失败并阻断门禁，且不生成通过报告。

### Requirement: 唯一权威事实防幻觉与防空载契约 (REQ-MS-02)
所有会议场景产出 MUST 遵循 `contracts/meeting-rules.json` 与 `contracts/meeting-artifact.schema.json` 作为唯一权威（SSOT），强制执行 `R-FACT-01`（建议不升格决策）、`R-FACT-02`（未明确负责人/日期标 `待确认`）、`R-FACT-03`（决策与行动项附时间戳证据；仅当 `evidence_source="user_note"` 时允许 `"会前"`/`"会后"` 或 `MM:SS`）、`R-FACT-04`（匿名说话人仅在原文明确或 `user_speaker_map` 显式映射时标注）与 `R-FACT-05`（手记独立存储与隔离融合，疑问不升格决策），禁止空负载静默放行及嵌套必填字段空字符串绕过。

#### Scenario: SC-MS-02 Golden 多场景产物与对抗负例校验
- **AC-03**: 使用脱敏中英混杂 Golden 会议样本及对应标准产出（含至少 1 条有效决策或行动项），以及带 `scene_type="custom"` + `template_id` + `template_source="manual"` + `user_speaker_map` 的有效扩展产出，以及包含 `user_notes` 与 `evidence_source="user_note"`（如 `evidence_timestamp="会后"`、手记明确提及的 `owner`）的有效融合产出，校验器 MUST 验证全部通过且满足 `contracts/meeting-artifact.schema.json` 契约。
- **AC-04（伪命中与空载反例拒绝）**: 当产出中出现（a）`decisions` 与 `action_items` 同时为空且 `explicit_empty_reason` 缺失或未包含 `ERR_NO_EXTRACTABLE_ITEMS` 字面量、（b）`evidence_source` 缺省或为 `"transcript"` 时决策或行动项缺失 `MM:SS` 时间戳证据（如伪造 `"会后"`）、（c）编造既不在转写原文、也不在 `user_speaker_map` 或 `user_notes` 中的负责人、（d）缺失 `ssot_rule_refs`（含 `R-FACT-05`）、或（e）`title`/`executive_summary[*]`/`decisions[*].statement`/`action_items[*].task` 为空白字符串或非字符串类型时，校验器 MUST 明确拒绝并报告对应违规规则 ID。

#### Scenario: SC-MS-02-B 插件工作流 R-FACT-05 与 Schema 契约对齐
- **AC-09**: 当 `workflow.js` 接收含 `notes` 的会议并执行 `buildWorkflow` 时，产出 `artifact.user_notes` MUST 使用 `ts` 字段（符合 `meeting-artifact.schema.json`），支持 `evidence_source="user_note"`（`"会前"` / `"会后"` / `MM:SS`）与手记中明确指派的 `owner`，且透传 `user_speaker_map` 与 `template_*` 元数据。
- **AC-10（反例拒绝）**: 当 `notes` 为空却出现 `evidence_source="user_note"`、或手记引用不存在于 `notes[*].text`、或疑问/不确定手记（含 `?`/`？`/`是否`/`待确认`/`建议`）被放入 `decisions` 时，`buildWorkflow` MUST 明确拒绝（`ERR_MISSING_EVIDENCE` / `ERR_SCHEMA_VIOLATION`）且不修改只读原文。

### Requirement: 术语表格式、能力探测与脏输入 Fail-Closed 保护 (REQ-MS-03)
会议处理入口与校验管线 MUST 兼容能力探测（环境会议工具优先、本地文件回退），严格按 `=>` 语法解析 `contracts/glossary.txt`（支持 `C++`、`AI-Agent`、`HTTP/2` 等含特殊符号术语），并在遇到空/伪非空转写、损坏术语表、非正切片阈值配置或超限上下文时执行 Fail-Closed 或渐进式切片，严禁静默吞错或修改原文。

#### Scenario: SC-MS-03 术语表加载、超限切片与脏输入拒绝
- **AC-05**: 当加载包含 `C++`、`AI-Agent` 等技术术语的 `contracts/glossary.txt` 并执行规范化解析时，解析器 MUST 正确识别 `规范词 => 别名` 映射，且原转写文件前后 SHA-256 哈希完全一致（只读零修改）。
- **AC-06（脏输入与非法阈值反例拒绝）**: 当输入空文本、仅含空白/纯标点的伪非空转写、包含 `0` 个/多个 `=>` 的损坏 `glossary.txt` 行、或设置非正环境变量 `DSH_MEETING_CHUNK_THRESHOLD=0` / `-5` 时，系统 MUST 显式返回 `ERR_EMPTY_TRANSCRIPT` / `ERR_INVALID_TRANSCRIPT` / `ERR_INVALID_GLOSSARY` / `ERR_SCHEMA_VIOLATION` 并中止处理，零副作用（不写入任何输出文件）。
- **AC-07（配置阈值生效）**: 当通过参数或环境变量 `DSH_MEETING_CHUNK_THRESHOLD` 注入较小的正整数阈值（如 `200` 字符）时，切片索引器 MUST 触发分段并输出包含 `chunk_id`、`start_offset`、`end_offset`、`char_count`、`preview` 的索引清单而非全量直出。

### Requirement: 极简 UI/UX 与工程校验解耦规范 (REQ-MS-04)
面向最终用户的桌面工作台 UI/UX MUST 遵循极简浅色风格（以 `docs/dsh-windows-flow.html` 为权威原型），支持双录音入口、应用内显式确认弹窗、跨页固定定位的三态悬浮控制（微球 / 长条 / 全局可拖拽手记窗）与后台完成气泡提醒、支持行内编辑/删除/更新纪要的「会中手记」、以及无冗余工程徽章的「会议纪要」；Windows 本机硬件与宿主依赖能力 MUST 在 `README.md` 中保留阶段化 TODO 清单。

#### Scenario: SC-MS-04 原型语法完整性与端侧 UI 解耦校验
- **AC-08**: 对 `docs/dsh-windows-flow.html` 执行脚本语法与关键交互元素检查时，内联脚本无语法错误，包含内嵌 4 标签设置、模板管理弹窗、无时间戳富文本复制、统一悬浮微球/长条、「会中速记」浮窗与「会中手记」Tab、后台异步生成与手记自然融合函数，且纪要详情区不存在「Gate 已校验」等工程状态徽章。

#### Scenario: SC-MS-04-A 浮球跨页状态同步与安全停录 (G1)
- **AC-11**: 当用户处于 `recording` 或 `paused` 状态并从会议页切换至「插件」或对话页（含 overlay 重挂）时，悬浮层 MUST 保持 `position: fixed` 可见且不丢失当前会议 ID，展开后可操作 `暂停录音`/`继续录音`/`结束录音` 及应用内全局「会中速记」浮窗；若发生迟到轮询、重挂或错误响应，MUST NOT 伪装待命、重置进行中 `busy` 或丢弃停录目标。

#### Scenario: SC-MS-04-B 极简手记闭环与后台完成提醒
- **AC-12**: 当用户在「会中手记」行内编辑或删除手记并点击「根据最新手记更新纪要」，或后台纪要生成转为 `ready` 时，系统 MUST 保留只读原文不变并触发重新生成，且悬浮微球 MUST 展示「查看纪要」完成提醒气泡（当转写为空或无效时拒绝触发并保持零副作用）。

### Requirement: 极简端侧微交互、富文本导出与 4 标签设置持久化 (REQ-MS-05)
桌面工作台在保持极简浅色风格（`docs/dsh-windows-flow.html`）与 E2E 契约兼容的前提下，MUST 支持：
1. 自定义音频播放进度条（`.mw-audio-row` / `.mw-scrub-bar`）与隐藏只读兼容 `<audio aria-label="播放原声">`；
2. 原地说话人姓名映射（`speaker_map`）与行动项负责人/截止日期补全（`action_field`），不改写只读转写原文；
3. 纪要头部模板切换重新生成、`...` 更多菜单（富文本预览、纯文本复制、重转写、导出 `.txt`）及 `text/html` + `text/plain` 双格式富文本复制；
4. `Settings` 4 个标签页（`转写与模型`、`关键人与术语表`、`纪要模板`、`开会提醒`）真实可编辑并持久化，且全局速记窗支持 `n`/`s`/`w`/`se` 四边调整大小与 `Alt+N` 快捷键。

#### Scenario: SC-MS-05 原地微交互、双格式复制与设置持久化
- **AC-13**: 在 `status === 'ready'` 时，调用 `action_field` 更新行动项 `owner` 或 `due_date`、或调用 `speaker_map` 更新说话人映射后，系统 MUST 持久化变更并返回最新 `detail`（不修改只读转写原文、不破坏 `review` 勾选态）；当索引越界、状态非 `ready` 或字段值非法时 MUST 明确拒绝。
- **AC-14**: 更新 `settings` 中的 `keyPeople`、`glossaryText`、`templates` 或 `teamsReminder` 时，系统 MUST 校验类型并持久化；当仅修改 `keyPeople` / `templates` / `teamsReminder` 时，MUST NOT 中断当前正在运行的处理任务。
- **AC-15**: `client.js` 必须同时包含 `.mw-scrub-bar` 自定义播放条与 `aria-label="播放原声"` 的 `<audio>` 元素、富文本 `ClipboardItem` 复制逻辑、4 个可编辑设置标签及 `Alt+N` 快捷键绑定。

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
系统 MUST 支持 `asrProvider === 'external-api'`（校验 `http(s)://` Base URL、非空 API Key 与模型名，按 `externalAsrProtocol` 路由至 `/audio/transcriptions` 或 `/chat/completions` 并绑定检查点哈希，配置变更中止在途任务，非 `external-api` 云端提供方仍须显式允许音频外发），对齐悬浮胶囊/停靠速记/Enter-Blur 保存，并允许用户显式勾选（默认不勾选）将开始确认偏好记忆于 `localStorage`。

#### Scenario: SC-MS-08 外部 ASR API 校验、转写执行与确认记忆
- **AC-20**: 当保存 `asrProvider: 'external-api'` 且提供合法 `http(s)://` Base URL、API Key 与模型名时，设置保存成功且后续修改 `externalAsrBaseUrl`/`externalAsrApiKey`/`externalAsrModel`/`externalAsrProtocol` MUST 中止在途处理任务；`transcribeTracks` MUST 按解析协议发送 `Bearer` 鉴权与 `model` 参数，且当 `baseUrl`、`model` 或协议变更时旧检查点失效拒绝复用。
- **AC-21（外部 ASR 非法配置与 HTTP 失败反例拒绝）**: 当 `asrProvider === 'external-api'` 缺失有效 `http(s)://` URL、缺失 API Key 或缺失模型名时，`settings` 与 `transcribeTracks` MUST 明确拒绝且不发起网络请求、不写入损坏设置；当外部接口返回非 2xx 状态时 MUST 抛出包含 HTTP 状态码的错误且不推进检查点。

### Requirement: 页面兼容、悬浮互斥与全链路可观测性 (REQ-MS-09)
系统 MUST 修复纪要 Popover 裁剪与视口溢出，实现浮球可拖拽、三态互斥与独立速记报错，提供窄屏响应式导航与抽屉遮罩、双轨电平与磁盘低水线告警、本地 ASR 与 Teams 故障暴露、Settings 脏拦截与外发提示、队列/导入进度、`SPEAKER_LINE` 精确匹配及播放条拖拽寻址。

#### Scenario: SC-MS-09 页面兼容、可观测性与反例保护
- **AC-22**: `client.js` MUST 移除 `.mw-minutes ul` 裁剪并实现 Popover 视口钳制、`Escape`/外部点击关闭及 `.mw-more` 自动收起；`RecordingOverlay` MUST 支持浮球拖拽（`dx/dy > 4` 抑制点击）、三态互斥、最小化直达胶囊、`micRms`/`sysRms` 实时展示（`.mw-disk-badge` 在磁盘 `< 500 MB` 低水线/临界告警时展示，健康时隐藏）与独立 `noteError`；`<= 540px`/`<= 790px` 下设置导航与抽屉遮罩MUST 正常适配；Settings MUST 拦截未保存离开、独立局部保存模板、暴露本地 ASR 进度/报错与 `summaryModel` 外发警告；`SPEAKER_LINE` MUST 识别 `[00:05] Speaker A (我方):` 并拒绝 `注意：`/`http://`/`10:30`；播放条 MUST 支持拖拽与方向键寻址，且转写/总结/导入MUST展示阶段进度。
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

### Requirement: 极简克制桌面 UI/UX 精修与切会防串扰 (REQ-MS-12)
桌面工作台前端（`plugins/meeting-workspace/client.js`）MUST 在保持现有 Document PiP、双轨电平/低磁盘告警、Settings 脏拦截与 E2E 可访问性契约不变的前提下，提供极简克制交互：内联 SVG `Icon`、悬浮 `.mw-toast`、按天分组历史、受控 `moreOpen` 菜单、富文本预览模态弹窗、`全选事实`/`清空已选`批量审核、分轨分段切换、API Key 显隐切换、`teams` 页签录音前确认开关，以及按会议隔离的 `flushReviews()` 并发防串扰保护。

#### Scenario: SC-MS-12-A 极简组件交互与可访问性契约
- **WHEN** 用户操作桌面工作台与浮层（打开 `.mw-more` 菜单、触发 `info`/`error` 提示、切换 `<= 3` 音轨、在 `Minutes` 批量全选/清空、按 `Esc` 关闭富文本预览弹窗、或在 `Settings` 切换 API Key 显隐与录音前确认偏好）
- **THEN** 系统 MUST 通过受控 `moreOpen`（支持外部点击与 `Esc` 关闭）渲染操作菜单，以 `.mw-toast` 展示提示（`info`/`success` 3.2s 自动消失、`error` 持久可手动关闭），以模态弹窗展示富文本预览并支持全局 `Escape` 关闭，通过 `.mw-track-switch` 切换音轨，在 `asr`/`glossary`/`teams` 标签提供 `保存设置`（`templates` 标签经弹窗局部自动保存并隐藏多余全局保存按钮），在 `teams` 标签读写 `localStorage['mw.skipStartConfirm']` 而不污染 `dirtySettings`，并保持所有 `aria-label`（`设置`、`保存设置`、`分栏对照`、`会议纪要`、`继续对话`、`更多操作`、`播放原声`）与 `Alt+N`、Document PiP 完整可用。

#### Scenario: SC-MS-12-B 异步审核队列防串扰、竞态保护与非法状态拒绝
- **WHEN** 用户在会议 A 勾选纪要条目触发 `flushReviews()` 后切换至会议 B 并继续操作，或在 `review` 尚未落盘时点击「继续对话」，或系统窗口最小化触发 `resize`
- **THEN** 系统 MUST 按会议 ID 队列化待写审核目标，切会后不丢弃 A 的待写记录、A 失败时 MUST NOT 清空 B 的 `optimisticApproved` 或待写队列、旧响应返回时校验当前 `selectedRef.current` 与会议版本/状态一致才允许更新视图与 Toast；`handoff()` MUST 先等待当前会议在途 `review` 落盘后再发起；`onResize` MUST 忽略 `innerWidth < 100 || innerHeight < 100` 的最小化视口以免误重置浮球位置；且 `approvedCount === 0` 时「继续对话」MUST 保持禁用态。

### Requirement: 转写引擎可逆切换与本机模型准备诊断 (REQ-MS-13)
桌面工作台设置页（`plugins/meeting-workspace/client.js`）MUST 保证默认本机转写引擎 `sensevoice-local` 在 `config.asrProviders` 为空或未下发该项时仍始终可选，支持从 `external-api` 无损切回，并为本机模型准备状态与失败原因提供明确的可读中文诊断。

#### Scenario: SC-MS-13 转写引擎往返切换、本机诊断与反例保护
- **AC-28（可逆切换）**: **WHEN** 宿主返回 `config.asrProviders = []`（或不含 `sensevoice-local`），用户在设置页将 `asrProvider` 从 `sensevoice-local` 切换为 `external-api` 后再次切回 `sensevoice-local` 并保存
  - **THEN** `<select name="asrProvider">` MUST 始终保留 `sensevoice-local` 选项而不消失；切回并点击「保存设置」后，前端 MUST 发送 `asrProvider: 'sensevoice-local'`，且不强制要求填写 `externalAsrBaseUrl` / `externalAsrApiKey` / `externalAsrModel` 或开启 `allowAudioUpload`。
- **AC-29（本机模型诊断与零静默吞错反例）**: **WHEN** `prepare` 返回 `phase: 'unavailable'` 或 `phase: 'failed'`（`reason` 为 `http`/`network`/`timeout`/`integrity`/`storage`/`unknown`）或 RPC 抛错
  - **THEN** 设置页 MUST 展示可读中文原因说明（明确提示由 DSH 宿主负责本机 SenseVoice 下载与运行，并给出排查或切换 `external-api` 建议），`failed`/`cancelled` 状态按钮文案 MUST 变为「重试准备本机模型」；当存在其他非法未知 `asrProvider` 字符串（非 `sensevoice-local`、非 `external-api` 且不在 `config.asrProviders`）时，仅在当前选中该未知值时显示占位项，切换走后 MUST NOT 残留该非法项。

### Requirement: Windows 插件托管本机 ASR 下载、离线导入与推理 (REQ-MS-14)
当 DSH 宿主未启用内置 `speechToText`（`sensevoice-local`）且运行于 Windows x64 环境时，插件 MUST 通过 [local-asr.js](plugins/meeting-workspace/local-asr.js) 提供单实例、可取消、带进度上报的 `sherpa-onnx` + `SenseVoice-Small (INT8)` 下载与离线导入能力（优先 ModelScope / 国内镜像，支持 GitHub Release 与本地路径兜底），并在就绪后直接执行本地 16kHz WAV 切片转写。

#### Scenario: SC-MS-14-A 本机模型下载、进度取消与原子落盘
- **AC-30（正常下载与就绪）**: **WHEN** Windows 环境宿主未启用 `speechToText`，用户在设置页点击「下载本机转写模型（~230 MB）」（可选指定镜像或默认 ModelScope/GitHub 回退源）
  - **THEN** 后端 MUST 启动单实例异步下载（重复触发不并发开第二个下载任务），通过 `status` 轮询实时暴露 `downloading` / `extracting`、`percent`（0–100）、`downloadedBytes`、`totalBytes`，并在校验 `model.int8.onnx`、`tokens.txt` 与 `sherpa-onnx-offline.exe` 完整落盘后进入 `ready` 态；随后使用 `sensevoice-local` 导入或录制音频 MUST 调用本地 `sherpa-onnx-offline.exe` 完成转写而不外发任何音频。
- **AC-31（取消、断网失败与本地导入反例）**: **WHEN** 下载过程中用户点击「取消下载」、或下载源返回 HTTP 非 2xx / 校验缺失必要文件 / 传入不存在的本地导入路径
  - **THEN** 系统 MUST 立即中止网络请求、清理 `.part` / 临时暂存目录、保持已就绪模型不被破坏（无残留半成品伪装为 `ready`），并向界面返回可重试的中文失败/取消状态；当传入包含合法文件的本地目录或归档路径时 MUST 支持离线导入就绪，且非 Windows 平台（宿主未启用时）MUST 显式拒绝而非下载错误架构二进制。
