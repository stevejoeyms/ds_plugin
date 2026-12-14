# Design — Universal Endpoint Audio Bridge & VDI HDX Diagnostics

## 1. 设计目标与通用性原则

1. **通用优先，非 VDI 专用**：任何机器（普通 Windows PC、无管理权限企业终端、Citrix/AVD VDI）均使用同一套 `recorder.js` 门面与 `service.js` 生命周期。普通 PC 上 `endpointBridge` 默认不激活，继续使用零开销的本地 WASAPI 双轨采集与 checkpoint v1。
2. **UI/UX 零结构改动**：工作区、操作条、桌面置顶胶囊、录音确认流程维持原样；仅在现有告警条、设备测试结果条与可选高级设置字段中体现桥接状态或 HDX 旁路提示。
3. **证据驱动诊断**：区分「环境特征（`ctxad.sys` + `CtxWsApi64.dll`）」与「实际采集失效（系统轨 0 非静音包 + 麦克风活跃/通话存在）」，不把 VDI 本地测试音成功误判为 Teams 可采集，也不把普通安静会议误报为 HDX 旁路。
4. **发布屏障与数据安全**：分布式采集下，`microphone.wav` 与伴侣 `system-playback.wav` 各有独立单调时钟与断点；未完成回传与对齐前不得进入 ASR `queued`，且任何异常均不覆盖或删除唯一可恢复音轨。

## 2. 架构边界

```text
  [普通物理机]
    UI / Capsule ──▶ service.js ──▶ recorder.js ──▶ WindowsRecorder.cs (Mic + System WASAPI)
                                                      └─ checkpoint v1 ──▶ ASR

  [VDI / 多端分离（endpointBridge 激活）]
    UI / Capsule ──▶ service.js ──▶ recorder.js (Composite Session)
                                      ├─▶ WindowsRecorder.cs (Local Mic)
                                      └─▶ endpoint-bridge.js ──▶ 共享目录 (CDM \\Client\... / 本地路径)
                                                                      ▲
                                                                      │ 轮询命令 + 心跳 + 回传 WAV
                                                              dsh-companion (物理机零提权)
                                                                └─ WASAPI OutputFollow
```

## 3. A — 运行环境与 HDX 旁路诊断

- **环境探测（`VdiEnvironment.cs` / `teams-monitor` / `recorder.js`）**：
  - 只读检查驱动/服务/进程模块，不注入、不修改任何注册表：
    - `citrixAudioDriver`: 注册表或驱动枚举存在 `ctxad` / `CtxAudioSrv`
    - `teamsCitrixModule`: `ms-teams.exe` / `Teams.exe` 进程加载 `CtxWsApi64.dll`（若因权限受限无法枚举模块则返回 `null`）
    - `vdiProvider`: `'citrix' | 'none' | 'unknown'`
    - `bypassAssessment`: `'unknown' | 'suspected' | 'corroborated'`
- **告警逻辑**：
  - 在 `OutputFollow`（`isFollow`）或普通模式下，若 `bypassAssessment` 为 `suspected` 或 `corroborated`，且系统轨持续 ≥ 20 s 无任何非静音包而麦克风轨活跃，且当前未连接健康伴侣，则发出 `RECORDER_VDI_HDX_BYPASS`（代替或抑制误导性的 `RECORDER_SYSTEM_SILENT`）。
  - 提示音自检保留原有行为，但在 `vdiHdxOptimized` 证据存在时，`audio_test` 结果附带 `environment` 字段提示「本地测试音仅验证 VDI 内部声卡，若 Teams 走 HDX 直通仍需伴侣或本地录制」。

## 4. B — 通用伴侣桥接协议（`endpoint-bridge.js`）

### 4.1 目录布局与版本化消息

```text
<bridgeRoot>/
  availability.json          # 伴侣在线心跳、能力、端点名、最后更新时间
  sessions/<sessionId>/
    request.json             # 会话创建、generation、授权租约 TTL
    commands/
      000001-start.json      # 不可变编号命令，幂等执行
      000002-pause.json
      000003-resume.json
      000004-stop.json
    acknowledgments/
      000001.json
    heartbeat.json           # 伴侣实时 sysRms / sysSilentMs / capturedFrames / diskFreeMb / state
    result.json              # 停止后汇总：frames / sampleRate / channels / sha256 / startedAtUtc / stoppedAtUtc
    system-playback.wav      # 伴侣落盘音频
```

