# Proposal

## Why

用户在分支 `origin/figma/refine-meeting-workspace-plugin-ui-ux-for-minimalist-restraint-64d8` 对 `plugins/meeting-workspace/client.js` 进行了系统性的极简克制 UI/UX 精修（语义色 Token、内联 SVG 图标、悬浮 Toast、按天分组历史、纪要全选审核、分轨切换、富文本预览弹窗、设置页可用性与浮层精简）。需要将这些设计通过 OpenSpec 标准流程合入主干分支，同时修复审查中发现的 `flushReviews()` 异步陈旧闭包隐患，并确保现有 Document PiP、Settings 脏拦截、双轨遥测及自动化测试契约零回归。

## What Changes

- **极简视觉与组件精修（`plugins/meeting-workspace/client.js`）**：
  - 引入语义色 Token 与内联 SVG `Icon` 组件替换文本字符图标；将全宽 `.mw-notice` 横幅升级为 `.mw-toast` 悬浮胶囊提示（`info`/`success` 3.2s 自动消失，`error` 持久可关闭）。
  - 左侧历史栏支持「今天 / 昨天 / 更早」按天分组、`.mw-status-pill` 状态胶囊、处理中底部进度条与「异常」指示；`DualTelemetry` 在磁盘空间健康时隐藏 `.mw-disk-badge`，仅低磁盘/临界告警时展示。
  - 纪要头部 `.mw-more` 由 `<details>` 改为受控 `moreOpen` + `usePopoverDismiss`；富文本预览改为 `.mw-modal-wide` 模态弹窗；`Minutes` 新增「全选事实 / 清空已选」切换并清理 `ERR_NO_EXTRACTABLE_ITEMS:` 前缀；`Playback` 吸顶半透明模糊且 `<= 3` 音轨使用分段开关（`.mw-track-switch`）。
  - `Settings` 新增页签副标题、外部 ASR API Key 显示/隐藏切换、核心人名回车快速添加、模板自动保存隐藏多余「保存设置」按钮，并在 `teams` 标签新增「录音前确认提示」（同步 `localStorage['mw.skipStartConfirm']`）。
  - `RecordingOverlay` 采用 `.mw-accent`/`.mw-ghost` 克制按钮层次、速记窗图标化头部操作与可持久化浮球位置（仅非 PiP 模式生效）。
- **并发状态保护**：在 `MeetingWorkspace` 中使用按会议隔离的 `reviewQueueRef`（`Map`）与 `selectedRef`/`detailRef` 校验 `flushReviews()` 异步返回，防止切会回写串扰、跨会 `catch` 误清空、`select()` 丢写与 `handoff()` 抢跑。
- **威胁模型锚点**：`T1 单人本机受信任环境`（所有 UI 交互与 `localStorage` 偏好均运行于本机单用户宿主上下文）。
- **Out of Scope**：不合入 Figma Make 构建产物（`.figma/make/site.json`、`docs/.vite/deps/*`）；不修改 `service.js` / `host-engine.js` / `teams-monitor.js` 后端逻辑；不包含 macOS 录音/Teams 适配。

## Capabilities

### New Capabilities

- 无

### Modified Capabilities

- `meeting-skills`: 更新极简 UI/UX 交互与组件契约（受控 `.mw-more` 菜单、`.mw-toast` 提示、富文本预览弹窗、批量审核开关、分轨分段切换、设置页 Key 显隐与录音前确认开关、浮层克制按钮与 `flushReviews` 切会防串扰）。

## Impact

- 受影响代码：`plugins/meeting-workspace/client.js`、`tests/meeting-ui-overlay.test.mjs`（按需补齐新交互与 `flushReviews` 切会防串扰单测；同步检查 `scripts/ui-workspace-live-record.mjs` 文案选择器兼容性）。
- 无后端 RPC 契约、磁盘存储结构或 OpenSpec 既有安全边界变更。
