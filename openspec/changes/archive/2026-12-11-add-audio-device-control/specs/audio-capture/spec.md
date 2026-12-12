## ADDED Requirements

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
系统 SHALL 提供系统声音采集策略 `default`（跟随默认播放设备）与 `auto-comm`（跟随默认通信设备）。解析优先级 SHALL 为：显式设备指定 > auto-comm > 控制台默认。

#### Scenario: 蓝牙耳机通话场景
- **WHEN** 默认通信播放设备（耳机）与默认控制台播放设备（扬声器）不同，且策略为 auto-comm、无手动指定
- **THEN** 系统声音轨 SHALL 采集默认通信设备，从而录到会议软件的通话声音

#### Scenario: 通信设备不可用
- **WHEN** 策略为 auto-comm 但通信端点激活失败
- **THEN** SHALL 回退到控制台默认设备并发出 RECORDER_DEVICE_FALLBACK 警告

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
录音器 SHALL 在连续录音期间监测系统轨包流：持续 20 s 无任何包（含静音包）时发出 RECORDER_SYSTEM_SILENT 用户级警告；收到任何包即重置计时。客户端 SHALL 在会中电平表旁对持续静音的系统轨显示"系统无声"徽标。

#### Scenario: 录错设备被及时发现
- **WHEN** 系统声音轨因端点选错而 20 s 无包，麦克风轨正常
- **THEN** 会中横幅 SHALL 出现 RECORDER_SYSTEM_SILENT 指引（切换策略/手动指定/测试），录音 SHALL 继续而不中断

#### Scenario: 安静但正常的端点
- **WHEN** 系统端点持续交付静音包（房间安静）
- **THEN** SHALL NOT 触发 RECORDER_SYSTEM_SILENT（包流存在即证明端点存活）

### Requirement: 设备配置持久化与校验
settings SHALL 新增 micDeviceId、systemDeviceId（WASAPI 端点 ID 格式严格校验，空串=跟随默认）与 systemCapturePolicy（default|auto-comm）。非法值 SHALL 被拒绝并返回用户可读错误。

#### Scenario: 非法设备 ID
- **WHEN** 保存的设置含不符合 {0.0.x.00000000}.{guid} 形态的设备 ID
- **THEN** SHALL 拒绝保存并提示"录音设备标识无效，请重新选择设备"
