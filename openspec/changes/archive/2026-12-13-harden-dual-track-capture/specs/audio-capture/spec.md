# audio-capture Delta

## MODIFIED Requirements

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

## ADDED Requirements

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
