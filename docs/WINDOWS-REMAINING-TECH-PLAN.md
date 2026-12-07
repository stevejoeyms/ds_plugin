# DSH Meeting Workspace｜Windows 侧剩余开发与真机全链路验收技术方案

> **适用分支与基线**：`feat/openspec-uiux-mvp`（Commit `e8df4ad`，基于 `972ca31` / 上游 `babb0c9`）  
> **目标宿主版本**：DSH `0.2.2-rc.5`（`>=0.2.2-rc.5 <0.3.0`）Windows Web 宿主 & Electron Desktop  
> **文档定位**：面向 Windows 侧接手开发者与 QA 的可执行技术规格说明书（Implementation-Ready Tech Spec），覆盖 macOS 阶段因硬件/宿主隔离而挂起的全部 **Windows-only 采集增强、Teams 通话轻探测与真实宿主全链路 Gate 验收**。

---

## 一、现状基线与已完成边界

### 1.1 `feat/openspec-uiux-mvp` 已交付内容（跨平台 / 非 Windows 验证通过）

在 `feat/openspec-uiux-mvp` 分支（`972ca31`、`e8df4ad`）中，已严格按照 OpenSpec 与权威原型 `docs/dsh-windows-flow.html` 完成全部非 Windows UI/UX、核心业务契约与隔离测试工作：

1. **G1 跨页悬浮控制修复（源码级实现完成，待 Windows 真机终验）**
   - `plugins/meeting-workspace/client.js` 将 `RecordingOverlay` 挂载至宿主根级 `shell.overlay` slot，样式 `.mw-float` 采用 `position: fixed; right: max(26px, env(safe-area-inset-right)); bottom: max(26px, env(safe-area-inset-bottom)); z-index: 80`，彻底解决切到「Plugins」或对话页时被局部容器裁剪/遮挡的问题。
   - 状态控制层 `createRecordingStore(ctx)` 提升为外部单例 store（通过 `useSyncExternalStore` 订阅）：
     - `mount()` 使用 `if (life === owner)` 严格守卫卸载清理，防止旧挂载实例的延迟 cleanup 误杀新挂载的轮询；
     - `executeAction()` 发起的 `record`（`start` / `pause` / `resume` / `stop`）RPC 不绑定 `mount()` 的 `AbortController`，确保页面切换/重挂不中断进行中的停录或开录指令；
     - 完整保留 `data-meeting-recording-overlay`、`data-status`、`button[aria-expanded]`、「暂停录音」「继续录音」「结束录音」「打开会议」「记手记」等 E2E 交互契约。
   - **三态极简浮球交互**：
     - `micro-orb`（微球）：待命/录音脉冲波形/暂停/异常 `!` 指示 + 迷你计时器 + `.mw-orb-bubble` 异步完成提醒（`is-ping`）；
     - `orb-capsule`（胶囊控制条）：含 `VolMeter` 动画、控录按钮、「记手记」「打开会议」；
     - `mw-pad-float`（全局可拖拽与 `n`/`s`/`w`/`se` 四向缩放的会中速记窗）：支持 `Alt+N` 快捷键切换，直接绑定 `live.id` 写入手记。
   - 用应用内非阻塞确认弹窗 `.mw-modal-mask`（`role="dialog"`）替换原生 `window.confirm()`，同步更新 `scripts/ui-workspace-live-record.mjs`。

2. **Figma UI/UX 全量对齐（`client.js` / `service.js` / `workflow.js`）**
   - **自定义音频播放器（`Playback`）**：渲染 Figma 风格 `.mw-audio-row` / `.mw-play-circle` / `.mw-scrub-bar` 进度条，同时保留 `1px × 1px` 视觉隐藏但对自动化可见的 `<audio aria-label="播放原声" className="mw-audio-hidden">` 兼容 `scripts/ui-workspace-e2e.mjs`。
   - **原地微交互（不篡改只读原文）**：`speaker_map` RPC 支持点击说话人映射姓名或恢复匿名（写入 `userSpeakerMap` 与 `artifact.user_speaker_map`）；`action_field` RPC 支持在 `status === 'ready'` 时原地补全行动项 `owner` / `due_date` 且不重置 `version` 与 `review` 勾选态。
   - **头部菜单与无时间戳复制**：支持标题下模板下拉（`mw-tpl-btn`）切换重生成、「更多 `···`」菜单（富文本预览、纯净文本复制、切换模板重生成、应用术语表重转写 `retranscribe: true`、导出 `.txt`），主按钮「复制纪要」使用 `ClipboardItem` 同时写入 `text/html` 与 `text/plain`。
   - **4 标签极简设置与策略隔离**：`Settings` 实现 `转写与模型`、`关键人与术语表`、`纪要模板`、`开会提醒` 四标签并完整持久化至 `settings.json`。`service.js` 的 `policyKeys`（`asrProvider`、`allowAudioUpload`、`allowTranscriptUpload`、`summaryProvider`、`summaryModel`、`mixTracks`、`glossaryText`）严格隔离了策略变更中止逻辑——仅修改 `teamsReminder`、`keyPeople`、`templates` **不会**中止正在运行的转写/纪要任务（`SC-MS-05 AC-14`）。
   - **工程校验与 UI 解耦**：工作台界面不显示「Gate 已校验」等工程徽章，`scripts/meeting_guard.py` 与 `scripts/run_gate.py` 仅作为底层门禁运行。

