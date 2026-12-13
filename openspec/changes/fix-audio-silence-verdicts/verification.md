# 验证记录：fix-audio-silence-verdicts（2026-12-13，Windows 真机）

> 环境：DSH Portable 1.1.0-rc.10 / DSH 0.3.0-rc.1 / Windows 10 / 双输出（Realtek + ToDesk Virtual Audio）
> 分支：`review/audio-verdicts`；装车位置：`~/.dsh/profiles/desktop/node_modules/dsh-meeting-workspace`

## 一、设备测试：修复前的错误结论

设置页对「系统声音（对方声音）」测试，提示音确实响了，界面报「未检测到声音」。探针 4 s，每 300 ms 一格遥测，
提示音 1.8 s 且约在第 1 s 才开始响：

| 窗口序号 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| sysRms | 0 | 0 | 0 | .118 | .145 | .107 | .050 | .024 | .011 | .007 | 0 |

旧判据只看第 11 格：`0 < 10^(-55/20) = 0.00178` → `heard=false`。`testTone.played=true` 且
`matchesCapture=true`（只比对 endpoint id），于是「提示音没进采集设备」这条分支也被绕过。

## 二、修复后

| 项目 | 结果 |
| --- | --- |
| 整段峰值 `telemetry.sysRms` | 0.1446 / 0.1417 / 0.1326（三次独立探针） |
| 判定 | `heard=true` → 标题「系统声音正常」 |
| 跟随输出 | Realtek(R) Audio、ToDesk Virtual Audio |
| 用户在 GUI 复测 | 绿（2026-12-13 23:10） |

## 三、录音侧：判据先失效、再修正

第一版用原生已有的 `sysSilentSince`（有包但全静音才计时）。8 s 真录音、整段没有播放任何声音时，
`sysSilentMs` **恒为 0**：零包场景根本不进入该计时分支，而「钉错设备」正是零包。于是改为「距最后一次
非静音音频的时长」（`sysLastSound`）。

修正后 8 s 真录音，第 5 秒播放一段提示音：

| 采样时刻 | 4 s | 5.5 s | 7.8 s（播放中） | 12.2 s（音停后） |
| --- | --- | --- | --- | --- |
| `sysSilentMs` | 2031 | 4050 | 1020（被重置） | 3044（重新累加） |
| `sysRms` | 0 | 0 | 0.107 | 0 |

`status=stopped`，`warnings=[]`，双轨帧数各 347941，录音正常收尾。

## 四、单测与一致性

- `node run-tests.mjs` → **49/49 通过**（改完 `recorder.js`、`client.js`、`WindowsRecorder.cs` 后各跑一次）。
- 装车副本与仓库逐字节一致：`recorder.js` / `client.js` / `WindowsRecorder.cs` 的 sha256 前缀分别是
  `e1f4a2b2d7f8` / `052259300300` / `5eb7e4d3d2f4`。
- 原生改动通过探针路径的 `Add-Type` 全量编译校验（每次改完必跑，编译失败会直接报错）。

## 五、复现方式

```powershell
# 判定链路（播放一次内置提示音，约 5 s，不写盘）
node scripts\verify-audio-verdict.mjs probe

# 录音链路（真实双轨录音；会录到麦克风，WAV 留在指定目录）
node scripts\verify-audio-verdict.mjs record --yes-record %TEMP%\av-verify 8
```

## 六、结论

测试页与录音界面的安静判定现在都基于跨窗口证据；悬浮窗没有判定，20 s 录音告警本来就是持续时长判据，
三类表面口径一致。剩下的是打包与合入流程（见 `tasks.md` 待办）。

## 0.3.2 合并复核（macOS arm64）

复核发现告警解除时先改写 sysLastNonSilent，可能漏掉唯一的恢复包。现先更新计时再解除告警并向界面发布同轮遥测。PowerShell 7 的 recorder.ps1 -CompileOnly 编译通过。node --test package/native/audio-verdict.test.js 两项通过，覆盖上表 11 窗回放、独立峰值、无数据、旧遥测、暂停、跟随输出、10 秒与 25 秒边界和声音恢复。未传 --yes-record 时验证脚本退出 2。此处未用 Windows 音频设备，前述手补版本的真机记录仅作基线。
