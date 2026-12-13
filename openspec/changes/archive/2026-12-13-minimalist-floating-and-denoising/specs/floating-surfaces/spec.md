# floating-surfaces Delta

## MODIFIED Requirements

### Requirement: 悬浮控制三态
录音悬浮控制 SHALL 具有三种形态：**球**（收起）、**操作条**（展开）、**速记窗**；同一时刻只呈现一种。Windows 桌面端支持原生置顶小窗时，点「置顶」SHALL 优先使用原生置顶小窗（仅在不可用时回退 Document-PiP），使桌面置顶完整具备三态与自动收起体验。

#### Scenario: Windows 桌面端优先原生置顶
- **WHEN** 用户在支持原生置顶小窗的 Windows 桌面端点击「置顶」
- **THEN** 系统 SHALL 唤起原生 `MeetingFloatingCapsule`，呈现计时胶囊、操作条与自动收起能力

#### Scenario: 点击球展开
- **WHEN** 用户点击球
- **THEN** 操作条 SHALL 在球的位置旁展开，球隐藏；再点「收起」或按 Esc 回到球

#### Scenario: 桌面置顶与应用内一致
- **WHEN** 同一场录音分别用应用内悬浮窗与桌面置顶小窗查看
- **THEN** 两者的计时胶囊、操作条高度、按钮尺寸、图标顺序与配色 SHALL 一致

### Requirement: 自动收起
操作条展开后，若指针不在其上且无键盘导航焦点在其内，SHALL 在 5 s 后自动收起为球；指针悬停期间 MUST NOT 收起，离开后 SHALL 重新计算完整 5 s。鼠标点击操作条按钮后 SHALL 不因按钮保留 DOM 焦点而阻塞自动收起。速记窗打开、确认对话框打开、Document-PiP 小窗内 MUST NOT 自动收起。

#### Scenario: 悬停超过 5 秒后移开
- **WHEN** 指针在操作条上停留 10 秒后移开
- **THEN** 操作条 SHALL 从移开时刻起重新计算完整 5 秒后再收起

#### Scenario: 鼠标点击暂停后移开
- **WHEN** 用户用鼠标点击操作条上的「暂停」按钮并将指针移开
- **THEN** 5 秒后操作条 SHALL 正常自动收起为球

#### Scenario: 离开后收起
- **WHEN** 用户展开操作条后把指针移开并不再操作
- **THEN** 约 5 s 后控制 SHALL 回到球形态

#### Scenario: 悬停不收起
- **WHEN** 指针停留在操作条上超过 5 s
- **THEN** 操作条 SHALL 保持展开

#### Scenario: 新告警自动展开
- **WHEN** 控制处于球形态时出现一条新的录音告警
- **THEN** 操作条 SHALL 自动展开并显示该告警，随后在无人操作时按规则收起

#### Scenario: 手动收起不再打扰
- **WHEN** 用户对显示某告警的操作条点击「收起」，该告警持续存在
- **THEN** 该告警 SHALL 不再触发自动展开，球上保留角标

#### Scenario: 速记窗保持
- **WHEN** 速记窗打开且指针离开超过 5 s
- **THEN** 速记窗 SHALL 保持打开

## ADDED Requirements

### Requirement: 录音健康失联与无遥测静态呈现
当录音健康状态变为 `stale` 或 `failed`（`clockFrozen`）时，应用内与 Windows 置顶浮窗 SHALL 立即停止呼吸动效与电平波动并冻结已核实时长；当无真实电平遥测时，电平条 SHALL 显示静态未知状态，MUST NOT 伪造波形动画。

#### Scenario: 健康失联停止呼吸
- **WHEN** 录音器心跳超时进入 `stale`
- **THEN** 球与操作条 SHALL 停止红点呼吸与波形动画，保留已核实时长与结束操作

### Requirement: 跨会议确认与速记草稿隔离
操作确认框 MUST 绑定目标 `meetingId`（及预期状态），会议切换时旧确认框 SHALL 自动失效；Windows 置顶速记窗遇到跨会议未提交草稿时，MUST NOT 允许直接提交或按 Enter 写入新会议，仅允许复制或清空。Document-PiP 激活时同一确认框 SHALL 只在当前承载窗口渲染一次。

#### Scenario: 会议切换后旧确认失效
- **WHEN** 会议 A 打开结束确认框期间会议已切换为 B
- **THEN** 旧确认框 SHALL 自动关闭且不得误结束会议 B

#### Scenario: 旧速记草稿不串台
- **WHEN** 会议 A 留有未提交速记草稿后切换至会议 B
- **THEN** Windows 置顶速记窗 MUST NOT 允许直接提交或按 Enter 将该草稿写入会议 B