3. **v3 契约与底层隔离接口**
   - `workflow.js` 完整落实 `R-FACT-01` ~ `R-FACT-05`（`user_notes` 对齐 `ts` 字段、`evidence_source="user_note"` 校验、疑问句手记禁止升格决策、`groundedOwner` / `groundedDate` 守卫、自定义 `glossaryText` 透传）。
   - `service.js` 通过 `createMeetingService(ctx, root, life, deps = {})` 暴露 `deps.recorder`（默认 `createRecorder({ signal: life })`）与 `deps.recover`（默认 `recoverRecording`）隔离点，非 Windows 环境已通过受控 recorder double 跑通全状态机。
   - **当前无设备自动化门禁基线（Commit `e8df4ad`）**：
     - Node 单元测试（6 个测试文件）：`33 passed, 0 failed, 1 skipped`（`ffmpeg not installed`）；
     - Python 守卫单元测试（`tests/test_meeting_guard.py`）：`14/14 OK`；
     - OpenSpec Gate（`scripts/run_gate.py`）：`SC-MS-01` ~ `SC-MS-04` 全部 `PASS`。

### 1.2 尚未完成与待 Windows 真机验证边界

根据 `docs/HANDOFF-WINDOWS-MVP.md`、`mvp-evidence/workspace-e2e-status.md` 与 `docs/PRD-DSH-Meeting-Workspace-Technical-Review.md`，以下能力**严禁在未实测前宣称已交付**：

| 领域 | 当前真实状态 | 待补齐 / 待验证内容 |
|---|---|---|
| **G1 跨页浮球** | `feat/openspec-uiux-mvp` 已修复源码，但仅在 macOS 静态/单测验证 | 在 Windows rc.5 隔离 Web 与 Electron Desktop 下复测切页「Plugins」/Chat 8s 内控制可用性 |
| **Windows 双轨采集** | 短测（2.877s）与修复后短落盘（58.18s/27.67s）曾跑过，但无设备热切换，未过 45–90m 长会 | 默认音频设备热切换（`IMMNotificationClient`）、QPC/RIFF 长会防护、错误码映射、45–60s 实采全过 + 45–90m 模拟长会 |
| **Microsoft Teams 开会提醒** | `service.js` 已持久化 `teamsReminder`（默认 `false`），`client.js` 设置页已有开关占位 | Windows WASAPI AudioSession 轻探测模块、防抖/静默退避、RPC 同步与 `RecordingOverlay` 气泡联动 |
| **G3 真实模型交接** | `handoff.js` 与 `ui-workspace-e2e.mjs` 就绪，但未跑真实模型端到端 | 隔离 profile 登录真实模型，脱敏 Golden → 人工勾选 1 条 → 新 DSH 对话可编辑未发送草稿 |
| **G4 Desktop 打包** | `stage-meeting-bundle.mjs` 就绪，旧归档不代表当前工作树 | 从当前源码重新打包，隔离 rc.5 Electron Desktop 安装、启用、活动期退出、停用与卸载恢复 |

---

## 二、模块一：Windows 双轨音频采集与长会稳定性

> **涉及文件**：`plugins/meeting-workspace/native/WindowsRecorder.cs`、`plugins/meeting-workspace/native/recorder.ps1`、`plugins/meeting-workspace/recorder.js`、`plugins/meeting-workspace/service.js`

### 2.1 架构现状与已知隐患盘点

当前 `recorder.js` 通过 `spawn(powershell.exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-MTA', '-ExecutionPolicy', 'Bypass', '-File', 'native/recorder.ps1'])` 启动隐藏 MTA 进程。`WindowsRecorder.Run(directory)` 的核心机制如下：
- **目录锁与输出**：创建独占 `.recorder-lock`（`FileShare.None`），生成 `microphone.wav.partial`（`eCapture` / `ConsoleRole = 0`）与 `system-playback.wav.partial`（`eRender` / `Loopback = 0x00020000`），保留端点原生 `MixFormat`（`PCM 1`、`IEEE Float 3`、`EXTENSIBLE 0xfffe`）。
- **单调共享时间轴**：暂停时 `Stop()` + `Reset()` 两个 `IAudioClient`，WAV 文件中移除暂停区间，并在 `recorder-checkpoint.json` 的 `timeline.segments` 记录有效时长与墙钟偏移映射。
- **检查点与争用重试**：约每秒冲洗一次 `.wav.partial`（提交游标留出 `250ms` packet delivery slack），使用 `MoveFileEx(temp, path, 0x1 | 0x8)` 原子替换 manifest；遇 Win32 错误 `5/32/33` 按 `[20, 40, 80, 160, 200, 200, 200]` ms 退避重试，重试期间执行 `drainDuringRetry()` 防止 `200ms` WASAPI 环形缓冲区溢出。
- **心跳与停录**：stdout 输出 `heartbeat <ms>`，`recorder.js` 设定 `heartbeatTimeoutMs = 6000` 超时即判定 `stale`；stdin EOF 触发 C# 5 秒强退看门狗，Node 侧 `shutdown()` 亦有 5 秒 `child.kill()` 看门狗；崩溃后通过纯文件操作 `recoverRecording(dir)` 修复 WAV 头并发布。

**当前面向正式长会与复杂设备的 4 处实质缺陷**：
1. **设备切换必崩**：`Track` 仅在启动时调用一次 `GetDefaultAudioEndpoint()`。若会中插拔耳机/切换蓝牙，`IAudioClient`/`ICaptureClient` 返回 `AUDCLNT_E_DEVICE_INVALIDATED (0x88890004)` 或 `AUDCLNT_E_RESOURCES_INVALIDATED (0x88890026)`，`Check()` 直接抛出未捕获 `COMException` 终止进程；且系统默认播放端点切换时，Loopback 客户端可能不再收到包却不主动感知默认设备变更。
2. **QPC 时钟基准混用风险**：`WindowsRecorder.cs` 中 `Now()` 使用 `Stopwatch.GetTimestamp()` 换算 100ns ticks，直接与 `ICaptureClient.GetBuffer()` 返回的 `qpcTime` 及 `origin` 做差值与区间校验。在部分 Windows 硬件平台/电源管理休眠切换后，两者起点或时钟漂移不一致会导致 `timestampFallbackPackets` 异常飙升，造成音频微卡顿或漂移。
3. **高规格端点 45–90 分钟逼近 RIFF 4 GiB 极限与 GC 抖动**：多声道环绕耳机（如 7.1 声道 48kHz/32-bit float = `1.536 MB/s`）仅 46 分钟即触及 4 GiB RIFF 上限（直接抛 `IOException` 中断）；且 `Wave.Receive` 每包 `new byte[...]` 在 90 分钟产生超百万个托管数组对象。
4. **错误语义不透明**：WASAPI HRESULT（麦克风权限被拒、无默认设备、Audiosrv 停止、磁盘满等）统一以原始异常文本写入 stderr，前端仅收到通用 `RECORDER_EXIT` 或被 `service.js` `safeError` 截断。

