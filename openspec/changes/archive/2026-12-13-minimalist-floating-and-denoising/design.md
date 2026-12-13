# Design: 悬浮窗无感交互与全链路去噪

## 核心架构决策
1. **桌面置顶优先与健康同步（`floating-overlay.js` / `service.js` / `MeetingFloatingCapsule*.cs` / `client.js`）**
   - `client.js` `togglePin()`：当 `nativeOverlay.supported === true` 时优先调用原生置顶 `MeetingFloatingCapsule`，仅在原生不可用时回退 Document-PiP，保证 Windows 桌面端稳定获得完整的球/操作条/速记三态体验。
   - `desktopPinSnapshot` 与 `stateFrame` 增加 `recordingHealth`（`'healthy' | 'stale' | 'failed' | 'idle'`）。Windows 原生窗 `IsFault` 检查 `recordingHealth === 'stale' || recordingHealth === 'failed'`；健康失联时停止红点呼吸与电平波动，保持冻结时长与结束操作。
2. **跨会议操作与草稿隔离（`client.js` / `MeetingFloatingCapsule.cs` / `.Surface.cs`）**
   - 应用内 `confirmAction` 保存 `{ action, meetingId, status }`；`poll` 发现 `live?.id !== confirmAction.meetingId` 时自动清空确认框，执行时二次核验 `live?.id === confirmAction.meetingId`。
   - Windows 原生窗：当 `draftMeeting != meetingId` 且草稿非空时，禁止通过提交按钮、Enter 或 `returnSave` 直接写入新会议，仅允许复制或清空草稿，且编辑旧草稿不再把 `draftMeeting` 改写为新会议。
   - PiP 激活时仅在 PiP 文档内渲染确认框，宿主文档不重复渲染。
3. **无感自动收起与 Windows 交互细节（`client.js` / `MeetingFloatingCapsule*.cs`）**
   - 应用内操作条：仅对非文本输入按钮在 `onClick` 后执行 `event.currentTarget.blur()`，保留键盘 Tab 焦点保活但不被鼠标点击锁死 5s 收起。
   - 应用内电平条：仅当 `recordingTelemetry` 实际存在且数值有限时渲染实时电平，缺失时显示静态微弱基线，不伪造波形动画。
   - Windows 原生窗：`SignalReady` 与首次进入操作条时调用 `Touched()`；`MouseLeave` 重置 `expandedAt` 给予完整 5s；`IsEditorHit` 覆盖 `editorBorder` 含内边距区域；`WM_DPICHANGED` 期间按指针位置更新 `dragX/dragY`；操作条宽度严格收束至 `<= 360px`；`Esc` 在拥有键盘上下文时从操作条回球。
4. **四级提醒策略与去噪（`client.js`）**
   - 空闲悬浮球 `fatal` 仅在真实录音故障/未封装待恢复时点亮，已结束会议的普通 `resultWarning` 留存在详情与历史记录。
   - 告警生命周期按 `${meetingId}:${code}:${severity}` 去重，同一周期最多自动展开一次；手动收起后不因轮询重新展开；移除 `mw-sonar` 无限脉冲；`readyBubble` 去掉脉冲且录音中延迟、打开该会议自动消隐；Teams 弹窗取消确认后调用 `teams_dismiss({ mode: 'call', callId })` 并在本地记住已处理 `callId`；审核勾选与设置/模型卡片状态变化不发重复成功 Toast；后台轮询失败合并为单条可恢复行内提示而不每 2.5s 弹窗；列表与状态共享轮询快照并加退避。
