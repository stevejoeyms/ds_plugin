# Windows 侧剩余开发与闭环报告（2026-12-07）

> 基线：`feat/openspec-uiux-mvp` @ `c91e7b1`（含 `docs/WINDOWS-REMAINING-TECH-PLAN.md`）
> 分支：`feat/windows-closure`
> 结论：**模块一（双轨采集加固）与模块二（Teams 开会提醒）已按技术方案实现，并通过全部无设备自动化门禁；模块三（真机全链路）中的自动化可执行部分已交付，实体录音 / 真实模型 / Electron Desktop 三段仍需操作者在场授权后执行。**

---

## 一、本次落地范围

| 方案条目 | 状态 | 交付物 |
|---|---|---|
| 2.2 默认设备热切换（`IMMNotificationClient` + 15s 退避 + 重采样适配） | 已实现 | `native/WindowsRecorder.cs` |
| 2.3 长会 4 GiB 防护、QPC 校准、缓冲池化、磁盘水位 | 已实现 | `native/WindowsRecorder.cs` |
| 2.4 结构化错误码与 `safeError` 映射 | 已实现 | `recorder-errors.js`、`recorder.js`、`service.js` |
| 3.2 Teams 只读会话探测 | 已实现 | `native/TeamsDetector.cs`、`native/teams-detector.ps1` |
| 3.3 防抖 / 滞回 / 冷却 / 免打扰状态机 | 已实现 | `teams-monitor.js` |
| 3.4 `teams_status` / `teams_dismiss` RPC 与浮球气泡 | 已实现 | `index.js`、`service.js`、`client.js` |
| 4.2 Windows 下 `playwright-core` 回退加载 | 已实现 | `scripts/ui-workspace-e2e.mjs` |
| 4.3 打包新增模块校验 + `manifest-sha256.json` | 已实现 | `scripts/stage-meeting-bundle.mjs` |
| 4.1 实体双轨采集 / 45–90 分钟长会 / 强杀恢复 | 待操作者授权执行 | 命令见第四节 |
| 4.2 G3 真实模型交接 | 待隔离账号执行 | 命令见第四节 |
| 4.3 G4 rc.5 Electron Desktop 生命周期 | 待安装执行 | `manifest-sha256.json` 已可逐字节比对 |

---

## 二、行为契约（对外可见的变化）

### 2.1 双轨 WAV 仍是两份单轨文件

热切换后文件格式在**首次打开设备时锁定**，上限 `48 kHz / 2 ch`（保留 PCM/float 编码）。新端点若为 16 kHz 单声道蓝牙 HFP，由内置线性重采样器做声道混缩/复制与采样率换算后写入同一份 `.partial`，因此：

- `recorder.js` 的 `waveLayout()` 与 `service.js` 的 Range 媒体接口无需改动；
- 90 分钟 48 kHz/2ch/32-bit float 单轨约 2.0 GB，双轨约 3.0 GB，低于 4 GiB；
- 暂停语义不变（从 WAV 中移除暂停区间，`timeline.segments` 记录墙钟映射）。

### 2.2 stdout 协议向后兼容扩展

原有 `^(heartbeat|recording|paused|stopped) <ms>$` 正则完全有效。新增可选行：

```text
telemetry {"ms":...,"micRms":...,"sysRms":...,"diskFreeMb":...,"riffPct":...,"micState":"ok|reconnecting|degraded","sysState":"..."}
warn RECORDER_<CODE> <safe message>
event {"type":"device-reconnecting"|"device-switched","track":"mic"|"system",...}
error RECORDER_<CODE> <safe message>
```

`recorder.health` 因此新增 `telemetry`、`warnings`、`events` 三个只读字段；`state / code / message / lastHeartbeatAgeMs / committedElapsedMs` 语义与既有单测契约不变。

### 2.3 检查点元数据只增不改

`recorder-checkpoint.json` 保持 `version: 1`。`tracks[]` 每项新增 `targetFormat`、`sourceFormat`、`resampled`、`deviceSwitches`、`degraded`；旧字段与校验规则不变，`recoverRecording()` 对旧清单仍可工作。

### 2.4 错误码词汇表

