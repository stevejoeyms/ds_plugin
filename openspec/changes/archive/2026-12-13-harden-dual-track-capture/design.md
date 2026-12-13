# Design: 双轨录音混音、重连与看门狗收敛

## 权威归属与不变量
1. **混音静音隔离（`WindowsRecorder.cs` `Track.Drain` / `OutputFollow.Mix`）**
   - `Track.Drain` 收到 `AUDCLNT_BUFFERFLAGS_SILENT` 时无论是否有重采样器均清零输出缓冲；`OutputFollow.Mix` 遇到 `chunk.Silent` 直接跳过采样叠加，仅推进时间轴。
2. **重连幂等性（`Track.Start` / `OutputFollow.TryReopen` / `Capture.reconnect`）**
   - `Track` 维护 `bool started` 状态（`Open`/`Stop`/`Dispose` 维护边界）；`Track.Start()` 若 `started == true` 直接返回 `true`，杜绝二次 `IAudioClient.Start()` 触发 `AUDCLNT_E_NOT_STOPPED`。
   - `Capture.reconnect` 严格依据 `track.Start()` 返回值决定是否清除 `Lost` 并发出 `device-switched`。
3. **时间戳校验前置（`OutputFollow.Offer` / `Wave.Receive`）**
   - 每个 `Output` 在进入 `Offer` 前使用主机时钟对照校验 `(flags & TimestampError) == 0` 与 QPC 合理范围（`> 0`、`<= now + 500ms`、`>= origin - 300ms`），越界则回退主机 `Now()` 并记录统计，且限制单个输出 pending 队列跨度上限，防止异常未来时间戳撑爆缓冲。
4. **滑动窗口静音看门狗与无感分级（`WindowsRecorder.cs` / `recorder.js` / `recorder-errors.js`）**
   - 记录周期增量：`lastPacketAt`、`lastAudibleAt`、`pausedAccumMs`；暂停期间冻结静音计时。
   - 移除 `silentSystemFrames != sysLastSilentFrames` 对 `sysSilentSince` 的反向清零；`system-sound-resumed` 仅在确实观察到新非静音帧后解除。
   - 监听全部输出模式（`sysFollow == "all"`）下，安静会议不主动弹出 20s `NO_PACKETS` 干扰提示，仅在指定单个设备（pinned）或真正静音包异常时告警，且不打断录音。
   - 拆分 `RECORDER_DISK_LOW`（预警）与 `RECORDER_DISK_AUTO_PAUSED`（达到 <150 MiB 自动暂停），修正 `RECORDER_RIFF_LIMIT` 为「接近 4 GiB 上限」。
5. **单轨探测隔离与统一异常恢复（`WindowsRecorder.cs` / `recorder.js` / `service.js`）**
   - `Probe` 支持 `-ProbeTrack mic|system|both`（默认 `both`），单轨测试只打开目标轨，不因另一轨无权限或无设备而失败。
   - 进程异常退出与状态转换失败统一触发 `recoverRecording()` 抢救可用音轨并合入 `warnings`，若某轨 `capturedFrames === 0` 且录制 > 5s 则附加明确空轨提示。
