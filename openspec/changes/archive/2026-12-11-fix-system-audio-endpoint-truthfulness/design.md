# Design — fix-system-audio-endpoint-truthfulness

## 决策 1：测试音改由宿主 WASAPI 渲染到目标端点

`SoundPlayer` 无法选端点，必须换实现。采用与采集同一套 C# 基建（`native/WindowsRecorder.cs`）：

- 新增 `-PlayTone <endpointId> <wavPath>` 运行模式：`IMMDeviceEnumerator.GetDevice(id)` → `IAudioClient`
  （**eRender**）→ `Initialize(SHARED, 0, ...)` → `IAudioRenderClient` 写入 16-bit stereo PCM。
- 端点不存在/激活失败时**不静默改播默认设备**：直接失败并返回 `RECORDER_TONE_FAILED`，
  由测试结果把「提示音没到达目标端点」如实呈现。
- 端点混音格式与测试音格式不同时，用现有的 `Resampler` 类做一次转换（该类已支持任意 PCM/Float 转换）。

## 决策 2：探测握手，不再用固定 600 ms

`probeWithTestTone` 目前固定等待 600 ms 就播放（`recorder.js:330`），而 PowerShell+`Add-Type` 冷启动
常需 1.5 s 以上，提示音可能在探测开始前就播完。改为：**收到 `event probe-open` 后再播放**，
上限 3 s 后降级（仍播放，但结果里标注 `toneStartedBeforeProbe` 不假绿——播放失败/超时都会体现为听不到）。

## 决策 3：自检字段

`probe-open` 扩展为：

```json
{"type":"probe-open","micFallback":false,"sysFallback":false,"commEndpointDiffers":false,
 "sysEndpointId":"{0.0.0...}","sysEndpointName":"Headset Earphone (Jabra EVOLVE 20 MS)",
 "sysIsComm":true,"sysSameAsConsole":true,"sysSessionCount":1}
```

会话数通过 `IAudioSessionManager2` 获取（`TeamsDetector.cs` 已有等价 COM 声明可复用）。

## 决策 4：系统轨静音四态

| 状态 | 判据 | 码 |
|---|---|---|
| 无包 | 20 s 包数不增长 | `RECORDER_SYSTEM_NO_PACKETS`（新增，沿用原"无包"语义） |
| 全静音包 | 包数增长但 `silentFrames == capturedFrames` 且 ≥20 s | `RECORDER_SYSTEM_SILENT`（改判据） |
| 端点无会话 | 采集端点上 0 个活跃会话且已 ≥20 s | `RECORDER_SYSTEM_ENDPOINT_UNUSED`（新增） |
| 安静正常 | 至少一个非静音帧 | 不告警 |

三种码互斥，同一时刻只报最具体的一条；「安静正常」沿用现有规格场景，不受影响。

## 决策 5：事后可追溯

停止录音时把 `{ sysEndpointId, sysEndpointName, usedFallback, silentRatio }` 写入会议记录（可选字段），
小窗与纪要详情可显示"本次录制的是 X 设备"。

## 风险与取舍

- 端点级 loopback **无法**读被 RAW/独占方式占用的会话（需要进程级回环 `AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK`，
  Win10 2004+）。本次**不做**进程回环，只做"不假绿 + 明确告知"，把该能力留作后续独立变更。
- 为 16 kHz 通话口径端点增加 `AUTOCONVERTPCM` 重试：仅在首次 `Initialize` 失败时尝试一次，
  不改变默认路径行为。
