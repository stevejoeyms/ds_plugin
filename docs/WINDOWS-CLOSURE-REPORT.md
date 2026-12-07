# Windows 侧剩余开发与闭环报告（2026-12-07）

> 基线：`feat/openspec-uiux-mvp` @ `c91e7b1`（含 `docs/WINDOWS-REMAINING-TECH-PLAN.md`）
> 分支：`feat/windows-closure`
> 结论：**技术方案第二、三章（采集加固 / Teams 提醒）逐条实现，第四章的真机验收中可自动化部分已交付；实体录音、真实模型、Electron Desktop 三段仍需操作者在场授权后执行。**

---

## 一、方案条款覆盖矩阵

状态含义：**已实现**＝代码+本机可验证证据；**待真机**＝实现完成但只能由实体设备/账号证实；**未做**＝本轮未实现。

### 2. 模块一：Windows 双轨采集

| 条款 | 状态 | 证据 |
|---|---|---|
| 2.2.1 `IMMNotificationClient` 订阅（含 `GetId`、vtable 顺序） | 已实现 | `WindowsRecorder.cs` `DeviceWatcher`/`IDevices`；订阅失败降级为 `warn RECORDER_NO_DEVICE_NOTIFICATIONS`，不影响录制 |
| 2.2.2-1 安全摘除旧轨，不阻塞另一轨与心跳 | 已实现 | `Track.MarkLost` → `Close()`，主循环单线程顺序 drain |
| 2.2.2-2 文件格式锁定 + 轻量重采样 | 已实现 | `Format.Cap` + `Resampler`；`recorder-resampler.test.ps1`（16k mono→48k stereo 4800 帧、跨包相位连续、stereo→mono 帧数守恒） |
| 2.2.2-3 15 s 退避、单轨 degraded、双轨失联有序退出 | 已实现 | `reconnect()`；degraded 经 `USER_WARNING_CODES` 上浮到会议行与浮球 `.mw-orb-warning.is-warn` |
| 2.2.4 Loopback 通信角色兜底（诊断） | 已实现 | `DetectCommEndpointDiffers` → `event endpoint-mismatch` + 检查点 `commEndpointDiffers`；仍严格跟随 `eConsole`，不擅自切换 |
| 2.3.1 48 kHz/2 ch 上限防 4 GiB | 已实现 | `Format.Cap`；90 min 双轨 ≈ 3.0 GB |
| 2.3.1 启动 256 MiB / 录制中 150 MiB / RIFF 90% 保护 | 已实现 | `EnsureDiskSpace`、`disk()`、`Commit` 的 RIFF 判定 |
| 2.3.2 QPC 统一基准 | 已实现 | P/Invoke `QueryPerformanceCounter/Frequency` 替代 `Stopwatch` 换算 |
| 2.3.2 首包偏差 < 500 ms 校验 | 已实现 | `Wave.FirstSkew` → `warn RECORDER_TIMESTAMP_SKEW` |
| 2.3.2 回退包 > 5% 诊断告警 | 已实现 | 60 s 统计窗口 + 5 分钟去抖 → `warn RECORDER_TIMESTAMP_DRIFT` |
| 2.3.2 `Wave.Packet` 缓冲池 | 已实现 | `Wave.Rent/Recycle`，按帧长复用 |
| 2.3.3 `telemetry`/`warn`/`error` 协议扩展 | 已实现 | `recorder-protocol.test.js`（3 项） |
| 2.3.3 `telemetry` 驱动 `VolMeter` | 已实现 | `detail.recordingTelemetry` → `VolMeter` `data-level`/`is-metered`；无遥测时回退 CSS 动画 |
| 2.4.1 结构化错误码 + 安全文案 | 已实现 | `recorder-errors.js` 21 个码；`service.js` `safeError` 优先放行 |
| 2.4.2 `safeError` 不泄漏路径/堆栈/HRESULT | 已实现 | `meeting-teams.test.mjs` 断言错误文案不含 `HRESULT` |

### 3. 模块二：Microsoft Teams 开会提醒

