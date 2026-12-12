# Design — fix-audio-device-test-refresh

## 决策 1：稳定 RPC 引用而非在子组件里存 ref

`listAudioDevices` / `testAudioDevices` 由 shell（`MeetingWorkspace`）注入。它们原本是内联箭头函数，
每次 shell 渲染都产生新引用，而 `AudioDeviceSettings` 用 `useEffect(() => load(), [load])` 挂载拉取，
`load` 依赖 `listDevices` —— 于是 shell 每 2.5 s 的轮询重渲染都会重新拉设备清单。

选择 `useCallback([rpc])` 而不是在子组件用 `ref` 保存回调：`rpc` 本身由 `useCallback([ctx])` 保持稳定，
所以 `useCallback([rpc])` 的身份在整个插件生命周期内不变；这既修复了刷新循环，也让
「挂载拉一次、手动刷新才再拉」这一语义在代码层面可见，而不是靠 ref 兜底隐藏不稳定 props。

## 决策 2：设备测试需要独立中止作用域

`audio_test` 会真实打开 WASAPI 端点并采集 4 s。原先只用 `lifeController`（插件生命周期）作信号，
因此：面板重挂载、宿主热重载、用户重测都不会取消在途请求；而 `runTest` 的 `seq` 守卫会静默丢弃
迟到结果，UI 停在「测试中…」。

改为 `testAudioDevices` 内部维护 `testAbortRef`：每次调用先中止上一次，再新建作用域并把插件生命周期
串进去（`life` abort 时同步 abort）。服务端 `recorder.js` 的 `onAbort` 会 `child.kill()` 并 reject，
探测进程不会残留。同时把按钮改成三态（测试 → 停止测试 → 结果），使中止在 UI 上有明确入口。

## 风险与边界

- 中止是客户端语义：宿主在 probe 期间被强杀时，由 `probeAudioDevices` 的 `durationMs + 20 s` 超时兜底。
- 串行化只影响 UI 触发路径；宿主 `audio_test` 仍拒绝录音中调用，契约不变。
