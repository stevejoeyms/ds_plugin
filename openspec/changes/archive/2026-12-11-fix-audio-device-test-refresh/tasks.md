# Tasks — fix-audio-device-test-refresh

## 1. 定位

- [x] 1.1 在运行中的 GUI 复现：设备测试面板重绘与「测试中…」卡死
- [x] 1.2 React fiber 探针确认 `AudioDeviceSettings` 的 `load` 依赖随 shell 渲染变化（内联闭包）
- [x] 1.3 确认 `audio_test` 无独立中止路径：面板重挂载后 `seq` 守卫丢弃结果且不发取消

## 2. 客户端修复（0.2.13）

- [x] 2.1 `listAudioDevices` / `testAudioDevices` 改为 `useCallback`，身份稳定
- [x] 2.2 `load` 加序号守卫 + `inventoryBusyRef` 串行化，重复请求丢弃迟到响应
- [x] 2.3 `audio_test` 独立 `AbortController` 作用域；关闭设置 / `cancelAudioTest` / 插件卸载均中止
- [x] 2.4 测试按钮三态（测试 → 停止测试 → 结果），运行中禁用刷新，取消清空结果条
- [x] 2.5 `node --check` 通过

## 3. 验证（真机，热重载后）

- [x] 3.1 `pluginManager/setPluginEnabled` off/on 热重载，服务端 bundle 已含 `toggleTest` / `cancelAudioTest`
- [x] 3.2 打开「录音设备」标签静置 20 s：`audio_devices` 请求仅 1 次（修复前为每 2.5 s 一轮）
- [x] 3.3 单次测试：按钮 `测试所选设备` → `停止测试`（~0.9 s 内）→ `测试所选设备`（~5.9 s，含 4 s 采集），结果条正常
- [x] 3.4 运行中点「停止测试」：立即回到初始态，结果条清空，无残留请求
- [x] 3.5 关闭设置面板中止在途探测，无「测试中…」残留

## 4. 回归

- [x] 4.1 插件单测全绿（22/22，run-tests.mjs）

## 5. 归档

- [x] 5.1 规格增量合入 `specs/audio-capture/spec.md`
- [x] 5.2 变更目录移入 `changes/archive/`