| 条款 | 状态 | 证据 |
|---|---|---|
| 3.1 零采集 / 零读屏 / 零读会议内容 | 已实现 | 探测端只调用 `GetSessionEnumerator`/`GetState`/`GetProcessId`，无 `Initialize`、无 `GetBuffer` |
| 3.1 开关门控（`win32` + `teamsReminder` + 无录音） | 已实现 | `service.js` startup + settings 变更钩子，`teams-monitor` `suppressed()` |
| 3.1 显式确认后才开录 | 已实现 | `startFromTeams()` → `this.act('start')` → `.mw-modal-mask` → `record('start',{confirmed:true})` |
| 3.2.1 主信号：采集会话归属 Teams | 已实现 | `ProbeCapture`（eConsole + eCommunications） |
| 3.2.2 辅助信号：`eCommunications` 渲染端旁听 | 已实现 | `ProbeRender`，输出 `signal:"render"`；主机侧需 3 次采样（12 s）才提示，降低来电铃声误报 |
| 3.2.3 单进程常驻、4 s 轮询、EOF 退出 | 已实现 | `teams-detector.ps1` + `teams-monitor.start()` |
| 3.3 进入 8 s 防抖 / 离开 12 s 滞回 | 已实现 | `teams-monitor.test.js` |
| 3.3 同场忽略 / 30 min 暂缓 / 停录后 180 s 冷却 / 录音中静默 | 已实现 | 同上，含时间旅行断言 |
| 3.4.1 `teams_status`/`teams_dismiss` RPC | 已实现 | `index.js` methods + `service.js` dispatch + 入参校验 |
| 3.4.1 与 `settings` 联动，且不触发 `policyKeys` 中止 | 已实现 | `meeting-teams.test.mjs` 断言 `policyKeys` 不含 `teamsReminder` |
| 3.4.2 气泡优先级与三按钮 | 已实现 | `data-teams-prompt`/`data-teams-action`；`readyBubble` 优先 |

### 4. 模块三：真机全链路

| 条款 | 状态 | 说明 |
|---|---|---|
| 4.1 G1 跨页浮球（Web & Desktop） | 待真机 | 源码修复在基线分支，需 Windows 隔离宿主复测 |
| 4.1 G2 50 s 实体双轨 / 45–90 min 长会 / 强杀恢复 | 待真机 | 命令与信号见第四节；只读预检已通过 |
| 4.2 G3 真实模型交接 | 待真机 | `--setup-opt-in` + 隔离账号 |
| 4.2 Windows `playwright-core` 回退 | 已实现 | `ui-workspace-e2e.mjs` 自动回退全局 CLI 包 |
| 4.3 `stage-meeting-bundle.mjs` + `manifest-sha256.json` | 已实现 | `files` 完整性 + 相对 import 解析 + sha256 清单；`meeting-bundle.test.mjs` |
| 4.3 G4 Electron Desktop 生命周期 | 待真机 | 安装/停用/卸载需实际安装 |

### 5.1 P2（方案明确不阻塞首发）

P2-1 跨应用置顶浮窗 / 托盘、P2-2 >2 h 自动分片、P2-3 `@会议` 只读 Tools：**未做**。

---

## 二、行为契约（对外可见的变化）

### 2.1 双轨 WAV 仍是两份单轨文件

热切换后文件格式在**首次打开设备时锁定**，上限 `48 kHz / 2 ch`（保留 PCM/float 编码）。新端点若为 16 kHz 单声道蓝牙 HFP，由内置线性重采样器做声道混缩/复制与采样率换算后写入同一份 `.partial`，因此：

- `recorder.js` 的 `waveLayout()` 与 `service.js` 的 Range 媒体接口无需改动；
- 90 分钟 48 kHz/2ch/32-bit float 单轨约 2.0 GB，双轨约 3.0 GB，低于 4 GiB；
- 暂停语义不变（从 WAV 中移除暂停区间，`timeline.segments` 记录墙钟映射）。

### 2.2 stdout 协议向后兼容扩展

原有 `^(heartbeat|recording|paused|stopped) <ms>$` 正则已扩展为 `^(heartbeat|recording|pausing|paused|resuming|stopping|stopped) <ms>$`，`pausing`/`resuming`/`stopping` 在 WASAPI `Stop()`/重开之前立即刷出以消除 4 秒控制阻塞；原有纯 `paused`/`stopped` 桩测试仍完全兼容。新增可选行：

```text
telemetry {"ms":...,"micRms":...,"sysRms":...,"diskFreeMb":...,"riffPct":...,"micState":"ok|reconnecting|degraded","sysState":"..."}
warn RECORDER_<CODE> <safe message>
event {"type":"device-reconnecting"|"device-switched"|"endpoint-mismatch","track":"mic"|"system"}
error RECORDER_<CODE> <safe message>
```

`recorder.health` 因此新增 `telemetry`、`warnings`、`events` 三个只读字段；`state / code / message / lastHeartbeatAgeMs / committedElapsedMs` 语义与既有单测契约不变。

