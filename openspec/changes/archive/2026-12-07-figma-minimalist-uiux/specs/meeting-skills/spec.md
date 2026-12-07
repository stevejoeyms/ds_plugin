## MODIFIED Requirements

### Requirement: 页面兼容、悬浮互斥与全链路可观测性 (REQ-MS-09)
系统 MUST 修复纪要 Popover 裁剪与视口溢出，实现浮球可拖拽、三态互斥与独立速记报错，提供窄屏响应式导航与抽屉遮罩、双轨电平与磁盘低水线告警、本地 ASR 与 Teams 故障暴露、Settings 脏拦截与外发提示、队列/导入进度、`SPEAKER_LINE` 精确匹配及播放条拖拽寻址。

#### Scenario: SC-MS-09 页面兼容、可观测性与反例保护
- **AC-22**: `client.js` MUST 移除 `.mw-minutes ul` 裁剪并实现 Popover 视口钳制、`Escape`/外部点击关闭及 `.mw-more` 自动收起；`RecordingOverlay` MUST 支持浮球拖拽（`dx/dy > 4` 抑制点击）、三态互斥、最小化直达胶囊、`micRms`/`sysRms` 实时展示（`.mw-disk-badge` 在磁盘 `< 500 MB` 低水线/临界告警时展示，健康时隐藏）与独立 `noteError`；`<= 540px`/`<= 790px` 下设置导航与抽屉遮罩MUST 正常适配；Settings MUST 拦截未保存离开、独立局部保存模板、暴露本地 ASR 进度/报错与 `summaryModel` 外发警告；`SPEAKER_LINE` MUST 识别 `[00:05] Speaker A (我方):` 并拒绝 `注意：`/`http://`/`10:30`；播放条 MUST 支持拖拽与方向键寻址，且转写/总结/导入MUST展示阶段进度。
- **AC-23（静默吞错与无效状态反例拒绝）**: 当 `get` 轮询发生连续 `< 3` 次瞬时网络抖动且 `list` 确认录音仍活跃时，浮球 MUST NOT 转入致命 `error` 态且 `pause`/`resume`/`stop` 仍可操作；当 `teams-monitor` 连续重启超限（5 次）或本地 ASR 轮询失败时，系统 MUST 显式返回 `fault: true` 与报错文案而非静默置空（非 Windows 平台仍保持 `{ enabled: false, supported: false, prompt: null }`）。

## ADDED Requirements

### Requirement: 极简克制桌面 UI/UX 精修与切会防串扰 (REQ-MS-12)
桌面工作台前端（`plugins/meeting-workspace/client.js`）MUST 在保持现有 Document PiP、双轨电平/低磁盘告警、Settings 脏拦截与 E2E 可访问性契约不变的前提下，提供极简克制交互：内联 SVG `Icon`、悬浮 `.mw-toast`、按天分组历史、受控 `moreOpen` 菜单、富文本预览模态弹窗、`全选事实`/`清空已选`批量审核、分轨分段切换、API Key 显隐切换、`teams` 页签录音前确认开关，以及按会议隔离的 `flushReviews()` 并发防串扰保护。

#### Scenario: SC-MS-12-A 极简组件交互与可访问性契约
- **WHEN** 用户操作桌面工作台与浮层（打开 `.mw-more` 菜单、触发 `info`/`error` 提示、切换 `<= 3` 音轨、在 `Minutes` 批量全选/清空、按 `Esc` 关闭富文本预览弹窗、或在 `Settings` 切换 API Key 显隐与录音前确认偏好）
- **THEN** 系统 MUST 通过受控 `moreOpen`（支持外部点击与 `Esc` 关闭）渲染操作菜单，以 `.mw-toast` 展示提示（`info`/`success` 3.2s 自动消失、`error` 持久可手动关闭），以模态弹窗展示富文本预览并支持全局 `Escape` 关闭，通过 `.mw-track-switch` 切换音轨，在 `asr`/`glossary`/`teams` 标签提供 `保存设置`（`templates` 标签经弹窗局部自动保存并隐藏多余全局保存按钮），在 `teams` 标签读写 `localStorage['mw.skipStartConfirm']` 而不污染 `dirtySettings`，并保持所有 `aria-label`（`设置`、`保存设置`、`分栏对照`、`会议纪要`、`继续对话`、`更多操作`、`播放原声`）与 `Alt+N`、Document PiP 完整可用。

#### Scenario: SC-MS-12-B 异步审核队列防串扰、竞态保护与非法状态拒绝
- **WHEN** 用户在会议 A 勾选纪要条目触发 `flushReviews()` 后切换至会议 B 并继续操作，或在 `review` 尚未落盘时点击「继续对话」，或系统窗口最小化触发 `resize`
- **THEN** 系统 MUST 按会议 ID 队列化待写审核目标，切会后不丢弃 A 的待写记录、A 失败时 MUST NOT 清空 B 的 `optimisticApproved` 或待写队列、旧响应返回时校验当前 `selectedRef.current` 与会议版本/状态一致才允许更新视图与 Toast；`handoff()` MUST 先等待当前会议在途 `review` 落盘后再发起；`onResize` MUST 忽略 `innerWidth < 100 || innerHeight < 100` 的最小化视口以免误重置浮球位置；且 `approvedCount === 0` 时「继续对话」MUST 保持禁用态。
