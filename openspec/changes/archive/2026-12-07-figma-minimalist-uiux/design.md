# Design

## Context

详见 `proposal.md`（威胁模型锚点：`T1 单人本机受信任环境`）。`origin/figma/refine-meeting-workspace-plugin-ui-ux-for-minimalist-restraint-64d8` 基于当前 `HEAD` (`61acdd3`) 在 `plugins/meeting-workspace/client.js` 上做了极简 UI/UX 精修，未改动 `service.js`、`host-engine.js`、`teams-monitor.js` 或 `workflow.js`。

## Goals / Non-Goals

**Goals:**
- 合入 Figma 分支在 `plugins/meeting-workspace/client.js` 的全部视觉 Token、内联 SVG `Icon`、`.mw-toast`、按天历史分组、受控 `moreOpen` 菜单、富文本预览弹窗、`Minutes` 批量全选/清空、分轨分段开关、`Settings` 副标题/API Key 显隐/`teams` 确认偏好，以及浮层克制按钮层次。
- 用按会议 ID 隔离的 `reviewQueueRef`（`Map`）替换单槽 `reviewTargetRef`，修复切会丢写、跨会 `catch` 清空、`handoff()` 抢跑与过期 `poll()`/`review` 相互覆盖问题。
- 修复最小化视口 `onResize` 重置 `orbPos`、`aside.mw-float` 左锚定气泡挤推与越界裁剪、`preview` 弹窗全局 `Escape` 关闭与日期分组 key 冲突。
- 保持 `Document Picture-in-Picture`、`usePopoverDismiss`、`Settings` 脏拦截、`DualTelemetry` 与现有测试/E2E 选择器契约兼容。

**Non-Goals:**
- 不合入 `.figma/make/site.json` 与 `docs/.vite/deps/*` 等 Figma Make 工具链缓存文件。
- 不修改后端 RPC 协议、存储结构、或 macOS 录音/Teams 适配范围。

## Decisions

1. **直接采纳 Figma `client.js` 基线 + 定点并发与边界修复**：
   - 检出 Figma 分支 `plugins/meeting-workspace/client.js` 后定点加固：
     - **审核队列防串扰（SSOT：`reviewQueueRef` + `selectedRef` + `detailRef`）**：按 `id` 存储待写 `{ id, version, items }`；`select()` 不清空其他会议待写；`commitApproved` 递增 `generation.current`；`flushReviews()` 循环消费队列，`catch` 仅在 `optimisticApproved` 匹配失败任务 `id && version` 时回退，成功时仅当 `nextTarget.id === selectedRef.current && detailRef.current?.status === 'ready'` 才更新 `detail` 与 `showNotice`；`handoff()` 先等待 `flushReviews(selected)` 完成且无待写错误再调用 `rpc('handoff', ...)`。
     - **浮球与弹窗边界**：`onResize` 忽略 `window.innerWidth < 100 || window.innerHeight < 100`；`isLeft` 时 `.mw-orb-dock` 反转方向避免气泡推开 `.mw-orb`，且 `anchorStyle` 对展开面板按视口边界钳制；`preview` 弹窗通过 `document` `keydown` 监听 `Escape`；分组 key 使用 `'grp-' + grp + '-' + nodes.length`。
     - **`localStorage` 与 `DualTelemetry` 边界**：`mw.orbPos` 仅在 `!pipActive && orbPos` 生效，`mw.skipStartConfirm` 不写入 `config.settings`；`.mw-disk-badge` 仅在 `lowDisk || critDisk`（`< 500 MB`）展示，已在 `REQ-MS-09` (`AC-22`) 同步更新。

2. **E2E 脚本兼容性结论**：
   - 已核对 `scripts/ui-workspace-live-record.mjs:126` 仅通过 `.mw-rail-head` 选择 `开始录音`/`暂停录音`/`继续录音`/`结束录音`，未引用 `记手记`/`速记`，无需改动脚本即可兼容。

## Risks / Trade-offs

- **[Risk] `Toast` 3200ms 自动消失在高负载下可能影响 E2E 捕获** → `error` 类型保持持久可关闭，成功提示 `3200ms` 足够 Playwright 捕获。