### 2.3 检查点元数据只增不改

`recorder-checkpoint.json` 保持 `version: 1`。`tracks[]` 每项新增 `targetFormat`、`sourceFormat`、`resampled`、`deviceSwitches`、`commEndpointDiffers`、`degraded`、`firstQpcSkewMs`；旧字段与校验规则不变，`recoverRecording()` 对旧清单仍可工作。

### 2.4 错误码词汇表（21 个）

`RECORDER_PERMISSION_DENIED`、`RECORDER_NO_DEVICE`、`RECORDER_DEVICE_INVALIDATED`、`RECORDER_DEVICE_LOST`、`RECORDER_SERVICE_UNAVAILABLE`、`RECORDER_DISK_FULL`、`RECORDER_DISK_LOW`、`RECORDER_RIFF_LIMIT`、`RECORDER_CHECKPOINT_LOCKED`、`RECORDER_HEARTBEAT_STALE`、`RECORDER_TIMESTAMP_SKEW`、`RECORDER_TIMESTAMP_DRIFT`、`RECORDER_NO_TRACKS`、`RECORDER_FINALIZE`、`RECORDER_UNSUPPORTED_FORMAT`、`RECORDER_DEVICE_DEGRADED`、`RECORDER_NO_DEVICE_NOTIFICATIONS`、`RECORDER_PLATFORM`、`RECORDER_EXIT`、`RECORDER_TIMEOUT`、`RECORDER_ABORTED`、`RECORDER_DIRECTORY_USED`、`RECORDER_INTERNAL`。

其中 `USER_WARNING_CODES`（degraded / disk_low / endpoint_mismatch / riff_limit / timestamp_skew / timestamp_drift）会作为会议行 `warning` 与浮球提示展示；其余只留诊断，避免噪音。`RECORDER_DISK_LOW` 在低于 5 分钟剩余空间时提前预警，低于 150 MiB 时安全自动暂停并保留已录内容。

### 2.5 Teams 提醒的 RPC 与渲染

```text
POST /api/meeting-workspace/teams_status   {}                -> { enabled, supported, prompt: { callId, detectedAt } | null }
POST /api/meeting-workspace/teams_dismiss  { callId, mode }  -> { ok, snoozedUntil: number | null }
```

- 仅当 `platform === 'win32'`、`settings.teamsReminder === true`、且当前无录音时才可能返回 `prompt`；
- `teamsReminder` 不在 `policyKeys` 内，切换开关**不会**中止进行中的转写或纪要；
- 浮球气泡优先级：`readyBubble`（纪要已生成）> `teamsPrompt`；
- 「开启双轨录音」只调用既有 `act('start')`，仍然弹出 `.mw-modal-mask` 合规确认框。**没有任何自动开录路径。**

---

## 三、验证矩阵（本机实测，2026-12-07）

| # | 项目 | 命令 | 结果 |
|---|---|---|---|
| 1 | 采集器 C# 编译 | `recorder.ps1 -CompileOnly` | PASS |
| 2 | 探测端 C# 编译 | `teams-detector.ps1 -CompileOnly` | PASS |
| 3 | 检查点争用（文件级） | `recorder-checkpoint.test.ps1` | PASS（初始发布 / 瞬时争用 / 持续争用） |
| 4 | 重采样（内存级） | `recorder-resampler.test.ps1` | PASS |
| 5 | Node 全量单测 | `node --test`（10 个文件） | **49/49 PASS** |
| 6 | Python 守卫单测 | `unittest discover -p test_meeting_guard.py` | **14/14 OK** |
| 7 | OpenSpec Gate | `run_gate.py run` + `archive-check` | 6 项 PASS，`SC-MS-01`~`SC-MS-04` 全 PASS |
| 8 | 打包完整性 | `stage-meeting-bundle.mjs` | 27 文件入包 + `manifest-sha256.json` |
| 9 | 音频端点只读预检 | `windows-audio-preflight.ps1` | Audiosrv Running；两路端点 active |

新增测试（相对 `c91e7b1` 的 34 项 → 49 项）：

- `recorder-protocol.test.js`（3）：遥测/警告/结构化错误进入 health；启动被拒抛 `RECORDER_PERMISSION_DENIED`；脏行不破坏控制循环。
- `teams-monitor.test.js`（7）：8 s 进入、12 s 滞回、render 信号 12 s 长防抖、录音中静默、忽略/免打扰、停录冷却、非 Windows 不拉起、崩溃自愈。
- `recorder-resampler.test.ps1`（1，反射驱动，纯内存）。
- `meeting-teams.test.mjs`（4）：RPC 透传与校验、`safeError` 中文指引、degraded 告警与 RMS 上浮、前端气泡/音量条契约。
- `meeting-bundle.test.mjs`（1）：`files` 与相对 import 全解析 + sha256 清单。

