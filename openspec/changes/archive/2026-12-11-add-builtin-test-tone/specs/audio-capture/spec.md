## ADDED Requirements

### Requirement: 设备测试内置提示音
设置页设备测试 SHALL 能播放一段内置提示音，使系统声音采集可在不依赖外部播放器的情况下被验证。
提示音 MUST 由客户端/宿主本地合成，不依赖网络、外部媒体文件或额外二进制；音频文件 MUST 写入系统临时目录
并在探测结束后删除，MUST NOT 写入会议目录或污染录音产物。

提示音播放失败时，系统 MUST 降级为可操作警告（`RECORDER_TONE_FAILED`）并照常返回电平探测结果，
MUST NOT 让整个测试失败。

#### Scenario: 内置提示音驱动系统声音判定
- **WHEN** 用户勾选「播放内置测试音」并点击「测试设备（播放测试音）」
- **THEN** 宿主 SHALL 同时播放提示音与采集所选端点，结束后返回 `testTone.played = true` 的探测结果，
  系统声音电平 ≥ -55 dB 时结果条 SHALL 显示「系统声音有声音 ✓」

#### Scenario: 关闭提示音回到手动验证
- **WHEN** 用户取消勾选「播放内置测试音」并点击测试
- **THEN** 客户端 SHALL 以 `playTestTone = false`、`durationMs = 4000` 调用 `audio_test`，
  不播放任何声音，并提示用户自行播放音频

#### Scenario: 提示音无法播放时不误判为测试失败
- **WHEN** 系统静音或播放设备被占用导致提示音未播出
- **THEN** 探测 SHALL 仍返回 `telemetry`，并附带 `RECORDER_TONE_FAILED` 警告，
  用户看到的是「检查音量/静音」的可操作提示而不是崩溃或空白结果
