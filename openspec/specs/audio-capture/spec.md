# audio-capture — 录音设备选择与系统声音采集

## Purpose
定义双轨录音设备选择、系统声音多输出跟随与单设备采集策略、按音轨电平测试、断线重连、异常恢复与静音看门狗契约。

## Requirements

### Requirement: 录音设备选择
系统 SHALL 允许用户在会议助手设置中为麦克风轨与系统声音轨分别选择采集端点；未指定时 SHALL 跟随 Windows 默认设备。设备选择 SHALL 只影响后续开始的录音，不得打断进行中的录音。

#### Scenario: 手动指定系统声音设备
- **WHEN** 用户在设置中把系统声音设备指定为某个活动渲染端点并保存，随后开始录音
- **THEN** 系统声音轨 SHALL 对该端点做 WASAPI loopback 采集，checkpoint 记录实际端点格式

#### Scenario: 指定设备已失效
- **WHEN** 已保存的设备 ID 在开始录音时不存在或无法激活
- **THEN** 录音器 SHALL 自动回退到控制台默认设备继续录制，并发出 RECORDER_DEVICE_FALLBACK 用户级警告，checkpoint 标记 usedFallback=true

#### Scenario: 旧设置兼容
- **WHEN** settings.json 不含任何设备字段（0.2.8 及更早）
- **THEN** 行为 SHALL 与旧版一致：双轨均跟随控制台默认设备

### Requirement: 系统声音采集策略
系统 SHALL 提供三种系统声音采集策略：`default`（跟随默认播放设备）、`auto-comm`（跟随默认通信设备）、`process`（进程级回环，自动锁定会议软件进程）。
端点模式解析优先级 SHALL 为：显式设备指定 > auto-comm > 控制台默认。
进程级模式 SHALL 调用 ActivateAudioInterfaceAsync 以 PROCESS_LOOPBACK 激活目标进程音频客户端，handler MUST 实现 IAgileObject。
目标进程优先级：MEETING_RECORDER_PROCESS_PID 环境变量 > 自动检测会议进程名清单。未找到会议进程 SHALL 抛出 RECORDER_NO_DEVICE。
进程级回环仅捕获激活后新创建的音频流；UI SHALL 提示该限制。bufferDuration MUST 为 200ms；playback Track MUST 在 mic Track 之前创建。

#### Scenario: 蓝牙耳机通话场景
- **WHEN** 默认通信播放设备（耳机）与默认控制台播放设备（扬声器）不同，且策略为 auto-comm、无手动指定
- **THEN** 系统声音轨 SHALL 采集默认通信设备，从而录到会议软件的通话声音

#### Scenario: 通信设备不可用
- **WHEN** 策略为 auto-comm 但通信端点激活失败
- **THEN** SHALL 回退到控制台默认设备并发出 RECORDER_DEVICE_FALLBACK 警告

#### Scenario: 进程级采集正常捕获会议音频
- **WHEN** 用户选择「进程级采集」策略并在 Teams 通话开始前启动录音
- **THEN** 系统轨 SHALL 包含对方语音，telemetry sysRms SHALL 持续非零

#### Scenario: 无会议进程运行时拒绝录音
- **WHEN** 用户选择「进程级采集」但没有任何已知会议软件在运行
- **THEN** 录音器 SHALL 立即报错 RECORDER_NO_DEVICE，MUST NOT 创建空录音文件

#### Scenario: 通话已在进行时启动录音
- **WHEN** 用户在 Teams 通话进行中才启动进程级录音
- **THEN** 系统轨 SHALL 仅包含启动后新产生的音频流；UI SHALL 已提前提示该限制

### Requirement: 设备枚举
宿主 SHALL 提供只读 RPC `audio_devices`，返回活动渲染/采集端点列表（id+名称）及控制台/通信默认端点 ID；枚举 SHALL 有界（≤15 s）且不打开任何采集流。

