# Design — follow-all-outputs

## 目标与边界

- 目标：会议期间**无论对方声音从哪台播放设备出来**，系统轨都能录到；设备插拔、切换默认设备不需要用户干预。
- 非目标：分设备多轨输出（会议目录里系统轨仍是单文件 `system-playback.wav`）；进程级回环的修复。

## 方案：一路"合成流" `OutputFollow`

`WindowsRecorder.cs` 新增 `IStream` 抽象（`Target / Drain / Start / Stop / TakeRms / RefreshSessions / MarkLost / TryReopen …`），
系统轨不再直接持有 `Track`，而是持有一个 `IStream`：

```
Track（单端点，原有） ──TrackStream 适配──┐
                                          ├─► IStream playback ─► Wave(system-playback.wav)
OutputFollow（多端点混流，新增）──────────┘
```

`OutputFollow` 内部对每个活动渲染端点各开一路 loopback `Track`（上限 `MaxOutputs = 8`），
所有输出重采样到同一格式（`Format.Cap(source)`），按 **WASAPI QPC 时间戳（100 ns tick，与 `Now()` 同源）**
对齐后逐块求和写入一条时间轴。

### 关键决策

| 决策 | 选择 | 理由 / 被否方案 |
|---|---|---|
| 合并方式 | **求和**到一条时间轴 | 否方案①"主设备 + 影子设备，无信号时切换"：空闲端点不产生任何数据包，影子端点听不到别处的声音，切换无从判断（见 archive `fix-system-audio-endpoint-following/HANDOFF.md`）。否方案②"多轨分别存"：产物格式变更，转写链路与播放器都要改 |
| 时间轴 | QPC 对齐 + `SnapFrames = 8` 吸附 | 同一输出的连续包按帧吸附，避免逐包取整造成漂移 |
| 延迟 | 固定拖尾 **120 ms**（`Grid(Now()) − rate×12/100`） | 等最慢的那路到齐再混，避免先到的输出把时间轴推进过头；暂停/停止时 `Stop()` 把拖尾冲刷落盘，不丢最后半句话 |
| 块大小 | `BlockFrames = 2048` | 一次最多混 2048 帧；头在 `mixed` 之后的输出不限制块长（否则死循环——实现期真实踩到） |
| 求和前清零 | 每块 `Array.Clear` 后再累加 | 否则上一块的残留被重复累加，峰值冲到 4.9（实现期真实踩到） |
| 端点顺序 | 控制台默认 → 通信默认 → 其余 | 超过 8 路时优先保留最可能的端点；`DeviceId/DeviceName` 报告第 0 路，兼容旧元数据字段 |
| 热插拔 | `DeviceWatcher` 上报 `renderTopology` → `Rescan()`；单路 `markLost` → 退避重开 | 开会中途插耳机：新端点出现即纳入；拔掉：该路静默，不拖垮其余 |
| 指定设备失效 | 严格模式 `Track(strict)` 激活失败 → `OutputFollow` + `RECORDER_DEVICE_FALLBACK` | 旧实现回退到控制台默认设备，等于回到押注单端点的老问题 |
| 进程级模式 | 激活失败（`RecorderFault` / `COMException`）→ `OutputFollow` + `RECORDER_PROCESS_UNSUPPORTED` | 本机 Windows 26300 返回 `0x80070057`；录音不得因旧模式失败 |
| 静音告警 | follow 模式下抑制 `ENDPOINT_UNUSED`；全静音沿用 `RECORDER_SYSTEM_SILENT` | 单个端点没有会话是常态，不该告警；"所有被监听的设备都没有输出"才告警 |
| 移除告警 | `RECORDER_PROCESS_UNSUPPORTED` 取代 `RECORDER_SYSTEM_ENDPOINT_SWITCH` | 不再有"切换端点"事件 |

## 探测（`audio_test`）

`Probe` 与录音用同一解析：无 pin → `OutputFollow`。`probe-open` 事件新增 `sysFollow: true` 与
`sysFollowedNames: [...]`，`sysEndpointName` 置空；因此**测试通过 = 录音能录到**，
结果行直接告诉用户"已监听 N 个输出：…"。

## 元数据

follow 模式写 `"captureMode":"all-outputs","outputs":[{id,name,…}]`；单端点模式保持既有
`endpointId/endpointName`；进程模式成功时保持 `processPid/processName/mode:"process"`。

## 风险与缓解

- **多路同时出同一声音 → 求和后幅度翻倍**：实测两路叠加峰值 0.42（< 1.0，不削波）。若未来出现削波，
  在 `Mix` 加软限幅即可，不影响时间轴。
- **CPU**：每路一个解码线程；常见机器同时活动的渲染端点 ≤ 3。
- **首包延迟**：拖尾 120 ms 对会议记录不可感知。

## 验证方式

真机驱动脚本按场景播放已知音并读回 `system-playback.wav.partial` 的 RMS/峰值：
follow-default 与单 `Track` 参考采集一致；非默认端点出声可录到；双端点叠加；停止/暂停保留拖尾；
pin 语义不变；失效 pin 回退；进程模式回退后仍可录。
