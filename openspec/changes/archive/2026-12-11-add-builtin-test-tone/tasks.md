# Tasks — add-builtin-test-tone

## 1. 设计

- [x] 1.1 决定本地合成提示音（不打包音频资源、不依赖 ffmpeg）
- [x] 1.2 决定边播放边探测、临时文件落在系统临时目录并在结束后删除

## 2. 实施

- [x] 2.1 `recorder.js`：`testToneWave()` 合成 48 kHz / 16-bit 立体声提示音
- [x] 2.2 `recorder.js`：`probeWithTestTone()` 播放 + 探测 + 清理
- [x] 2.3 `service.js`：`audio_test` 支持 `playTestTone`，默认时长 6000 ms
- [x] 2.4 `recorder-errors.js`：新增 `RECORDER_TONE_FAILED` 可操作文案
- [x] 2.5 `client.js`：勾选框 + 按钮/提示文案随状态切换，带上 `playTestTone`

## 3. 验证

- [x] 3.1 提示音 WAV 生成正确（RIFF / 2ch / 48000 Hz）
- [x] 3.2 真实播放验证：`SoundPlayer.PlaySync()` 播放成功
- [x] 3.3 真实探测对比：无提示音 sysRms = 0；带提示音 sysRms = 0.4074（≥ -55 dB 判定线）
- [x] 3.4 插件单测 22/22 通过
- [x] 3.5 热重载后（0.2.14）在运行中的 GUI 实测：勾选内置测试音点测试，结果条显示「系统声音有声音 ✓」，电平表 -8 dB

## 4. 归档

- [x] 4.1 规格增量合入 `specs/audio-capture/spec.md`
- [x] 4.2 变更目录移入 `changes/archive/`