---

### 2.2 默认音频设备热切换与耳机插拔恢复

#### 2.2.1 COM 事件订阅设计（`IMMNotificationClient`）
在 `WindowsRecorder.cs` 中补充标准 Core Audio 设备通知接口，禁止在系统 COM 回调线程直接读写文件或操作 `Wave`：

```csharp
[ComImport, Guid("7991EEC9-7E89-4D85-8390-6C703CEC60C0"), InterfaceType(InterfaceIsIUnknown)]
private interface IMMNotificationClient {
    void OnDeviceStateChanged([MarshalAs(UnmanagedType.LPWStr)] string pwstrDeviceId, uint dwNewState);
    void OnDeviceAdded([MarshalAs(UnmanagedType.LPWStr)] string pwstrDeviceId);
    void OnDeviceRemoved([MarshalAs(UnmanagedType.LPWStr)] string pwstrDeviceId);
    void OnDefaultDeviceChanged(int flow, int role, [MarshalAs(UnmanagedType.LPWStr)] string pwstrDefaultDeviceId);
    void OnPropertyValueChanged([MarshalAs(UnmanagedType.LPWStr)] string pwstrDeviceId, PropertyKey key);
}
```
同时在 `IDevices` (`IMMDeviceEnumerator`) 严格按 vtable 顺序补全 `RegisterEndpointNotificationCallback(IMMNotificationClient)` 与 `UnregisterEndpointNotificationCallback(IMMNotificationClient)`，在 `IDevice` 补全 `GetId([MarshalAs(UnmanagedType.LPWStr)] out string ppstrId)`。

#### 2.2.2 捕获循环切轨状态机与格式兼容方案
当 `IMMNotificationClient.OnDefaultDeviceChanged(flow, ConsoleRole, newId)` 触发（且 `newId != currentTrack.DeviceId`），或 `Track.Drain()` 捕获 `AUDCLNT_E_DEVICE_INVALIDATED (0x88890004)` / `AUDCLNT_E_RESOURCES_INVALIDATED (0x88890026)` / `AUDCLNT_E_UNSUPPORTED_FORMAT (0x88890008)` 时：

1. **安全摘除旧轨**：标记对应轨 `reconnecting = true`，对旧 `Track` 做 best-effort `Drain()` 后 `Dispose()`，期间主循环**不得阻塞另一轨和心跳**。
2. **格式锁定与实时轻量适配（推荐方案：保持双 WAV 单文件契约零破坏）**：
   - 首启建立 `Wave` 时即锁定输出文件的基准格式 `targetFormat`（`microphone.wav` 与 `system-playback.wav` 各自保持其初始基准格式）。
   - 重连新端点读取其 `newMixFormat`：
     - **若 `newMixFormat` 与 `targetFormat` 一致**：直接将新包按 QPC 时间轴接续写入原 `.partial` 流；
     - **若 `newMixFormat` 不一致**（典型场景：从 48kHz 立体声有线耳机热切换为 16kHz 单声道蓝牙 HFP 通话模式）：在 `Track` 内挂载无外部依赖的 `PcmResamplerAdapter`（统一解码为 `float32` → 声道混缩/复制对齐 `targetFormat.Channels` → 线性插值重采样至 `targetFormat.Rate` → 编码回 `targetFormat.Bits/IsFloat`），再送入原 `Wave.Receive()`。
   - **选型理由**：保证单场会议始终只输出 `microphone.wav` + `system-playback.wav` 两份完整单轨文件，100% 兼容现有 `recorder.js` `waveLayout()`、`service.js` `media` Range API、`host-engine.js` 以及 `ui-workspace-live-record.mjs` 的双轨断言。
3. **无设备暂态退避与单轨降级**：
   - 若热切换瞬时（如蓝牙配对重建中，持续 1~5 秒）`GetDefaultAudioEndpoint` 返回 `E_NOTFOUND (0x80070490)`：
     - 进入最长 **15 秒**的退避重连窗口（每 `500ms` 探测一次，仅在 `running` 态），期间通过 `Wave.Commit(cursor)` 自动补入格式正确的静音 padding，保证双轨时间轴不断裂、心跳正常发出；
     - 在 `stdout` 输出 `event {"type":"device-reconnecting","track":"mic"}` 供宿主诊断（不含设备隐私名称）；重连成功后输出 `event {"type":"device-switched","track":"mic","resampled":true}`，并在 `recorder-checkpoint.json` 的 track 元数据中增量记录 `deviceSwitches` 计数。
     - 若超过 15 秒仍无可用默认设备：若**另一轨仍正常采集**，将失联轨置为 `degraded`（持续用静音帧填平时间轴并上报 `warn` 给用户，不强行中断仍在录的另一轨）；仅当**双轨同时失联超过 15 秒**时，主动执行最终 checkpoint 并以 `RECORDER_DEVICE_LOST` 有序退出，确保已录片段 100% 可由 `recoverRecording()` 挽救。
