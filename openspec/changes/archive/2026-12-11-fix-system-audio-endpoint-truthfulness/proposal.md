# Proposal — fix-system-audio-endpoint-truthfulness

## Why

用户现场（戴耳机开会）反馈「系统声音录不到对方声音」，但设置页的「测试系统声音」一直显示绿灯。
真机复核发现三个独立缺陷，共同造成"测试通过 ≠ 真实可用"：

1. **测试音不可控**：内置提示音由 `System.Media.SoundPlayer` 播放（`recorder.js:288-295`），
   该 API **没有选择输出设备的参数**，只能播到系统当前默认端。采集端却按「手动指定 / 通信设备策略」选端点。
   两者不一致时，测试结果为假绿；用户换成真实会议音频后立刻失败。
2. **端点为"会交付静音包"的设备时永不告警**：`WindowsRecorder.cs:1126-1130,1316-1327` 的系统轨看门狗只看
   "包数是否增长"，静音包也算存活。WASAPI 在客户端以 RAW / AUTOCONVERT 方式占用端点协商失败时，
   loopback 会持续交付**全静音包**，于是整场录音系统轨全零却没有任何提示。
3. **测试结果不说明"测的到底是哪个端点、有没有会话"**：`probe-open` 只回报三个布尔
   （`WindowsRecorder.cs:1021-1023`），既不含端点 ID/名称，也不含该端点上的音频会话数。
   用户与支持人员都无法判断"测试是否真的验证了会议声音所在的那条管道"。

本机已复现 2 的真机形态：Jabra 耳机端点的混音格式为 16 kHz/单声道（USB 免驱声卡的通话口径），
与现有 48 kHz 回环客户端不同口径；该端点对端回环既可读出真实声音，也可能整段交付静音包。

## What Changes

- **测试音按目标端点播放**（BREAKING for internal contract，非用户可见）：
  提示音改由宿主侧 WASAPI 渲染到**采集用的那一个端点**，并回报实际播放端点；两者不一致时
  测试结果标记为「测试无效」而不是通过。
- **探测结果自带自检信息**：`probe-open` 增加 `sysEndpointId / sysEndpointName / sysIsComm /
  sysSameAsConsole / sysSessionCount`；结果条显示"本次探到的是「XXX」端点的声音"。
- **系统轨静音拆为四态**：端点无包（`RECORDER_SYSTEM_NO_PACKETS`）/ 全静音包（`RECORDER_SYSTEM_SILENT`）/
  端点无会话（`RECORDER_SYSTEM_ENDPOINT_UNUSED`）/ 安静但正常（不告警）。
- 录音结束后持久化"本次实际使用的系统声音端点"，供事后复盘。

## Impact

- 代码：`package/recorder.js`、`package/native/WindowsRecorder.cs`、`package/recorder-errors.js`、
  `package/client.js`、`package/service.js`（如需）、单测 `run-tests.mjs` 登记项。
- 规格：`specs/audio-capture/spec.md` 的「设备测试内置提示音」「系统静音主动告警」两条被改写，
  新增「系统声音测试结果自检」。
- 兼容性：`audio_test` 响应只增字段，不删不改既有字段；`playTestTone` 语义不变。
