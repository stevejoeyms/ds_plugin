# Tasks — split-per-track-device-test

## 1. 设计

- [x] 1.1 拆分只发生在呈现层，`audio_test` 宿主契约不变
- [x] 1.2 `test` 状态按音轨分别保存（mic / sys 各自 seq）
- [x] 1.3 结果条按音轨着色，单轨失败不染色另一轨

## 2. 实施

- [x] 2.1 麦克风卡片内嵌「测试麦克风（4 秒）」按钮 + 结果条 + 电平
- [x] 2.2 系统声音卡片内嵌「测试系统声音（6 秒）」按钮 + 内置测试音开关
- [x] 2.3 删除独立「设备测试」卡片
- [x] 2.4 `runTrack('mic'|'sys')`：按音轨传 `playTestTone` 与时长，独立 seq
- [x] 2.5 测试互斥：任一轨在测时另一轨按钮禁用

## 3. 验证

> 说明：本机 GUI 的浏览器会话签名 cookie 在重启后无法再自签（401），因此 3.2 / 3.3 以宿主侧真实探测
> （插件自身 `recorder.js`，真实 WASAPI 端点）为验收证据；UI 侧结论由渲染树结构与服务器产物校验（两张卡片各 1 个按钮）。


- [x] 3.1 `node --check` + 插件单测全绿（22/22）
- [x] 3.2 宿主侧实测：`probeWithTestTone` 单独跑系统轨，`sysRms = 0.3919`（≈ -8 dB）、`testTone.played = true`，判定为有声音
- [x] 3.3 宿主侧实测：`probeAudioDevices` 单独跑麦克风轨（2 s）时 `sysRms = 0`，两轨判定互不影响

## 4. 归档

- [x] 4.1 规格增量合入 `specs/audio-capture/spec.md`（并改写原「设备测试面板交互」「设备测试内置提示音」中指向合测按钮的场景）
- [x] 4.2 变更目录移入 `changes/archive/`
