# Change: 悬浮窗 EV 录屏式无感交互、Windows 置顶一致性与全链路去噪

## Why
1. **桌面置顶与应用内体验割裂**：Windows 桌面端点击「置顶」优先进入无球/无自动收起的 Document-PiP；原生 `MeetingFloatingCapsule` 缺失 `Touched()` 初值、离开悬停未重置 5s 计时、`IsEditorHit` 遗漏边框内边距、跨 DPI 拖拽偏移、健康失联（`clockFrozen`）仍呼吸红点、且速记旧草稿可直接提交到下一场会议。
2. **应用内悬浮条操作阻力与跨会议风险**：点击暂停/继续后按钮留焦导致 5s 自动收起失效；停止确认框未绑定 `meetingId`；PiP 打开时双端同时挂载确认模态框；缺少真实遥测时仍模拟波形动画。
3. **提醒过频、视觉噪音重**：空闲全局悬浮球被上一场 `resultWarning` 染成常驻红 `!`；纪要完成气泡与 Teams 气泡无限扩散脉冲（`mw-sonar`）且在开会或取消确认后反复打扰；审核打勾、模型状态、后台轮询连续触发重复 Toast；多路独立轮询每秒扫描全量列表。

## What Changes
- **修改 `floating-surfaces`**：桌面端优先使用原生置顶小窗（`native_overlay.supported`）、IPC 同步 `recordingHealth`（失联停止呼吸与波形）、无遥测静态未知显示、鼠标点击按钮后释放焦点以恢复 5s 自动收起、Windows 悬停离开重置 5s 计时与 `Touched()`/`IsEditorHit`/DPI 拖拽/`Esc` 收起、跨会议确认与速记草稿严格隔离、PiP 单一确认界面。
- **新增 `notification-policy`**：四级静默/信息/注意/紧急提醒策略，同一会议/告警/严重度最多自动展开一次、移除 `mw-sonar` 无限动效、Teams 取消确认后抑制同 `callId`、共享轮询快照与后台故障合并、空闲悬浮球不因历史非致命警告变红。
- **修改 `settings-page`**：卡片已承载的状态变化不再重复发成功 Toast，取消下载保持安静。

## Impact
- 受影响文件：`package/floating-overlay.js`、`package/service.js`、`package/client.js`、`package/native/MeetingFloatingCapsule.cs`、`package/native/MeetingFloatingCapsule.Surface.cs`、`package/native/MeetingFloatingCapsule.Window.cs`、`package/native/floating-overlay.test.js`（新增）。