`RECORDER_PERMISSION_DENIED`、`RECORDER_NO_DEVICE`、`RECORDER_DEVICE_INVALIDATED`、`RECORDER_DEVICE_LOST`、`RECORDER_SERVICE_UNAVAILABLE`、`RECORDER_DISK_FULL`、`RECORDER_RIFF_LIMIT`、`RECORDER_CHECKPOINT_LOCKED`、`RECORDER_HEARTBEAT_STALE`、`RECORDER_NO_TRACKS`、`RECORDER_FINALIZE`、`RECORDER_UNSUPPORTED_FORMAT`、`RECORDER_PLATFORM`、`RECORDER_EXIT`、`RECORDER_TIMEOUT`、`RECORDER_ABORTED`、`RECORDER_DIRECTORY_USED`、`RECORDER_INTERNAL`（`warn` 侧另有 `RECORDER_DEVICE_DEGRADED`、`RECORDER_DISK_LOW`、`RECORDER_NO_DEVICE_NOTIFICATIONS`）。全部经 `recorder-errors.js` 映射为固定中文指引，`service.js` 的 `safeError` 优先放行该词表，不再泄漏 HRESULT、路径或堆栈。

### 2.5 Teams 提醒的 RPC 与渲染

```text
POST /api/meeting-workspace/teams_status   {}                       -> { enabled, supported, prompt: { callId, detectedAt } | null }
POST /api/meeting-workspace/teams_dismiss  { callId, mode }         -> { ok, snoozedUntil: number | null }
```

- 仅当 `platform === 'win32'`、`settings.teamsReminder === true`、且当前无录音时才可能返回 `prompt`；
- `teamsReminder` 不在 `policyKeys` 内，切换开关**不会**中止进行中的转写或纪要；
- 浮球气泡优先级：`readyBubble`（纪要已生成）> `teamsPrompt`；气泡按钮为「开启双轨录音 / 忽略 / 30 分钟内不提醒 / ×」；
- 「开启双轨录音」只调用既有 `act('start')`，即仍然弹出 `.mw-modal-mask` 合规确认框，确认后才发 `record('start', { confirmed: true })`。**没有任何自动开录路径。**
- 隐私边界：探测端从不调用 `IAudioClient::Initialize`、不读缓冲、不读屏、不读会议标题/聊天/参会人；进程归属通过 `IAudioSessionControl2::GetProcessId` + tool-help 父链判定，兼容 WebView2 子进程。

---

## 三、验证矩阵（本机实测，2026-12-07）

| # | 项目 | 命令 | 结果 |
|---|---|---|---|
| 1 | 采集器 C# 编译 | `recorder.ps1 -CompileOnly` | PASS |
| 2 | 探测端 C# 编译 | `teams-detector.ps1 -CompileOnly` | PASS |
| 3 | 检查点争用（文件级） | `recorder-checkpoint.test.ps1` | PASS（初始发布 / 瞬时争用 / 持续争用均在预算内） |
| 4 | 重采样（内存级） | `recorder-resampler.test.ps1` | PASS（16k mono→48k stereo 4800 帧、跨包连续、48k stereo→mono 帧数守恒） |
| 5 | Node 全量单测 | `node --test` 10 个文件 | **47/47 PASS** |
| 6 | Python 守卫单测 | `unittest discover -p test_meeting_guard.py` | **14/14 OK** |
| 7 | OpenSpec Gate | `run_gate.py run --run-id gate-windows-closure` | 6 项检查 PASS，`SC-MS-01`~`SC-MS-04` 全 PASS |
| 8 | 打包完整性 | `stage-meeting-bundle.mjs` | 27 文件入包，含 `teams-monitor.js`、`recorder-errors.js`、`native/TeamsDetector.cs`，并生成 `manifest-sha256.json` |
| 9 | 音频端点只读预检 | `windows-audio-preflight.ps1` | Audiosrv Running；麦克风与系统播放端点均 active |

新增/变更的测试文件：

- `plugins/meeting-workspace/native/recorder-protocol.test.js`（3 项）：遥测/警告/结构化错误进入 health；启动被拒时抛 `RECORDER_PERMISSION_DENIED`；脏行不破坏控制循环。
- `plugins/meeting-workspace/native/teams-monitor.test.js`（6 项）：8s 进入防抖、12s 离开滞回、录音中静默、忽略/30 分钟免打扰、停录后 180s 冷却、非 Windows 不拉起 sidecar、崩溃自愈。
- `plugins/meeting-workspace/native/recorder-resampler.test.ps1`（1 项，反射驱动，纯内存）。
- `tests/meeting-teams.test.mjs`（3 项）：RPC 透传与校验、`safeError` 中文指引、前端气泡契约与 bundle 清单。
- `tests/meeting-bundle.test.mjs`（1 项）：`package.json#files` 与相对 import 全解析 + sha256 清单。

