# Tasks: minimalist-floating-and-denoising

- [x] 1. 在 `package/floating-overlay.js`、`package/service.js` 与 `package/native/MeetingFloatingCapsule*.cs` 传递并响应 `recordingHealth`、修复 `Touched()` 初值与 `MouseLeave` 重置 5s、`IsEditorHit` 含内边距、跨 DPI 拖拽锚点、草稿跨会议提交拦截、`Esc` 回球与操作条 `<= 360px` 宽度收敛。
- [x] 2. 在 `package/client.js` 实现：桌面端优先原生置顶、`confirmAction` 绑定 `meetingId`、PiP 单一确认框、点击按钮释放焦点恢复 5s 收起、无遥测静态电平、空闲浮球脱离历史非致命警告、`readyBubble` 去脉冲与打开消隐、Teams 取消确认抑制 `callId`、去重轮询与合并后台报错、静默审核/设置/模型卡片反馈。
- [x] 3. 新增 `package/native/floating-overlay.test.js` 覆盖协议与交互状态回归，跑通 `node run-tests.mjs` 与 `openspec validate minimalist-floating-and-denoising --strict`。