4. **Loopback 通信角色兜底**：
   - 当默认 `eConsole` 渲染设备连续静默且 `eCommunications (role = 2)` 存在不同设备（常见于 Teams 将通话路由至蓝牙通信耳机而系统多媒体留在扬声器），在后续增强可记录 `consoleDeviceId` vs `commDeviceId` 诊断提示，但默认录制严格遵循用户系统默认 `eConsole` 端点策略（或在用户配置显式指定时切换）。

---

### 2.3 长会（45–90 分钟）RIFF 检查点、磁盘占用与心跳停滞恢复

#### 2.3.1 高规格端点码率封顶与 RIFF 4 GiB 防护
- **问题计算**：标准 RIFF `chunkSize` 为 32 位无符号整型（上限 `4,294,967,295` 字节 ≈ `4 GiB`）。若用户佩戴 7.1 声道游戏/会议耳机（`48000 Hz × 8 ch × 32-bit float = 1.536 MB/s`），约 **46.6 分钟**即触顶报错。
- **实现策略**：
  1. **初始格式规范化上限**：在 `WindowsRecorder.cs` 构造 `Track` 时，若端点 `MixFormat` 的 `Channels > 2` 或 `Rate > 48000`，通过 `PcmResamplerAdapter` 在写入 `Wave` 前将文件落盘格式上限约束在 **最大 `48000 Hz / 2 ch`**（普通 48kHz/2ch/32-bit float 为 `22.5 MB/min`，90 分钟仅 `2.02 GB`，安全低于 4 GiB 上限；双轨合计 `~3.0 GB`）。
  2. **动态水位告警与安全封存**：每次定期 `Checkpoint` 计算 `estimatedRemainingBytes = uint.MaxValue - currentFileBytes` 及目标磁盘可用空间 `DriveInfo.AvailableFreeSpace`：
     - 启动前校验：目标盘剩余空间 `< 256 MiB` 直接拒绝启动（`RECORDER_DISK_FULL`）；`< 2 GiB` 向 stdout 发 `warn RECORDER_DISK_LOW`；
     - 录制中检查：每 10 个 checkpoint（约 10s）检查一次剩余空间和文件字节占比（`riffUsagePct`）；当剩余磁盘 `< 150 MiB` 或单轨字节达到 `3.85 GiB`（约 `90%` RIFF 上限）时，主动完成最终 `Commit` + `Checkpoint("stopped", "limit-reached")` 并通知宿主安全结束本段录制，严禁写入损坏/回绕的 RIFF 头部。

#### 2.3.2 QPC 时间戳校准与 `Wave` 内存池优化
- **统一 QPC 基准**：新增 P/Invoke `QueryPerformanceCounter` 与 `QueryPerformanceFrequency`，在 `Wave` / `Capture` 启动段初始化时记录统一的单调时钟基准，并在收到首包有效 `qpc` 时验证与本地 QPC 偏差。若偏差在允许范围（`< 500ms`）内保持对齐，避免把 `Stopwatch` 与 WASAPI `qpcTime` 在不同电源态下的偏移误判为 `TimestampError`。统计 `timestampFallbackPackets / packetsObserved`：若单分钟内回退包比例 `> 5%`，发出诊断警告但继续按 `endOfLastPacket` 连续落盘。
- **缓冲池化**：为 `Wave.Packet.Data` 引入按帧长分桶的轻量复用缓冲池（每次 `Commit` 出队后归还字节数组），消除 90 分钟长会百万次小对象分配造成的 GC Gen2 暂停（防止 GC STW 触发 6 秒心跳超时）。

#### 2.3.3 心跳协议扩展与停滞恢复（`WindowsRecorder.cs` + `recorder.js`）
- **Stdout 协议向后兼容扩展**（保持正则 `/^(heartbeat|recording|paused|stopped) (\d+(?:\.\d+)?)$/` 完全有效）：
  - 新增可选行：
    - `telemetry {"ms":125000,"micRms":0.021,"sysRms":0.004,"diskFreeMb":42100,"riffPct":3.2,"micState":"ok","sysState":"ok"}`（约每 500ms-1000ms 发送一次，仅数值指标，零音频/文本隐私）；
    - `warn <CODE> <SAFE_MESSAGE>`（如 `RECORDER_DEVICE_RECONNECTING`、`RECORDER_DISK_LOW`）；
    - `error <CODE> <SAFE_MESSAGE>`（在致命异常退出前精准报告结构化错误码）。
- **`recorder.js` 健康状态精细化**：
  - 保留 `heartbeatTimeoutMs = 6000` 判定 `stale` 的既有单测契约（`recorder-health.test.js`），同时在 `health` 对象中暴露 `telemetry`（含 `micRms`/`sysRms` 供前端 `VolMeter` 展示真实电平指示，`warnings` 数组供 UI 展示可恢复警告）。
  - 若 sidecar 发生不可恢复退出且 `status` 处于 `recording`/`paused`，`recorder.js` 保留 `RECORDER_EXIT` 失败态并允许用户一键触发 `stop()` / `recover()` 从最后检查点安全挽救双轨文件，不丢弃已提交音频。

---

### 2.4 文件争用与错误码映射

#### 2.4.1 错误码标准化映射表

