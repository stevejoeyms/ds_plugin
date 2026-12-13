# fix-audio-silence-verdicts

## Why

2026-12-13 真机复现：设置页对「系统声音」做测试，提示音明明响了，界面却报「未检测到声音」。
根因是判定只取探针**最后一格** 300 ms 遥测：原生 `Track.TakeRms()` 读一次就清零，所以 `probeAudioDevices`
拿到的 `sysRms` 只代表探针尾部；提示音总长 1.8 s，而探针 4 s，尾部早已归零。

同样的毛病在录音界面还有一处：录音中的「系统无声」chip 只看最后一格 1.5 s 电平，会议里正常停顿就会闪
一下。两者都是「一个安静窗口 = 没有声音」的误判。

## What Changes

1. `package/recorder.js`：`probeAudioDevices` 累加各窗口峰值，遥测返回整段最大值（判定用峰值）。
2. `package/native/WindowsRecorder.cs`：录音遥测新增 `sysSilentMs` —— 距系统轨最后一次**非静音音频**的毫秒数。
   判据覆盖两种安静：端点上完全没有数据包（没有应用在放音），以及数据包全部被标记为 silent。
3. `package/client.js`：录音中「系统无声」chip 改为 `sysSilentMs >= 10 s` 且录制已超过 25 s 才显示，
   声音回来立即消失；老版本遥测没有该字段时一律不显示（宁可不提示，也不误报）。

## Impact

- 受影响能力：`audio-capture`（设备测试判定、录音静音提示）。
- 不改：悬浮窗（WPF capsule 只有 5 格电平表，没有文字判定，喂的是同一份 `micDb`/`sysDb`）；
  录音侧 20 s 告警（`RECORDER_SYSTEM_NO_PACKETS` / `RECORDER_SYSTEM_SILENT` / `RECORDER_SYSTEM_ENDPOINT_UNUSED`）
  本来就是持续时长 + 累计计数判据，无需改动；转写与纪要链路不涉及。
- 兼容性：`sysSilentMs` 是新增字段，旧宿主/旧客户端互不影响。
- 风险：改动含原生 C#，必须实机验证编译与真录音（见 `tasks.md`、`verification.md`）。
- 提交：`f279195`（测试峰值判定）、`5a4f794`（录音静音判定 + 遥测字段）。
