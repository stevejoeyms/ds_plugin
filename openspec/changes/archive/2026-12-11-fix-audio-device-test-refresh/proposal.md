# fix-audio-device-test-refresh — 设备测试面板刷新风暴与卡死

## Why

0.2.11 的「设置 → 录音设备 → 设备测试」在运行中的 DSH 里会出现「鬼畜一直刷新」：面板不停重绘，
点「测试所选设备」后会长时间停在「测试中…」，按钮永久禁用，用户只能关掉设置面板或刷新页面。

真机定位（Playwright 实测 + React fiber 探针）确认了两条独立缺陷：

1. **不稳定 props 触发拉取循环**：`listAudioDevices` / `testAudioDevices` 在 shell 每次渲染时
   重建闭包（内联箭头函数），`AudioDeviceSettings` 的 `useEffect(() => load(), [load])` 因此每次
   shell 渲染都会重新拉取设备清单 → `setInventory` → 重渲染；shell 本身每 2.5 s 被录音状态轮询
   驱动重渲染，形成持续刷新（叠加 React StrictMode 双调用与手动「刷新设备列表」）。
2. **测试请求无法中断**：`test` 状态只有 `{loading}` 与 `{ok}` 两态，且 `audio_test` 的 RPC
   只看插件生命周期信号。请求一旦被丢弃（面板重挂载 / 宿主热重载 / 用户想重测），`setTest` 的
   `seq` 守卫会静默丢弃迟到结果，UI 永远停在「测试中…」，按钮 `disabled` 再也点不动。

## What Changes

- 设备 RPC 回调改为 `useCallback`（以 `rpc` 为唯一依赖），身份稳定，设备清单只在挂载时拉取一次，
  之后仅由「刷新设备列表」显式触发。
- 设备清单拉取与设备测试串行化：探测进行中禁用刷新，刷新进行中禁用测试；迟到的 `audio_devices`
  响应按序号丢弃。
- `audio_test` 增加独立中止作用域：关闭设置面板、点击「停止测试」、插件卸载都会 `abort` 在途探测，
  服务端杀死 recorder 进程并快速返回，不再留下悬挂请求。
- 测试按钮三态明确：`测试所选设备（4 秒）` → 运行中变为 `停止测试` → 结束后回到初始态并显示结果条；
  取消时清空结果条。
- 版本 0.2.13，热重载到运行中的 DSH 并真机验证。

## Impact

- 代码：`package/client.js`（`MeetingWorkspace` 设备 RPC 助手、`Settings` 透传、`AudioDeviceSettings`）。
- 规格：`audio-capture` 新增「设备测试面板交互」需求（见 spec delta）。
- 不改变：`audio_devices` / `audio_test` 的宿主契约（仍不写文件、不占 .recorder-lock、录音中拒绝测试）。