#### Scenario: 设置页读取设备清单
- **WHEN** 用户打开设置页「录音设备」标签
- **THEN** 客户端 SHALL 展示设备下拉，并标注哪个是默认播放设备、哪个是默认通信设备；两者不同时 SHALL 显示差异提示

#### Scenario: 枚举超时
- **WHEN** 枚举进程超过时限未返回
- **THEN** 宿主 SHALL 终止该进程并返回结构化 RECORDER_TIMEOUT 错误，不泄漏路径

### Requirement: 设备电平测试
宿主 SHALL 提供 RPC `audio_test`，按传入（草稿）设备选择打开与真实录音相同的端点，采集有界时长（默认 4 s，钳制 0.5–15 s）的真实 RMS 电平；测试 SHALL NOT 写入任何文件、SHALL NOT 占用 .recorder-lock。录音进行中 SHALL 拒绝测试。

#### Scenario: 测试通过
- **WHEN** 用户在测试期间对着麦克风说话并播放一段声音
- **THEN** 返回的 telemetry SHALL 包含 micRms 与 sysRms，客户端以电平表与 dB 值呈现，≥-55 dB 判定为"有声音"

#### Scenario: 录音中请求测试
- **WHEN** 存在进行中的录音（activeId）时调用 audio_test
- **THEN** SHALL 返回用户可读错误"正在录音中，无法测试设备"，不启动探测进程

#### Scenario: 探测发现回退
- **WHEN** 探测打开的设备发生回退或通信端点差异
- **THEN** 结果 SHALL 携带 open.micFallback / open.sysFallback / open.commEndpointDiffers，客户端 SHALL 明示提示

### Requirement: 系统静音主动告警
系统声音轨 MUST 基于滑动窗口（排除暂停时长）区分静音状态并给出短句、单行告警；监听全部输出模式下安静会议 MUST NOT 每 20 s 自动弹窗打断，仅指定设备模式或确认系统持续交付无效静音包时触发告警；声音恢复（观察到新增非静音帧）后 MUST 自动解除并复位看门狗，允许再次触发。

#### Scenario: 持续交付静音包 20 秒触发告警
- **WHEN** 系统轨连续 20 s 收到包但新增非静音帧数为 0（非暂停期间）
- **THEN** 看门狗 SHALL 触发 `RECORDER_SYSTEM_SILENT`，不会因静音帧计数器递增而清零计时

#### Scenario: 声音恢复后解除并可再次触发
- **WHEN** 静音告警存在后观察到新增非静音帧，随后再次连续 20 s 无声
- **THEN** 告警 SHALL 在恢复时自动解除（发送 `system-sound-resumed`），并在再次静默 20 s 后重新触发

#### Scenario: 暂停期间不计入静音窗口
- **WHEN** 录音暂停 30 s 后恢复
- **THEN** 暂停期间 SHALL NOT 计入 20 s 静音判定窗口

#### Scenario: 录错设备被及时发现（仅指定设备）
- **WHEN** 指定的端点 20 s 无包，麦克风轨正常
- **THEN** 会中 SHALL 显示 RECORDER_SYSTEM_NO_PACKETS，录音 SHALL 继续不中断

#### Scenario: 指定设备连续静音
- **WHEN** 指定端点连续 20 s 只交付静音包
- **THEN** MUST 触发 RECORDER_SYSTEM_SILENT 并说明端点已连上但读不到声音

#### Scenario: 指定端点无会话
- **WHEN** 仅指定设备模式下端点连续 20 s 没有活跃音频会话
- **THEN** SHALL 触发 RECORDER_SYSTEM_ENDPOINT_UNUSED，建议改回「自动」

#### Scenario: 会议静默时提示但不打断
- **WHEN** 监听全部输出时所有端点连续 20 s 没有输出音频
- **THEN** 安静会议 SHALL NOT 自动弹出打扰提示，录音 SHALL 继续不中断

#### Scenario: 声音恢复后自动解除
- **WHEN** 系统静音告警存在且观察到新增非静音帧
- **THEN** 告警 SHALL 自动消失并复位看门狗；MUST NOT 需要手动关闭

