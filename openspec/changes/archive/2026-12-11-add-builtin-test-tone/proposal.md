# add-builtin-test-tone — 设备测试内置提示音

## Why

设备测试只报「系统声音未检测到声音（请播放音乐/视频再测）」，把验证成本推给了用户：
要测系统声音采集，用户得先自己去找一段音乐或视频，还不知道该不该从当前输出设备出声。
Teams 等会议软件的设备测试会自带一段提示音 —— 用户点一下就知道系统声音有没有被采到。

## What Changes

- `native` 之外新增纯 JS 合成：`recorder.js` 提供 `testToneWave()` 生成 48 kHz / 16-bit 立体声
  提示音 WAV（上行分解和弦 + 低音脉冲，约 6 秒循环），不依赖 ffmpeg、不打包二进制资源。
- 新增 `probeWithTestTone()`：边播放提示音边做原有的 WASAPI 电平探测，探测结束删除临时 WAV；
  播放失败降级为 `RECORDER_TONE_FAILED` 警告，探测结果照常返回。
- `audio_test` 增加 `playTestTone` 参数；开启时默认时长 6000 ms（覆盖提示音），关闭时保持 4000 ms。
- 设置页「设备测试」新增「播放内置测试音」勾选框（默认开），按钮文案随状态切换为
  「测试设备（播放测试音）」。

## Impact

- 代码：`package/recorder.js`、`package/service.js`、`package/recorder-errors.js`、`package/client.js`。
- 规格：`audio-capture` 新增「设备测试内置提示音」需求。
- 不改变：声明的采集端点、-55 dB 判定、录音中拒绝测试、不写会议目录（临时 WAV 只落在系统临时目录并即时删除）。
