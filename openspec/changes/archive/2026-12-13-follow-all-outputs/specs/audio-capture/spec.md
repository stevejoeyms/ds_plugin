# audio-capture — 规格增量（follow-all-outputs）

## ADDED Requirements

### Requirement: 监听全部播放输出
系统声音轨未指定设备时，录音器 SHALL 对**每个活动的渲染端点**各开一路 WASAPI loopback，并按同一 QPC 时间轴对齐后求和为一条系统轨。
被监听的端点上限 SHALL 为 8，超出时按 控制台默认 → 通信默认 → 其余 的顺序保留。
端点在录音期间出现或消失时，录音器 SHALL 自动纳入或移除该端点而不中断录音。
混流 SHALL 保留不小于 100 ms 的拖尾，并在暂停或停止时把拖尾冲刷落盘。

#### Scenario: 声音从非默认设备出
- **WHEN** 用户未指定系统声音设备，会议软件把声音输出到一台非默认的渲染端点
- **THEN** 系统轨 SHALL 包含该端点的声音，系统电平 telemetry 持续非零

#### Scenario: 开会中途插上耳机
- **WHEN** 录音进行中用户插入一副 USB / 蓝牙耳机，会议软件随即把通话声音切到耳机
- **THEN** 新出现的渲染端点 SHALL 被自动监听，系统轨 SHALL 继续录到通话声音，录音不中断、不产生空档

#### Scenario: 两台设备同时出声
- **WHEN** 两台被监听的端点同时播放同一段声音
- **THEN** 系统轨 SHALL 为两路之和，且 MUST NOT 溢出（样本绝对值 ≤ 1.0）

#### Scenario: 停止时保留最后一段
- **WHEN** 用户在对方说话途中结束录音
- **THEN** 落盘的系统轨 SHALL 包含结束前拖尾窗口内的音频，MUST NOT 丢掉最后不足一个混流块的音频

#### Scenario: 录音元数据可复盘
- **WHEN** 以监听全部输出的方式完成一次录音
- **THEN** 录音元数据 SHALL 包含 `captureMode: "all-outputs"` 与被监听端点的 ID、名称清单

## MODIFIED Requirements

### Requirement: 录音设备选择
系统 SHALL 允许用户在会议助手设置中为麦克风轨与系统声音轨分别选择采集端点。
麦克风未指定时 SHALL 跟随 Windows 默认设备；系统声音未指定时 SHALL 监听全部播放输出。
设备选择 SHALL 只影响后续开始的录音，不得打断进行中的录音。

#### Scenario: 手动指定系统声音设备
- **WHEN** 用户在设置中把系统声音设备指定为某个活动渲染端点并保存，随后开始录音
- **THEN** 系统声音轨 SHALL 只对该端点做 WASAPI loopback 采集，checkpoint 记录实际端点格式

#### Scenario: 指定设备已失效
- **WHEN** 已保存的系统声音设备 ID 在开始录音时不存在或无法激活
- **THEN** 录音器 SHALL 改为监听全部播放输出继续录制，并发出 RECORDER_DEVICE_FALLBACK 用户级警告；
  MUST NOT 静默退回到只录控制台默认设备

#### Scenario: 麦克风指定设备已失效
- **WHEN** 已保存的麦克风设备 ID 在开始录音时不存在或无法激活
- **THEN** 麦克风轨 SHALL 自动回退到 Windows 默认设备继续录制，并发出 RECORDER_DEVICE_FALLBACK 警告

#### Scenario: 旧设置兼容
- **WHEN** settings.json 不含任何设备字段
- **THEN** 麦克风轨 SHALL 跟随 Windows 默认设备，系统声音轨 SHALL 监听全部播放输出

### Requirement: 系统声音采集策略
系统声音的采集方式 SHALL 由"是否指定设备"决定：未指定 → 监听全部播放输出；已指定 → 只录该设备。
设置项 `systemCapturePolicy` SHALL 继续接受 `default`、`auto-comm`、`process` 三个历史取值：
`auto-comm` SHALL 等价于 `default`；`process` SHALL 先尝试进程级回环，激活失败时 MUST 降级为监听全部播放输出
并发出 RECORDER_PROCESS_UNSUPPORTED 警告，录音 MUST NOT 因此失败。
设置界面 SHALL 只提供「自动（全部播放设备）」与「仅指定设备」两种选择，保存时 SHALL 写入 `default`。

#### Scenario: 默认策略
- **WHEN** 策略为 default 且未指定设备
- **THEN** 系统轨 SHALL 监听全部活动渲染端点并混为一条

#### Scenario: 历史进程级设置遇到不支持的系统
- **WHEN** 已保存策略为 process，而当前 Windows 不支持进程级回环（激活返回 E_INVALIDARG）
- **THEN** 录音器 SHALL 自动改为监听全部播放输出，发出 RECORDER_PROCESS_UNSUPPORTED 警告，录音正常进行