| 错误码（`recorder.js` / `WindowsRecorder.cs`） | Windows 触发源（HRESULT / Win32） | `recorder.js` 行为与恢复语义 | `service.js` 向前端展示的安全文案 |
|---|---|---|---|
| `RECORDER_PERMISSION_DENIED` | `0x80070005` (`E_ACCESSDENIED`) | 拒绝启动并清理 `.recorder-lock` | 「无法访问麦克风，请在 Windows 设置 → 隐私和安全性 → 麦克风中允许桌面应用访问。」 |
| `RECORDER_NO_DEVICE` | `0x80070490` (`ERROR_NOT_FOUND`) / `0x8889000F` | 启动时无可用 `eConsole` 端点则立即退出 | 「未检测到可用的默认麦克风或播放设备，请检查音频设备连接。」 |
| `RECORDER_DEVICE_INVALIDATED` | `0x88890004` / `0x88890026` | 触发 15s 热切换自动重连；超时且双轨均失联则有序落盘退出 | 「音频设备在录制中断开，已停止并保留截至断连前的已核实录音。」 |
| `RECORDER_SERVICE_UNAVAILABLE` | `0x88890010` (`AUDCLNT_E_SERVICE_NOT_RUNNING`) | 退出并保留检查点 | 「Windows 音频服务（Audiosrv）未运行，请重启音频服务后重试。」 |
| `RECORDER_DISK_FULL` | 启动余量 `< 256MB` / `0x80070070` / `0x80070027` | 触发保护性停录并尝试提交最后可用帧 | 「本机磁盘空间不足，已安全停止并保存当前已录制内容。」 |
| `RECORDER_RIFF_LIMIT` | 单轨接近 4 GiB RIFF 上限 | 保护性封存发布当前双轨文件 | 「单场录音接近 WAV 格式 4 GiB 上限，已自动封存当前录音。」 |
| `RECORDER_CHECKPOINT_LOCKED` | Win32 `5/32/33` 超出 7 次退避重试（`~900ms`） | `PublishCheckpoint` 保持旧 manifest 完好后抛 `IOException` | 「录音检查点文件被其他程序（如同步盘或安全软件）持续锁定，请避开同步目录。」 |
| `RECORDER_HEARTBEAT_STALE` | Node 侧 `>6000ms` 未收到推进心跳 | 锁定 `pause`/`resume`，允许用户 `stop` 挽救已提交音轨 | （沿用既有文案）「录音已失去健康确认，可能已中断。请结束并恢复已落盘片段……」 |
| `RECORDER_NO_TRACKS` / `RECORDER_FINALIZE` | `finalizeRecording` 校验无有效采集帧或发布失败 | 不发布空/仅 padding 文件 | 「未采集到有效音频帧或音频封装失败，请检查设备权限与磁盘状态。」 |

#### 2.4.2 `service.js` 安全错误透传对齐
修改 `plugins/meeting-workspace/service.js` 的 `safeError` 逻辑，显式放行 `RECORDER_[A-Z_]+` 结构化错误码对应的安全中文提示（绝不泄露本机用户名路径或原始堆栈），确保前端 `actionError` / `row.error` 精准指引用户排障。

---

## 三、模块二：Microsoft Teams 开会提醒（Windows 轻探测 + DSH 浮球联动）

> **涉及文件**：`plugins/meeting-workspace/native/TeamsDetector.cs`（新增）、`plugins/meeting-workspace/native/teams-detector.ps1`（新增）、`plugins/meeting-workspace/teams-monitor.js`（新增，需加入 `package.json` `files`）、`plugins/meeting-workspace/service.js`、`plugins/meeting-workspace/index.js`、`plugins/meeting-workspace/client.js`

### 3.1 隐私红线与前提约束

1. **零偷录铁律**：探测模块**严禁**调用 `IAudioClient::Initialize`、`ICaptureClient::GetBuffer` 或以任何形式打开音频采集流；**严禁**读取屏幕图像、Teams 会议标题、聊天正文或参会人列表。
2. **明确开关门控**：读取 `service.js` 已有设置 `settings.teamsReminder`（默认 `false`）。仅当 `process.platform === 'win32'`、`teamsReminder === true` 且当前 `activeId == null` 时才激活探测。开关关闭时立即停止探测进程并清理内存态提醒。
3. **显式确认后开录**：即使用户点击浮球气泡中的「开启双轨录音」，**必须严格经过既有 `record` 授权链**：气泡提示「检测到 Teams 正在开会」→ 点击「去开启录音」触发 `recorder.act('start')` 弹出既有 `.mw-modal-mask` 合规告知弹窗（「将录制麦克风和系统声音……请先取得与会者同意」）→ 用户点击「确定开始录音」后走标准 `record('start', { confirmed: true })`。

### 3.2 Windows 侧轻量通话状态探测原理

Microsoft Teams（含新版 `ms-teams.exe` WebView2 与经典版 `Teams.exe`）平时在后台常驻运行，不能仅靠进程名判断开会。采用 **WASAPI 音频会话状态探测 + 进程归属校验** 的零采样本机方案：

1. **主信号 — 麦克风采集会话活跃探测（`IAudioSessionManager2`）**：
   - 获取默认音频采集端点（`eCapture`, `eConsole` 与 `eCommunications`），激活 `IAudioSessionManager2` (`77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F`)，调用 `GetSessionEnumerator()` 遍历 `IAudioSessionControl2` (`bfb7ff88-7239-4fc9-8fa2-07c950be9c6d`)。
   - 对每个会话调用 `GetState(out AudioSessionState state)` 与 `GetProcessId(out uint pid)`：
     - 当 `state == AudioSessionStateActive (1)`，检查 `pid` 对应进程名（或父进程链，兼容 Teams WebView2 子进程 `msedgewebview2.exe`）是否属于 Teams 白名单（`ms-teams`、`teams`、`msteams`）。
     - **优势**：Teams 入会即使用户点击软件内静音（Soft Mute），仍保持对麦克风 WASAPI 采集会话的占用（`State == Active`）；而平时来消息通知音仅走 `eRender` 极短促播放，**不会**触发 `eCapture` Active，误报率极低。