#### Scenario: 再次静默可再次提示
- **WHEN** 告警解除后系统再次连续 20 s 持续交付静音包
- **THEN** SHALL 再次显示短句告警

#### Scenario: 安静但正常
- **WHEN** 端点曾出现过非静音帧
- **THEN** SHALL NOT 触发 SILENT 类告警

### Requirement: 设备配置持久化与校验
settings SHALL 新增 micDeviceId、systemDeviceId（WASAPI 端点 ID 格式严格校验，空串=跟随默认）与 systemCapturePolicy（default|auto-comm|process）。非法值 SHALL 被拒绝并返回用户可读错误。

#### Scenario: 非法设备 ID
- **WHEN** 保存的设置含不符合 {0.0.x.00000000}.{guid} 形态的设备 ID
- **THEN** SHALL 拒绝保存并提示"录音设备标识无效，请重新选择设备"

### Requirement: 设备测试面板交互
设置页「录音设备」标签 SHALL 以稳定的设备 RPC 引用拉取设备清单：面板挂载后 SHALL 只自动拉取一次，
后续只有用户显式点击「刷新设备列表」才重新拉取；宿主侧任何渲染（含 2.5 s 录音状态轮询）MUST NOT 触发重复拉取。

设备测试 SHALL 有独立的请求中止作用域：用户点击「停止测试」、关闭设置面板或插件卸载时，
客户端 SHALL 中止在途的 `audio_test` 请求，UI MUST NOT 停留在「测试中…」或永久禁用的状态。
设备清单拉取与设备测试 SHALL 串行：探测进行中禁用刷新，刷新进行中禁用测试。

#### Scenario: 面板静置不产生请求风暴
- **WHEN** 用户停留在「录音设备」标签 20 s，期间没有任何操作
- **THEN** 客户端 SHALL NOT 发出任何新的 `audio_devices` 或 `audio_test` 请求，设备下拉与按钮状态 MUST NOT 抖动

#### Scenario: 测试进行中可中止
- **WHEN** 用户在设备测试进行中点击「停止测试」或关闭设置面板
- **THEN** 客户端 SHALL 中止在途请求，该音轨卡片内的按钮 SHALL 回到空闲文案且结果条清空，
  且宿主侧探测进程 SHALL 被终止

#### Scenario: 测试正常完成
- **WHEN** 用户在某一音轨卡片内点击其测试按钮并让探测跑满
- **THEN** 按钮 SHALL 在 ~1 s 内显示「停止测试」，探测结束后回到该音轨的空闲文案，
  并在该卡片内显示该音轨的判定（≥ -55 dB 视为有声音）与电平表

### Requirement: 设备测试内置提示音
设置页「系统声音」卡片内的测试 SHALL 能播放一段内置提示音，使系统声音采集可在不依赖外部播放器的情况下被验证。
提示音 MUST 播放到**本次采集实际使用的那个渲染端点**：MUST 由宿主通过 WASAPI 渲染到该端点，
MUST NOT 使用只能播到系统默认设备的播放器。提示音 MUST 由本地合成，不依赖网络或外部媒体文件；
音频文件 MUST 写入系统临时目录并在探测结束后删除，MUST NOT 写入会议目录或污染录音产物。
结果 MUST 报告实际播放端点，供上层判定测试是否有效。

提示音播放失败或未到达采集端点时，系统 MUST 降级为可操作警告（`RECORDER_TONE_FAILED` /
`RECORDER_TONE_ENDPOINT_MISMATCH`）并照常返回电平探测结果，MUST NOT 让整个测试失败。

#### Scenario: 内置提示音驱动系统声音判定
- **WHEN** 用户勾选「测试时播放内置提示音」并点击「系统声音」卡片内的「测试系统声音（6 秒）」
- **THEN** 宿主 SHALL 同时播放提示音与采集所选端点，结束后返回 `testTone.played = true` 与
  `testTone.endpointId`（= `open.sysEndpointId`），系统声音电平 ≥ -55 dB 时结果条 SHALL 显示「系统声音有声音 ✓」

