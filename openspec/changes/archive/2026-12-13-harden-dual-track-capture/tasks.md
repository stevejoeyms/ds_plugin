# Tasks: harden-dual-track-capture

- [x] 1. 在 `package/native/WindowsRecorder.cs` 修复静音包缓冲与 `Mix` 跳过、幂等 `Track.Start()`、`OutputFollow.Offer` QPC 校验、滑动窗口静音看门狗、`DeviceWatcher` 采集端监听、`-ProbeTrack` 单轨隔离与 `RECORDER_DISK_AUTO_PAUSED`。
- [x] 2. 在 `package/recorder.js`、`package/recorder-errors.js`、`package/service.js` 与 `package/client.js` 透传单轨探测、拆分磁盘自动暂停告警、修正 `RECORDER_RIFF_LIMIT` 文案、合入 `warnings` 并统一异常退出恢复与零帧轨道提示。
- [x] 3. 扩展 `package/native/recorder-system-audio.test.js` 与 `package/native/recorder-recovery.test.js` 覆盖新增 AC 并跑通 `node run-tests.mjs` 与 `openspec validate harden-dual-track-capture --strict`。