2. **辅助信号（仅听会未授权麦克风场景，可选）**：
   - 若用户设备无麦克风或会议中系统未打开采集会话，可额外探测 `eCommunications` 渲染端点的 `IAudioSessionControl2` 是否有 Teams `Active` 会话。
3. **低资源驻留方式**：
   - 严禁每次轮询冷启动 `powershell.exe` + `Add-Type`（每次编译耗时 ~1s）。
   - 由 `teams-monitor.js` 在 `teamsReminder === true && !activeId` 时拉起单一轻量后台探测 sidecar（编译一次 `TeamsDetector.cs`，每 `4000ms` 轮询一次 COM 会话枚举并在释放 COM 接口后 `Sleep(4000)`，stdout 输出纯布尔 JSON 行 `{"active":true,"pid":1234,"sessionKey":"pid-1234"}`）。当 `teamsReminder === false` 或 `life.signal` aborted 时通过 stdin EOF 立即退出。

### 3.3 防抖、会话标识与静默退避策略

在 `teams-monitor.js`（宿主侧权威状态机）实现如下规则：

1. **进入防抖（Enter Debounce）**：连续 `2` 次采样（间隔 `4s`，累计 `>= 4s~8s`）判定 `active === true`，才置 `detected = true` 并生成本次通话唯一 `callId`（由进程 `pid` + 会话首次进入时间戳生成的本地匿名 UUID，**不关联任何会议信息**）。
2. **离开防抖（Exit Hysteresis）**：连续 `3` 次采样（累计 `>= 12s`）均为 `active === false` 才清除当前 `detected` 状态与 `callId`，防止通话中途切耳机触发二次弹窗。
3. **冷却与忽略退避（Cooldown & Snooze）**：
   - **同场忽略（Dismiss）**：用户点击气泡「忽略」或 `×`，将该 `callId` 记入 `dismissedCallIds`（内存集合），本场通话结束前不再弹出。
   - **全局暂缓（Snooze）**：用户可选「30 分钟内不再提醒」，记录 `snoozeUntil = Date.now() + 30 * 60 * 1000`。
   - **停录后冷却**：任一录音刚结束（`stop` 完成后 `180s` 内），若仍检测到同一场 Teams 通话尚未挂断，自动抑制提醒。
   - **录音中绝对静默**：当 `service.js` `activeId != null`（`starting` / `recording` / `paused`）时，完全抑制 Teams 提醒。

### 3.4 接口契约与 RPC 字段扩展

#### 3.4.1 `index.js` 与 `service.js` 扩展
1. **`index.js` `methods` 扩展**：新增 `'teams_status'`、`'teams_dismiss'`。
2. **新增 RPC 契约**：
   - **`POST /api/meeting-workspace/teams_status`**：
     - Request: `{}`
     - Response `value`:
       ```json
       {
         "enabled": true,
         "supported": true,
         "prompt": {
           "callId": "f47ac10b-58cc-4372-a567-0e02b2c3d479",
           "detectedAt": "2026-12-07T08:15:00.000Z"
         }
       }
       ```
       无提醒时 `prompt: null`；非 Windows 环境返回 `supported: false, prompt: null`。
   - **`POST /api/meeting-workspace/teams_dismiss`**：
     - Request: `{ "callId": "<uuid>", "mode": "call" | "snooze_30m" }`
     - Response `value`: `{ "ok": true, "snoozedUntil": number | null }`
   - **与 `settings` 的联动**：`service.js` 在 `settings()` 保存后（仅当 `teamsReminder` 实际变化时）通知 `teamsMonitor.setEnabled(config.settings.teamsReminder)`；因 `teamsReminder` 不在 `policyKeys` 内，**不中断**正在进行中的转写或纪要生成任务。

#### 3.4.2 前端 `client.js` 联动（`createRecordingStore` + `RecordingOverlay`）
1. `createRecordingStore` `snapshot` 新增 `teamsPrompt: null | { callId, detectedAt }`。
2. 在 `poll()` 中：当 `!live && !snapshot.busy`（且距上次 `teams_status` 查询 `>= 5000ms`）调用 `call(ctx, 'teams_status', {}, read.signal)`（异常静默降级为 `teamsPrompt: null`，绝不影响正常 `pollError` 或录音控制）。
3. `RecordingOverlay` 气泡优先级与渲染：当 `!live && !expanded && !padOpen` 时，优先显示 `readyBubble`（「纪要已生成」），否则若存在 `teamsPrompt` 显示 Teams 开会提醒气泡（含「忽略」「30分钟内不提醒」「开启双轨录音」按钮，点击主按钮先消费提示再调用 `recorder.act('start')` 弹出标准确认框）。

---

## 四、模块三：真实 DSH 宿主 + Windows 真机全链路验收

> **安全总则**：
> - 全部验收必须在**隔离 DSH 数据目录与隔离 Profile**（如 `.gate/workspace-e2e-home`）运行，**严禁接触用户现用生产 DSH 凭据、生产工作区与正式会议音频/文本**；
> - 隔离宿主启动日志包含本机一次性登录 Token，测试脚本只读取 `^dsh web: (http://127\.0\.0\.1:\d+/\?[^\s]+)$` 且在任何错误输出中必须将 URL 脱敏为 `[URL]`，**严禁将完整日志贴入对话、报告或提交 Git**；
> - 真机麦克风/系统声采集必须先取得操作者与同场人员显式授权；**关闭测试浏览器不会停止 Windows sidecar 录音**，任何脚本失败后必须先确认同场 `id` 已停录或立即终止隔离宿主进程。

### 4.1 链路 A：G1 跨页控制回归 + `ui-workspace-live-record.mjs`（实体双轨采集验收）