- **幂等与防乱序**：命令按 `sequence` 单调递增；重复 `start` 返回既有确认；`stop` 优先级高于挂起的 `pause`/`resume`；过期 `generation` 或过期租约的心跳直接丢弃。
- **隐私与租约**：伴侣仅在收到显式 `start` 命令后才开启 WASAPI 采集，且每次心跳续约；若 VDI 失联超过租约上限（默认 30 s 无续约），伴侣自动停止并保留已录片段等待人工处理。
- **I/O 隔离与超时**：所有对 `<bridgeRoot>`（可能是 UNC 路径 `\\\\Client\\...`）的探测与读写必须带超时上限，避免阻塞 Node 事件循环或音频采集线程。

### 4.2 时钟对齐与发布屏障（`recording-reconcile.js`）

- 物理机与 VDI 各自维护独立单调时钟，不假设两者 QPC 可直接比较。
- `recording-reconcile.js` 负责：
  1. 校验远端 `system-playback.wav` RIFF 头与采样计数完整性；
  2. 根据握手/起止 UTC 时间戳与 VDI `elapsedMs` 计算起始偏移与段时长；
  3. 仅当偏差在安全范围内写入目标会议目录 `system-playback.wav`，偏差过大时保留音频并标记 `RECORDER_BRIDGE_SYNC_DEGRADED`；
  4. 写入 `bridge-session.json` 记录对齐质量与原始校验信息，不放松现有 checkpoint v1 对本地双轨 WAV 的严格校验。
- **发布屏障**：`service.js` 在 `stop` 后若存在进行中的桥接回传，会议状态停留在 `stopping`（或恢复阶段）直至回传与对齐完成（或明确超时降级为单轨并附告警）才进入 `queued` 触发 ASR。

## 5. C — 第三方软件调研与兜底矩阵

| 方案 | 能否捕获 HDX 优化 Teams | 是否需要 VDI 管理员权限 | 自动化程度 | 适用场景与结论 |
|---|---|---|---|---|
| VDI 内 WASAPI 回环（现有） | 否（0 帧） | 否 | 全自动 | **普通物理机主方案**；VDI 非优化模式可用 |
| VDI 虚拟声卡（VB-Cable / VoiceMeeter） | 否（需先关 HDX） | 是（驱动安装） | 中 | 企业 `IsAdmin=False` 下不可行，停止投入 |
| 修改 Teams/Citrix HDX 开关（`HKCU MSTeamsRedirSupport=0` / 租户策略） | 仅旧 WebRTC 可能生效；New Teams SlimCore 由租户 `CsTeamsVdiPolicy` 控制 | 否（HKCU）/ 需 IT（租户） | 低 | 仅作可控排查项，**禁止插件自动改注册表** |
| Teams 原生录制 / 实时字幕 UIA | 是（云端/客户端） | 否 | 中（受策略/字幕开关限制） | 依赖 IT 策略或全员可见录制提示，不产生本地音频 |
| 物理机第三方录音（Audacity / OBS Studio / Windows 录音机 / Mac QuickTime） | 是（需实机确认耳机端口） | 物理机通常免提权或自带 | 手动 | **即时可用兜底**：配合本变更的 `attach_system_audio` 补录合入既有会议 |
| **通用伴侣桥接（`dsh-companion`）** | **是（复用 OutputFollow）** | **否（便携运行）** | **全自动（无感）** | **长期首选通用方案**：不改现有 UI/UX，直接提供实时电平与自动合入 |

## 6. 分阶段交付

1. **阶段 1（本仓库可独立实现与自动化验证）**：
   - 环境/HDX 旁路只读检测与诊断码（`VdiEnvironment.cs` + `recorder-errors.js` + `recorder.js` + `service.js`）
   - 通用桥接协议与状态机（`endpoint-bridge.js`）、时间轴校验与发布屏障（`recording-reconcile.js`）
   - 已有会议补录系统音轨接口（`attach_system_audio`）
   - 物理机便携伴侣启动器（`package/companion/dsh-companion.ps1` + `.cmd`）
   - 完整单元测试与假伴侣集成测试（`node run-tests.mjs`）
2. **阶段 2（Windows + Citrix VDI 实机门禁）**：
   - 验证物理机 `OutputFollow` 捕获 HDX Teams 语音
   - 验证企业 VDI `\\\\Client\\` 读写权限、延迟与传输速率
   - 实机端到端走通 录音 → 回传对齐 → SenseVoice → 纪要生成