#### Scenario: 进程级回环可用时保持原行为
- **WHEN** 已保存策略为 process 且当前系统支持进程级回环
- **THEN** 系统轨 SHALL 按既有进程级语义采集，元数据保持 `processPid / processName / mode:"process"`

### Requirement: 系统静音主动告警
系统声音轨 MUST 区分互斥静音状态并给出短句、单行、可操作告警；无可听声音连续 20 s 时提示，声音恢复后 MUST 自动解除，MUST NOT 要求手动关闭。监听全部输出与指定设备模式都 SHALL 提示；监听全部输出时使用横幅。告警解除后 MUST 复位看门狗，允许再次触发。录音 MUST 继续不中断。遥测 SHALL 携带 sysFollow，电平表旁静音徽标仅指定设备模式显示。

| 状态 | 判据 | 编码 |
|---|---|---|
| 无数据 | 连续 20 s 包数不增长 | RECORDER_SYSTEM_NO_PACKETS |
| 只交付静音包 | 包数增长但 20 s 内非静音帧数为 0 | RECORDER_SYSTEM_SILENT |
| 指定端点无会话 | 仅指定设备模式，端点会话数为 0 且持续 20 s | RECORDER_SYSTEM_ENDPOINT_UNUSED |
| 安静但正常 | 已出现过非静音帧 | 不告警 |

包流存在 MUST NOT 被视为健康的充分条件；只交付静音包时仍须告警。

#### Scenario: 会议静默时提示但不打断
- **WHEN** 监听全部输出时所有端点连续 20 s 没有输出音频
- **THEN** 会中 SHALL 显示短句告警，录音 SHALL 继续不中断

#### Scenario: 声音恢复后自动解除
- **WHEN** 系统静音告警存在且系统重新有声音
- **THEN** 告警 SHALL 自动消失并复位看门狗；MUST NOT 需要手动关闭

#### Scenario: 再次静默可再次提示
- **WHEN** 告警解除后系统再次连续 20 s 无声
- **THEN** SHALL 再次显示短句告警

#### Scenario: 录错设备被及时发现（仅指定设备）
- **WHEN** 指定的端点 20 s 无包，麦克风轨正常
- **THEN** 会中 SHALL 显示 RECORDER_SYSTEM_NO_PACKETS，录音 SHALL 继续不中断

#### Scenario: 指定设备连续静音
- **WHEN** 指定端点连续 20 s 只交付静音包
- **THEN** MUST 触发 RECORDER_SYSTEM_SILENT 并说明端点已连上但读不到声音

#### Scenario: 指定端点无会话
- **WHEN** 仅指定设备模式下端点连续 20 s 没有活跃音频会话
- **THEN** SHALL 触发 RECORDER_SYSTEM_ENDPOINT_UNUSED，建议改回「自动」

#### Scenario: 安静但正常
- **WHEN** 端点曾出现过非静音帧
- **THEN** SHALL NOT 触发 SILENT 类告警
### Requirement: 设备电平测试
宿主 SHALL 提供 RPC `audio_test`，按传入（草稿）设备选择打开与真实录音**相同的端点集合**，
采集有界时长（默认 4 s，钳制 0.5–15 s）的真实 RMS 电平；测试 SHALL NOT 写入任何文件、SHALL NOT 占用 .recorder-lock。
录音进行中 SHALL 拒绝测试。监听全部输出时结果 SHALL 携带被监听端点名称清单。

#### Scenario: 测试通过
- **WHEN** 用户在测试期间对着麦克风说话并播放一段声音
- **THEN** 返回的 telemetry SHALL 包含 micRms 与 sysRms，≥ -55 dB 判定为"有声音"

#### Scenario: 录音中请求测试
- **WHEN** 存在进行中的录音（activeId）时调用 audio_test
- **THEN** SHALL 返回用户可读错误"正在录音中，无法测试设备"，不启动探测进程

#### Scenario: 测试与录音走同一路径
- **WHEN** 未指定系统声音设备并运行系统声音测试
- **THEN** 结果 SHALL 携带 `open.sysFollow = true` 与 `open.sysFollowedNames`（被监听端点名称），
  该清单 SHALL 与随后一次录音实际监听的端点一致

#### Scenario: 探测发现回退
- **WHEN** 探测打开的设备发生回退
- **THEN** 结果 SHALL 携带 open.micFallback / open.sysFallback，客户端 SHALL 明示提示

### Requirement: 进程级采集可复盘
录音元数据 MUST 记录系统轨实际使用的采集模式；进程级回环降级时 MUST 记录为监听全部输出。

#### Scenario: 查询进程级录音的目标进程
- **WHEN** 用户查看一次成功的 process 模式录音的元数据
- **THEN** MUST 能读到 processPid、processName 及采集模式标识 mode:"process"

#### Scenario: 进程级降级后的元数据
- **WHEN** process 模式激活失败并降级
- **THEN** 元数据 SHALL 记录 `captureMode:"all-outputs"`，MUST NOT 出现 processPid