1. **前置门禁（G1 受控回归）**：在 Windows 上启动隔离 Web 宿主，验证 `aside.mw-float` 在 `Plugins` 页与聊天页固定在右下角可见视口内，展开后「暂停录音」「结束录音」「记手记」「打开会议」在 8s 内可见且可点击。
2. **45–60s 授权实机双轨采集（`scripts/ui-workspace-live-record.mjs --sustain-seconds 50`）**：
   - 运行只读预检 `scripts/windows-audio-preflight.ps1`，确认 `Audiosrv` 为 `Running` 且默认端点激活；戴耳机避免串音。
   - 验证：开录弹窗确认 → 切「Plugins」页从浮球展开并可见「结束录音」→ 返回工作区 → 麦克风基线发音 + 暂停计时冻结（`1.3s` 内增量 `< 50ms`）→ 恢复 + 播放本地 `997 Hz` 正弦波 + 持续 `50s` 无 `stale`/`failed` → 停录后拉取双轨 WAV 校验时长误差 `<= 2ms`、麦克风非 DC 信号、系统声 `997 Hz` 命中 `>= 2` 窗口。
3. **45–90 分钟长会稳定性与崩溃恢复专项**：
   - 连续采集 `45–90` 分钟，中途在第 `10`、`30` 分钟执行耳机热插拔切换，第 `20` 分钟跨页使用 `Alt+N` 记手记 + 暂停/继续；确认无 `stale` 断线、双轨 WAV 可完整本地转写、无残留 `powershell.exe`。
   - 另测强杀 `powershell.exe` sidecar 后重启宿主，确认 `recoverRecording()` 自动恢复至最后 1s 检查点并显示中断提示。

### 4.2 链路 B：G3 真实模型 + 人工审核 + 新对话草稿交接（`ui-workspace-e2e.mjs`）

> **⚠️ Windows 脚本运行器说明**：`scripts/ui-workspace-e2e.mjs` 直接 `import { chromium } from 'playwright-core'`，在 Windows 若仓库无本地 `node_modules/playwright-core`，需配置 `NODE_PATH=%APPDATA%\npm\node_modules\@playwright\cli\node_modules` 或对齐 `ui-workspace-live-record.mjs` 的 `loadPlaywright()` 回退加载。

1. **三档递增执行矩阵**（保持 `allowAudioUpload = false`，仅用 `tests/golden/requirements_review_transcript.txt`）：
   - **档位 1（纯文本隐私边界）**：`--text-only-no-provider` 确认未授权模型外发前原文仅留本机；
   - **档位 2（本地 WAV + SenseVoice + 00:10 证据回听）**：`--wav <sanitized-test.wav> --text-only-no-provider` 验证本地转写、`00:10` 跳转高亮与 `Range 206` 播放；
   - **档位 3（G3 真实模型交接端到端）**：`--setup-opt-in` 登录隔离真实模型，勾选 1 条决策保持 1 条行动项未勾选 → 点击「继续对话」→ 断言新会话 `[data-composer-input]` 包含已勾选决策、排除未勾选行动项、无 `[data-chat-flow-kind="user"]` 自动发送、未出现剪贴板降级按钮。
2. **补充反向测试**：切换模板重生成使 `version` 递增后，旧审核态必须清零且「继续对话」被拒绝；关闭 `allowTranscriptUpload` 后再次点击必须被拒绝。

### 4.3 链路 C：G4 rc.5 Electron Desktop 打包、安装、停用与卸载恢复

1. **源码级打包（`scripts/stage-meeting-bundle.mjs`）**：
   - 从当前最新工作树生成 `.gate/meeting-bundle-*`，同步校验新增模块（如 `teams-monitor.js`）是否已加入 `plugins/meeting-workspace/package.json` 的 `"files"` 数组。
2. **隔离 Desktop Profile 生命周期验收**：
   - 独立 `DSH_HOME` / `DSH_PROFILE` 启动 DSH `0.2.2-rc.5` Electron Desktop：
   - **安装 & 启用**：验证左导航入口、独立工作区、跨页浮球、速记窗拖拽缩放、`Alt+N`、音轨播放与「继续对话」；
   - **活动期退出 / 停用安全清理（阻断级）**：在 `recording` 状态不点停录直接停用插件或关闭 Desktop，确认 **6 秒内** 无 `powershell.exe` 残留，重启并启用后自动恢复已提交检查点 WAV；
   - **停用 & 卸载恢复原生视图**：确认入口与浮球彻底消失、原生 Chat/Plugins/设置 100% 正常且 DevTools 无报错、重新启用保留历史数据。

---

## 五、分阶段任务拆解、并行分工、验收命令与 Gate 准出标准

### 5.1 分阶段任务拆解（P0 / P1 / P2）

- **P0（首发阻断级）**：
  - `P0-1`：G1 浮球跨页真机终验（Windows 隔离 rc.5 Web & Desktop）；
  - `P0-2`：`WindowsRecorder.cs` + `recorder.js` 热切换（`IMMNotificationClient` + 重采样适配）、48kHz/2ch 上限防 4 GiB、QPC 校准、缓冲池化与结构化错误码映射；
  - `P0-3`：`ui-workspace-live-record.mjs`（50s 授权双轨）+ 45–90m 模拟长会压测（含热插拔）+ 强杀崩溃恢复验证；
  - `P0-4`：`ui-workspace-e2e.mjs`（隔离模型 G3 审核交接 + 版本失效/撤回外发反向测试）；
  - `P0-5`：`stage-meeting-bundle.mjs` + rc.5 Electron Desktop 安装/启用/活动期退出/停用/卸载全生命周期验收。
- **P1（体验闭环推荐纳入）**：
  - `P1-1`：Microsoft Teams 开会提醒全链路（`TeamsDetector.cs` + `teams-monitor.js` + `teams_status`/`teams_dismiss` RPC + `RecordingOverlay` 气泡防抖冷却）；
  - `P1-2`：`telemetry` 实时电平驱动 `VolMeter`；
  - `P1-3`：`stage-meeting-bundle.mjs` 增加 `package.json` `files` 引用完整性校验与 `manifest-sha256.json`。
