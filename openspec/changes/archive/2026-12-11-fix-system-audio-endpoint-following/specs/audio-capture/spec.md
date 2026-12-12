## MODIFIED Requirements

### Requirement: 系统声音采集策略
系统声音采集 SHALL 支持三种策略，由用户在设置页选择：

| 策略 | 行为 |
|---|---|
| `default` | 跟随 Windows 默认播放设备（控制台角色） |
| `auto-comm` | 优先跟随默认通信设备，回退到控制台默认 |
| `process` | 进程级回环：自动检测会议软件进程并捕获其音频输出树 |

当策略为 `process` 时，录音器 SHALL 调用 `ActivateAudioInterfaceAsync("VAD\\Process_Loopback")` 
以 `AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK` 模式激活目标进程的音频客户端。
目标进程 SHALL 按以下优先级确定：显式环境变量 `MEETING_RECORDER_PROCESS_PID` > 自动检测会议进程名清单。
若未找到任何会议进程，SHALL 抛出 `RECORDER_NO_DEVICE` 错误而非静默录制静音。

进程级回环 MUST 使用 `PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE`(=0) 以覆盖 Electron/WebView 
类客户端的子进程音频。handler MUST 实现 `IAgileObject` 标记接口以确保 .NET Framework CCW 被 API 接受。

**已知限制**：进程级回环仅捕获激活之后新创建的音频流。已在进行的通话不会被追溯捕获。
UI SHALL 在用户选择此策略时明确提示该限制。

#### Scenario: 进程级采集正常捕获会议音频
- **WHEN** 用户选择「进程级采集」策略并在 Teams 通话开始前启动录音
- **THEN** 系统轨 SHALL 包含对方语音，telemetry sysRms SHALL 持续非零

#### Scenario: 无会议进程运行时拒绝录音
- **WHEN** 用户选择「进程级采集」但没有任何已知会议软件在运行
- **THEN** 录音器 SHALL 立即报错 `RECORDER_NO_DEVICE`，MUST NOT 创建空录音文件

#### Scenario: 通话已在进行时启动录音
- **WHEN** 用户在 Teams 通话进行中才启动进程级录音
- **THEN** 系统轨 SHALL 仅包含启动后新产生的音频流；UI SHALL 已提前提示该限制

#### Scenario: 端点策略保持不变
- **WHEN** 用户选择 `default` 或 `auto-comm` 策略
- **THEN** 录音器 SHALL 沿用既有端点解析逻辑，MUST NOT 触发进程级回环路径

### Requirement: 系统静音主动告警
系统声音轨 MUST 区分以下状态并给出对应告警，且告警文案 MUST 与证据一致：

| 状态 | 判据 | 编码 |
|---|---|---|
| 端点无数据 | 连续 20 s 包数不增长 | `RECORDER_SYSTEM_NO_PACKETS` |
| 端点无会话 | 20 s 内活跃会话数持续为 0 | `RECORDER_SYSTEM_ENDPOINT_UNUSED` |
| 有会话但一直安静 | 存在活跃会话但 20 s 无非静音帧 | 不告警（会议安静属正常） |

进程级模式下 `sysSessionCount` 恒为 0（进程回环不提供会话枚举），
SHALL NOT 因此触发 `RECORDER_SYSTEM_ENDPOINT_UNUSED`。

#### Scenario: 端点模式下无音频会话
- **WHEN** 20 s 内被监听端点上没有任何活跃音频会话且策略非 process
- **THEN** MUST 触发 `RECORDER_SYSTEM_ENDPOINT_UNUSED`

#### Scenario: 进程模式下不因会话数为零误报
- **WHEN** 策略为 process 且 sysSessionCount=0 但有非静音数据包
- **THEN** SHALL NOT 触发 `RECORDER_SYSTEM_ENDPOINT_UNUSED`

#### Scenario: 有会话但对方闭麦
- **WHEN** 端点上存在活跃会话，但 20 s 内没有任何非静音帧
- **THEN** SHALL NOT 触发任何系统静音告警

## ADDED Requirements

### Requirement: 进程级采集可复盘
录音元数据 MUST 记录系统轨实际使用的采集模式与目标进程信息。

#### Scenario: 查询进程级录音的目标进程
- **WHEN** 用户查看一次 process 策略录音的元数据
- **THEN** MUST 能读到 `processPid`、`processName` 及采集模式标识 `"mode":"process"`

#### Scenario: 端点模式录音元数据不变
- **WHEN** 录音使用 default/auto-comm 策略
- **THEN** 元数据 SHALL 保持既有 endpointId/endpointName 字段，MUST NOT 出现 processPid

### Requirement: 系统声音测试的口径说明
设置页的系统声音测试结果 MUST 明示本次测试验证了哪一条链路。

#### Scenario: 进程模式测试标注
- **WHEN** 用户在 process 策略下执行系统声音测试
- **THEN** 结果条 SHALL 显示"进程级采集测试"并注明仅捕获测试期间新产生的音频流

#### Scenario: 端点模式测试标注验证范围
- **WHEN** 系统在 default/auto-comm 策略下完成测试
- **THEN** 结果条 SHALL 显示"本次只验证了「端点名」这条链路"

#### Scenario: 显示当前通信设备
- **WHEN** 用户选择「跟随通信设备」策略
- **THEN** 设置界面 SHALL 显示当前系统通信设备实际是哪一台

### Requirement: 进程级采集 UI 引导
设置页 SHALL 在用户选择进程级采集时提供充分的行为说明与操作指引。

#### Scenario: 选择进程级策略时显示限制提示
- **WHEN** 用户将采集策略切换为「进程级采集」
- **THEN** SHALL 立即显示提示："请在开始通话前启动录音；若通话已在进行，需重新加入或等待对方下次发言"

#### Scenario: 进程模式下禁用手动设备选择的干扰
- **WHEN** 策略为 process 且用户 previously 指定了系统声音设备
- **THEN** 采集策略下拉框 SHALL NOT 被禁用，手动设备选择 SHALL 不影响进程级采集行为