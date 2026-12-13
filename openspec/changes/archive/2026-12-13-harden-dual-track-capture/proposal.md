# Change: 加固双轨录音混音、断线重连、静音看门狗与单轨探测隔离

## Why
1. `OutputFollow` 在无重采样路径收到静音包时未清零复用缓冲且 `Mix` 仍执行叠加，双端点并发时会将历史声音残留写入静音区间。
2. 全部渲染端点丢失后重连时，`OutputFollow.Refresh()` 已启动 `Track`，外层 `Capture.reconnect()` 再次调用 `Start()` 触发 `AUDCLNT_E_NOT_STOPPED` 并丢弃刚恢复的系统声轨。
3. `OutputFollow.Offer` 在 `Wave.Receive` 校验之前直接使用原始 QPC 推进混音时间轴，异常驱动时间戳会污染混音与延迟窗口。
4. 静音看门狗存在 `sysSilentSince` 逻辑写反、累计 `OnlySilence` 失明、`system-sound-resumed` 每 20 秒闪烁以及暂停时长计入静音窗口等缺陷；且在监听全部输出模式下频繁弹窗打扰安静会议。
5. 单轨设备测试未隔离另一轨的权限/设备状态；磁盘预警与自动暂停共用告警码导致真正暂停时被去重吞掉；异常退出路径与恢复路径不一致。

## What Changes
- **修复 `WindowsRecorder.cs`**：静音包跳过采样叠加并清零、幂等 `Track.Start()`、进入 `Offer` 前校验并回退 QPC、基于最近 20s 增量与暂停冻结的滑动窗口静音看门狗、`DeviceWatcher` 监听采集端点、单轨 `-ProbeTrack` 探测隔离、区分 `RECORDER_DISK_LOW` 与 `RECORDER_DISK_AUTO_PAUSED`。
- **修复 `recorder.js`、`recorder-errors.js` 与 `service.js`**：统一异常退出后的可恢复音轨挂载、零帧轨道提示、`res.warnings` 合入会议告警、修正 `RECORDER_RIFF_LIMIT` 文案、单轨测试透传 `track`。

## Impact
- 受影响文件：`package/native/WindowsRecorder.cs`、`package/recorder.js`、`package/recorder-errors.js`、`package/service.js`、`package/client.js`（单轨测试传参）、`package/native/recorder-system-audio.test.js`、`package/native/recorder-recovery.test.js`。