---

## 四、仍需在现场完成的三段（含验收信号）

> 全部使用隔离 `DSH_HOME` / `DSH_PROFILE`（如 `.gate/workspace-e2e-home`），不接触生产凭据与真实会议材料。开始实体采集前必须取得同场人员明确授权；关闭浏览器**不会**停止 sidecar。

### G2 实体双轨 + 长会

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/windows-audio-preflight.ps1
node scripts/ui-workspace-live-record.mjs --log <isolated-host.log> --confirm-authorized-live-audio --sustain-seconds 5
node scripts/ui-workspace-live-record.mjs --log <isolated-host.log> --confirm-authorized-live-audio --sustain-seconds 50
```

通过信号：50 s 内无 `stale`/`failed`；双轨 WAV 时长差 ≤ 2 ms；麦克风非 DC；系统轨命中 997 Hz ≥ 2 个窗口；`recorder-checkpoint.json` 中 `deviceSwitches` 与实际插拔次数一致，`commEndpointDiffers` 与实际路由一致；浮球音量条随真实说话起伏（`data-level` 非空）。

长会（45–90 min，第 10/30 分钟热插拔耳机，第 20 分钟跨页 `Alt+N` 记手记 + 暂停/继续）：结束后 `Get-Process powershell` 无残留，`recoverRecording()` 可完整发布双轨。

强杀恢复：`Stop-Process -Name powershell -Force` 后重启宿主，确认自动恢复到最后一秒检查点并出现中断提示。

### G3 真实模型交接

```powershell
node scripts/ui-workspace-e2e.mjs --log <isolated-host.log> --text-only-no-provider
node scripts/ui-workspace-e2e.mjs --log <isolated-host.log> --wav <sanitized-test.wav> --text-only-no-provider
node scripts/ui-workspace-e2e.mjs --log <isolated-host.log> --setup-opt-in
```

通过信号：草稿仅含已勾选决策、排除未勾选行动项、无 `[data-chat-flow-kind="user"]` 自动发送；模板重生成使 `version` 递增后旧审核态清零且「继续对话」被拒绝；关闭 `allowTranscriptUpload` 后再次点击被拒绝。

### G4 Electron Desktop

```powershell
node scripts/stage-meeting-bundle.mjs   # 输出 .gate/meeting-bundle-XXXXXX 与 manifest-sha256.json
```

装到隔离 rc.5 Desktop 后验证：入口/浮球/速记窗/音轨播放/「继续对话」；**活动期**直接停用插件或关闭 Desktop，6 秒内无 `powershell.exe` 残留，重启启用后自动恢复检查点；停用/卸载后原生 Chat/Plugins/设置 100% 正常、DevTools 无报错，重新启用保留历史数据。安装副本每个文件应与 `manifest-sha256.json` 一致。

---

## 五、已知限制

1. **未在真机跑过实体采集**：采集结论来自编译、纯内存重采样测试与既有文件级恢复测试；WASAPI 实采（尤其热插拔时序、QPC 校准告警阈值）仍需 G2 验证。
2. **Loopback 只跟随 `eConsole`**：通信端点差异只做诊断（`commEndpointDiffers`），不切换、不混音。Teams 把通话路由到蓝牙通信耳机时，系统轨仍录 `eConsole`。
3. **Teams 探测的进程归属**依赖 tool-help 父链与白名单；Teams 若改用其他代理进程需补白名单。渲染端辅助信号在来电铃声响满 12 s 时仍可能误报——误报只产生需用户确认的气泡，不会自动开录。
4. **`telemetry` 电平是每包 1/16 抽样的 RMS**，用于 UI 指示，不用于音频分析；24-bit PCM 端点跳过电平采样（无指示条，保留动画）。
5. 超过 2 小时的自动无损分片（P2-2）、跨应用置顶浮窗（P2-1）、`@会议` 只读 Tools（P2-3）未开始。

---

## 六、回滚

模块一、二均为插件内部改动，不迁移用户数据：`git revert` 对应提交即可。恢复旧版后 `recorder-checkpoint.json` 里多出的 `targetFormat`/`firstQpcSkewMs` 等字段会被旧代码忽略。