#### Scenario: 提示音播到用户选择的端点
- **WHEN** 用户手动指定了系统声音设备，或策略解析出通信设备，并运行系统声音测试
- **THEN** 提示音 SHALL 只播放到该端点，`testTone.endpointId` SHALL 等于 `open.sysEndpointId`

#### Scenario: 提示音未到达目标端点时不判通过
- **WHEN** 提示音播放到的端点与采集端点不一致
- **THEN** 结果 MUST NOT 被判定为通过，界面 SHALL 明示「测试无效」并给出 `RECORDER_TONE_ENDPOINT_MISMATCH`

#### Scenario: 关闭提示音回到手动验证
- **WHEN** 用户取消勾选「测试时播放内置提示音」并点击「测试系统声音（4 秒）」
- **THEN** 客户端 SHALL 以 `playTestTone = false`、`durationMs = 4000` 调用 `audio_test`，
  不播放任何声音，并提示用户自行播放音频

#### Scenario: 提示音无法播放时不误判为测试失败
- **WHEN** 系统静音或播放设备被占用导致提示音未播出
- **THEN** 探测 SHALL 仍返回 `telemetry`，并附带 `RECORDER_TONE_FAILED` 警告，
  用户看到的是「检查音量/静音」的可操作提示而不是崩溃或空白结果

### Requirement: 按音轨分别测试设备
设置页「录音设备」标签 SHALL 在「麦克风」与「系统声音」两张卡片内各自提供独立的测试按钮，
MUST NOT 再提供两轨合测的入口。每个测试按钮 MUST 只呈现所测音轨的电平与判定，
单轨判定结果 MUST NOT 覆盖或染色另一条音轨的结果。

同一时刻只允许一个音轨探测在途；录音进行中 MUST 拒绝测试。
测试内置提示音默认开启，且其开关 SHALL 位于「系统声音」卡片内。

#### Scenario: 单独测试麦克风
- **WHEN** 用户点击「麦克风」卡片内的「测试麦克风（4 秒）」并对着麦克风说话
- **THEN** 客户端 SHALL 以 `playTestTone = false`、`durationMs = 4000` 调用 `audio_test`，
  并在麦克风卡片内显示麦克风电平与判定（≥ -55 dB 为「有声音 ✓」），系统声音卡片的结果保持不变

#### Scenario: 单独测试系统声音
- **WHEN** 用户点击「系统声音」卡片内的「测试系统声音（6 秒）」且勾选了内置测试音
- **THEN** 宿主 SHALL 播放提示音并采集，客户端 SHALL 只在系统声音卡片内显示系统轨电平与判定，
  且该判定 SHALL NOT 受麦克风轨是否静音影响

#### Scenario: 单轨失败不染色另一轨
- **WHEN** 用户测试系统声音，麦克风轨读到静音而系统轨读到有效电平
- **THEN** 系统声音卡片的结果条 SHALL 显示为通过（ok），麦克风卡片 SHALL 保持其原有结果不变

#### Scenario: 测试互斥
- **WHEN** 某一音轨的测试正在进行中
- **THEN** 另一个音轨的测试按钮 SHALL 处于禁用状态，直到当前测试结束或用户点击「停止」

### Requirement: 系统声音测试结果自检
系统声音测试的结果 MUST 说明"测的是哪个端点、该端点上有没有音频会话"，让用户与支持人员
能够判断这次测试是否真的验证了会议声音所在的通道。
`probe-open` SHALL 携带 `sysEndpointId`、`sysEndpointName`、`sysIsComm`、`sysSessionCount`
四个自检字段。

#### Scenario: 结果条显示端点名称
- **WHEN** 系统声音测试完成
- **THEN** 结果条 SHALL 包含"本次探到的是「端点名」端点的声音"，端点名取自 `audio_test` 返回的 `open.sysEndpointName`