- **P2（按试用反馈演进，不阻塞首发）**：
  - `P2-1`：Windows 跨应用置顶独立控录浮窗 / 系统托盘；
  - `P2-2`：超长会（>2 小时）自动无损分片（`part-001.wav`）；
  - `P2-3`：DSH `@会议` Agent 只读 Tools 接入。

### 5.2 并行分工建议（从 `feat/openspec-uiux-mvp` 拉分支）

| 并行泳道 | 负责模块与文件边界 | 接口锁死约束 | 优先验证目标 |
|---|---|---|---|
| **泳道 A｜Windows 原生采集加固** | `native/WindowsRecorder.cs`、`native/recorder.ps1`、`recorder.js`、`native/recorder-*.test.*`、`service.js` (`safeError`) | 保持 `createRecorder()` 返回接口、`recorder-checkpoint.json` `version: 1` 及 stdout 原前缀兼容 | 45-90m 长会、热切换恢复、错误码单测 |
| **泳道 B｜Teams 开会探测与气泡联动** | `native/TeamsDetector.cs`、`native/teams-detector.ps1`、`teams-monitor.js`、`package.json`、`index.js`、`service.js` (`teams_*`)、`client.js` | 复用 `settings.teamsReminder` 与 `record('start', { confirmed: true })`；不改动 `policyKeys` | 无硬件单测 + Teams 真实通话气泡触发 |
| **泳道 C｜真机 E2E 与真实模型 QA** | `ui-workspace-live-record.mjs`、`ui-workspace-e2e.mjs`、45-90m 模拟长会 | 使用独立隔离 `DSH_HOME` 与脱敏 Golden；失败后先确认停录 | G1 → G3 → 协同泳道 A 跑 G2 |
| **泳道 D｜Desktop 打包与生命周期** | `scripts/stage-meeting-bundle.mjs`、`package.json` (`files`)、rc.5 Electron Desktop 隔离 profile | 所有打包必须来自最新合并工作树，同步验证新文件入包 | G4 安装、活动期退出、停用与卸载恢复 |

### 5.3 标准验收命令清单（PowerShell / Windows）

```powershell
# 1. C# 原生采集器纯编译校验 & 检查点争用专项测试（无设备）
powershell.exe -NoProfile -NonInteractive -MTA -ExecutionPolicy Bypass -File plugins/meeting-workspace/native/recorder.ps1 -CompileOnly
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File plugins/meeting-workspace/native/recorder-checkpoint.test.ps1

# 2. Node 全部自动化单测 + Python 守卫 + OpenSpec Gate
node --test tests/meeting-engine.test.mjs tests/meeting-host.test.mjs tests/meeting-workflow.test.mjs tests/meeting-ui-overlay.test.mjs plugins/meeting-workspace/native/recorder-health.test.js plugins/meeting-workspace/native/recorder-recovery.test.js
python -B -X utf8 -m unittest discover -s tests -p test_meeting_guard.py
python -X utf8 scripts/run_gate.py run --run-id gate-windows-verify
python -X utf8 scripts/run_gate.py archive-check --report .gate/gate-windows-verify/report.json

# 3. 硬件音频端点只读预检
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/windows-audio-preflight.ps1

# 4. G2 授权实体双轨短采与跨页回归（5s 冒烟 + 50s 正式验收）
node scripts/ui-workspace-live-record.mjs --log <isolated-host.log> --confirm-authorized-live-audio --sustain-seconds 5
node scripts/ui-workspace-live-record.mjs --log <isolated-host.log> --confirm-authorized-live-audio --sustain-seconds 50

# 5. G3 本地基线 & 真实模型新对话交接 E2E（按需设置 NODE_PATH 指向全局 playwright-core）
node scripts/ui-workspace-e2e.mjs --log <isolated-host.log> --text-only-no-provider
node scripts/ui-workspace-e2e.mjs --log <isolated-host.log> --wav <sanitized-test.wav> --text-only-no-provider
node scripts/ui-workspace-e2e.mjs --log <isolated-host.log> --setup-opt-in

# 6. G4 从当前源码生成 Desktop Staging Bundle
node scripts/stage-meeting-bundle.mjs
```

### 5.4 Gate 准出标准（Release Exit Criteria）

1. **自动化门禁全绿**：C# `-CompileOnly`、`recorder-checkpoint.test.ps1`、Node 全量单测（含新增热切换/错误码/Teams 状态机测试）、Python `test_meeting_guard.py`、`run_gate.py run` + `archive-check` 全部 `PASS`。
2. **G1 跨页浮球**：Windows Web 与 Desktop 下切至 `Plugins`/Chat 页 8s 内可展开并操作 `暂停`/`继续`/`结束`/`记手记`。
3. **G2 实采与长会**：`ui-workspace-live-record.mjs --sustain-seconds 50` 全通过；45–90m 模拟长会含热切换与崩溃恢复通过；无僵尸 `powershell.exe`。
4. **G3 真实模型交接**：隔离账号 + 脱敏 Golden 跑通 `--setup-opt-in`，草稿仅含已审项且未自动发送；版本递增与撤回外发反向测试通过。
5. **G4 Desktop 生命周期**：`stage-meeting-bundle.mjs` 打包安装到隔离 rc.5 Desktop 通过，活动期停用/关闭 6s 内清理子进程并可恢复检查点，停用/卸载完全恢复原生视图。
6. **隐私与安全零违规**：未提交 `.gate/`、真实会议音频/转写、宿主日志或登录 Token；Teams 提醒无自动偷录。