---

## 四、仍需在现场完成的三段（含验收信号）

> 全部使用隔离 `DSH_HOME` / `DSH_PROFILE`（如 `.gate/workspace-e2e-home`），不接触生产凭据与真实会议材料。开始实体采集前必须取得同场人员明确授权；关闭浏览器**不会**停止 sidecar。

### G2 实体双轨 + 长会

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/windows-audio-preflight.ps1
node scripts/ui-workspace-live-record.mjs --log <isolated-host.log> --confirm-authorized-live-audio --sustain-seconds 5
node scripts/ui-workspace-live-record.mjs --log <isolated-host.log> --confirm-authorized-live-audio --sustain-seconds 50
```

通过信号：50s 内无 `stale`/`failed`；双轨 WAV 时长差 ≤ 2 ms；麦克风非 DC；系统轨命中 997 Hz ≥ 2 个窗口；`recorder-checkpoint.json` 中 `deviceSwitches` 与实际插拔次数一致。

长会（45–90 min，第 10/30 分钟热插拔耳机，第 20 分钟跨页 `Alt+N` 记手记 + 暂停/继续）：结束后 `Get-Process powershell` 无残留，`recoverRecording()` 可完整发布双轨。

强杀恢复：`Stop-Process -Name powershell -Force` 后重启宿主，确认自动恢复到最后一秒检查点并出现中断提示。

### G3 真实模型交接

```powershell
node scripts/ui-workspace-e2e.mjs --log <isolated-host.log> --text-only-no-provider
node scripts/ui-workspace-e2e.mjs --log <isolated-host.log> --wav <sanitized-test.wav> --text-only-no-provider
node scripts/ui-workspace-e2e.mjs --log <isolated-host.log> --setup-opt-in
```

通过信号：草稿仅含已勾选决策、排除未勾选行动项、无 `[data-chat-flow-kind="user"]` 自动发送；模板重生成使 `version` 递增后旧审核态清零且「继续对话」被拒绝；关闭 `allowTranscriptUpload` 后再次点击被拒绝。

> Windows 下若仓库无本地 `playwright-core`，脚本已自动回退到 `%APPDATA%\npm\node_modules\@playwright\cli\node_modules`，无需再手工设置 `NODE_PATH`。

### G4 Electron Desktop

```powershell
node scripts/stage-meeting-bundle.mjs   # 输出 .gate/meeting-bundle-XXXXXX 与 manifest-sha256.json
```

装到隔离 rc.5 Desktop 后验证：入口/浮球/速记窗/音轨播放/「继续对话」；**活动期**直接停用插件或关闭 Desktop，6 秒内无 `powershell.exe` 残留，重启启用后自动恢复检查点；停用/卸载后原生 Chat/Plugins/设置 100% 正常、DevTools 无报错，重新启用保留历史数据。安装副本的每个文件应与 `manifest-sha256.json` 一致。

---

## 五、已知限制

1. **未在真机跑过实体采集**：本报告的所有采集结论来自编译、反射驱动的纯内存重采样测试与既有文件级恢复测试；WASAPI 实采行为（尤其热插拔时序）仍需 G2 验证。
2. **Loopback 只跟随 `eConsole`**：Teams 把通话路由到蓝牙通信耳机而系统多媒体留在扬声器时，系统轨仍录 `eConsole`。方案 2.2.4 提到的 `consoleDeviceId` 与 `commDeviceId` 差异诊断尚未实现（P2）。
3. **Teams 探测的进程归属**依赖 tool-help 父链；若 Teams 未来改用非 WebView2 的代理进程且不在白名单内，需要补白名单。误报只会产生一个需用户确认的气泡，不会自动开录。
4. **`telemetry` 未接到 `VolMeter`**：`health.telemetry` 已可用，但浮球仍用 CSS 动画表示音量（方案 P1-2 的 UI 接线未做）。
5. 超过 2 小时的自动无损分片（P2-2）、跨应用置顶浮窗（P2-1）、`@会议` 只读 Tools（P2-3）未开始。

---

## 六、回滚

模块一、二均为插件内部改动，不迁移用户数据：`git revert` 对应提交即可。恢复旧版后 `recorder-checkpoint.json` 里多出的 `targetFormat`/`deviceSwitches` 等字段会被旧代码忽略。