#### Scenario: 端点无会话时给出明确指引
- **WHEN** 测试结束时采集端点上活跃会话数为 0 且未测到声音
- **THEN** 结果条 SHALL 提示该端点当前没有程序在播放，并建议改用「跟随通信设备」

### Requirement: 进程级采集可复盘
录音元数据 MUST 记录系统轨实际使用的采集模式与目标进程信息。

#### Scenario: 查询进程级录音的目标进程
- **WHEN** 用户查看一次 process 策略录音的元数据
- **THEN** MUST 能读到 processPid、processName 及采集模式标识 mode:"process"

#### Scenario: 端点模式录音元数据不变
- **WHEN** 录音使用 default/auto-comm 策略
- **THEN** 元数据 SHALL 保持既有 endpointId/endpointName 字段，MUST NOT 出现 processPid

### Requirement: 进程级采集 UI 引导
设置页 SHALL 在用户选择进程级采集时提供充分的行为说明与操作指引。

#### Scenario: 选择进程级策略时显示限制提示
- **WHEN** 用户将采集策略切换为「进程级采集」
- **THEN** SHALL 立即显示提示："请在开始通话前启动录音；若通话已在进行，需重新加入或等待对方下次发言"

#### Scenario: 进程模式下手动设备选择不干扰
- **WHEN** 策略为 process 且用户 previously 指定了系统声音设备
- **THEN** 采集策略下拉框 SHALL NOT 被禁用，手动设备选择 SHALL 不影响进程级采集行为

#### Scenario: 进程模式测试标注
- **WHEN** 用户在 process 策略下执行系统声音测试
- **THEN** 结果条 SHALL 显示"进程级采集测试"并注明仅捕获测试期间新产生的音频流

### Requirement: 多输出混音与重连幂等保护
`OutputFollow` 混音 SHALL 对静音块跳过采样叠加并清零缓冲区，避免旧声音残留写入静音区间；所有输出丢失后重连时 `Track.Start()` SHALL 保持幂等，MUST NOT 因重复启动抛出 `AUDCLNT_E_NOT_STOPPED` 而丢弃已恢复的系统轨；进入混音时间轴前 SHALL 校验并回退异常 QPC 时间戳。

#### Scenario: 单输出静音不残留历史声音
- **WHEN** 输出 A 有声后转为静音包（无重采样），输出 B 持续播放会议声音
- **THEN** 混音输出 SHALL 仅包含输出 B 的声音，MUST NOT 混入输出 A 的残留样本

#### Scenario: 全输出断开后重连恢复双轨
- **WHEN** 全部播放端点短暂断开后重新接入且处于 `recording`
- **THEN** 每个音频客户端 SHALL 仅启动一次，系统轨 SHALL 恢复采集并发送 `device-switched`

### Requirement: 单轨探测隔离与磁盘自动暂停独立告警
按音轨测试设备时 SHALL 仅打开被测音轨，另一轨无权限或缺失 MUST NOT 导致当前音轨测试失败。磁盘低于 150 MiB 自动暂停时 SHALL 使用独立错误码 `RECORDER_DISK_AUTO_PAUSED`，不得与预警 `RECORDER_DISK_LOW` 共用同一去重键；异常退出后 SHALL 统一尝试恢复已落盘音轨并对零帧轨道给出提示。

#### Scenario: 麦克风无权限时不阻断系统声音测试
- **WHEN** 系统麦克风权限被拒绝，用户点击测试系统声音（`track: 'system'`）
- **THEN** 系统声音测试 SHALL 正常执行并返回真实 `sysRms`

#### Scenario: 磁盘预警后继续下降至自动暂停
- **WHEN** 先触发 `RECORDER_DISK_LOW` 预警且用户收起提示，随后磁盘降至 <150 MiB 触发自动暂停
- **THEN** 系统 SHALL 发出独立的 `RECORDER_DISK_AUTO_PAUSED` 告警，不被既有预警去重吞掉
