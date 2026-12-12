## MODIFIED Requirements

### Requirement: 设备测试内置提示音
设置页「系统声音」卡片内的测试 SHALL 能在不依赖外部播放器的情况下验证系统声音采集，
且提示音 MUST 播放到**本次采集实际使用的那个渲染端点**，而不是系统默认端点。
提示音 MUST 由宿主通过 WASAPI 渲染到该端点；MUST NOT 使用只能播到系统默认设备的播放器。
音频文件 MUST 写入系统临时目录并在探测结束后删除，MUST NOT 写入会议目录或污染录音产物。
报告实际播放端点，供上层判定测试是否有效。

提示音播放失败时，系统 MUST 降级为可操作警告（`RECORDER_TONE_FAILED`）并照常返回电平探测结果，
MUST NOT 让整个测试失败。

#### Scenario: 内置提示音驱动系统声音判定
- **WHEN** 用户勾选「测试时播放内置提示音」并点击「系统声音」卡片内的「测试系统声音（6 秒）」
- **THEN** 宿主 SHALL 同时播放提示音与采集所选端点，结束后返回 `testTone.played = true` 与
  `testTone.endpointId`（= 采集端点），系统声音电平 ≥ -55 dB 时系统声音卡片的结果条 SHALL 显示「系统声音有声音 ✓」

#### Scenario: 提示音播到用户选择的端点
- **WHEN** 用户在设置中手动指定了系统声音设备（或策略解析出通信设备），并运行系统声音测试
- **THEN** 提示音 SHALL 只播放到该端点，`testTone.endpointId` SHALL 等于 `open.sysEndpointId`

#### Scenario: 提示音未到达目标端点时不判通过
- **WHEN** 提示音播放到的端点与采集端点不一致，或播放失败
- **THEN** 结果 MUST NOT 被判定为通过，界面 SHALL 明示「测试无效」或「提示音未到达该端点」

#### Scenario: 关闭提示音回到手动验证
- **WHEN** 用户取消勾选「测试时播放内置提示音」并点击「测试系统声音（4 秒）」
- **THEN** 客户端 SHALL 以 `playTestTone = false`、`durationMs = 4000` 调用 `audio_test`，
  不播放任何声音，并提示用户自行播放音频

#### Scenario: 提示音无法播放时不误判为测试失败
- **WHEN** 系统静音或播放设备被占用导致提示音未播出
- **THEN** 探测 SHALL 仍返回 `telemetry`，并附带 `RECORDER_TONE_FAILED` 警告，
  用户看到的是「检查音量/静音」的可操作提示而不是崩溃或空白结果

### Requirement: 系统静音主动告警
系统声音轨 MUST 区分四种状态并给出对应告警，判定互斥：

| 状态 | 判据 | 编码 |
|---|---|---|
| 端点无数据 | 连续 20 s 包数不增长 | `RECORDER_SYSTEM_NO_PACKETS` |
| 端点只交付静音包 | 包数增长但 20 s 内非静音帧数为 0 | `RECORDER_SYSTEM_SILENT` |
| 端点没有音频会话 | 采集端点上活跃会话数为 0 且持续 20 s | `RECORDER_SYSTEM_ENDPOINT_UNUSED` |
| 安静但正常 | 至少 1 个非静音帧 | 不告警 |

会中 SHALL 在电平表旁显示对应徽标；录音 MUST 继续而不中断。

#### Scenario: 录错设备被及时发现
- **WHEN** 系统声音轨因端点选错而 20 s 无包，麦克风轨正常
- **THEN** 会中横幅 SHALL 出现 `RECORDER_SYSTEM_NO_PACKETS` 指引（切换策略/手动指定/测试），录音 SHALL 继续而不中断

#### Scenario: 端点交付静音包但确有音频在播
- **WHEN** 采集端点持续交付静音包且 20 s 内非静音帧数为 0
- **THEN** MUST 触发 `RECORDER_SYSTEM_SILENT`，并在文案中说明"端点已连上但读不到声音"，
  MUST NOT 因"包仍在增长"而视为正常

#### Scenario: 端点没有被任何程序使用
- **WHEN** 采集端点上连续 20 s 没有任何活跃音频会话
- **THEN** MUST 触发 `RECORDER_SYSTEM_ENDPOINT_UNUSED`，并建议切换到会议软件实际使用的输出设备

#### Scenario: 安静但正常的端点
- **WHEN** 系统端点持续交付静音包，但 20 s 内出现过非静音帧（房间安静/无人说话）
- **THEN** SHALL NOT 触发任何系统静音告警

### Requirement: 设备测试面板交互
测试入口 SHALL 按音轨分布在各自卡片内（见「按音轨分别测试设备」），其余交互约束保持不变。

#### Scenario: 面板静置不产生请求风暴
- **WHEN** 用户停留在「录音设备」标签 20 s，期间没有任何操作
- **THEN** 客户端 SHALL NOT 发出任何新的 `audio_devices` 或 `audio_test` 请求，设备下拉与按钮状态 MUST NOT 抖动

#### Scenario: 测试进行中可中止
- **WHEN** 用户在某一音轨测试进行中再次点击按钮或关闭设置面板
- **THEN** 客户端 SHALL 中止在途请求，该音轨卡片内的按钮 SHALL 回到空闲文案且结果条清空，
  且宿主侧探测进程 SHALL 被终止

## ADDED Requirements

### Requirement: 系统声音测试结果自检
系统声音测试的结果 MUST 说明"测的是哪个端点、该端点上有没有音频会话"，让用户与支持人员
能够判断这次测试是否真的验证了会议声音所在的通道。

#### Scenario: 结果条显示端点名称
- **WHEN** 系统声音测试完成
- **THEN** 结果条 SHALL 包含"本次探到的是「端点名」端点的声音"，端点名取自 `audio_test` 返回的 `open.sysEndpointName`

#### Scenario: 端点无会话时给出明确指引
- **WHEN** 测试结束时采集端点上活跃会话数为 0 且未测到声音
- **THEN** 结果条 SHALL 提示该端点当前没有程序在播放，并建议切换为「跟随通信设备」
