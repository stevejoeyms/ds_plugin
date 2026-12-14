# audio-capture 规格增量 — 通用端点伴侣桥接与 HDX 旁路诊断

## ADDED Requirements

### Requirement: 通用虚拟化与音频旁路环境诊断
系统 SHALL 以只读方式采集录音运行环境证据（`vdiProvider`、`hdxEvidence`、`bypassAssessment`），不得自动修改系统或会议软件注册表。
在普通非旁路环境中，系统 MUST 保持既有双轨 WASAPI 采集行为不变。
当检测到 Citrix VDI 音频重定向特征且 Teams 加载了 HDX 集成模块，同时系统声音轨持续 ≥ 20 s 未收到非静音包（包括 `OutputFollow` 模式下 0 包）且未连接健康的外部伴侣桥接时，系统 SHALL 发出 `RECORDER_VDI_HDX_BYPASS` 告警，并在设备测试结果中附带环境诊断信息，不得仅提示「系统未静音」。

#### Scenario: 普通物理机保持零开销原生双轨
- **WHEN** 用户在普通 Windows 物理机（无 VDI 重定向驱动且未强制启用伴侣桥接）开始录音
- **THEN** 系统 SHALL 直接使用本地 WASAPI 双轨采集与 checkpoint v1，不触发任何伴侣等待或 VDI 旁路告警

#### Scenario: VDI HDX 旁路零包触发准确告警
- **WHEN** 环境存在 Citrix 音频重定向证据与 Teams HDX 模块，且录音中系统轨持续 20 s 零非静音包而麦克风轨活跃、伴侣未连接
- **THEN** 系统 SHALL 发出 `RECORDER_VDI_HDX_BYPASS` 用户级告警，明确指出音频可能被远程直通且需要本机录音助手或本地补录

#### Scenario: VDI 本地测试音通过但提示 HDX 限制
- **WHEN** 用户在检测到 Citrix HDX 集成的 VDI 环境执行 `audio_test` 且内置提示音测得有效电平
- **THEN** 返回结果 SHALL 保留原有电平判定并携带 `environment.vdiHdxOptimized` 诊断，提示该测试仅验证虚拟声卡本地播放

### Requirement: 通用外部端点伴侣桥接（Endpoint Bridge）
系统 SHALL 支持可选的 `endpointBridge` 配置（`mode`: `'off' | 'auto' | 'required'`，`root`: 桥接共享目录），默认 `auto`。
当 `endpointBridge` 就绪且当前环境需要或配置使用外部端点采集时，`recorder` SHALL 作为复合会话运行：保留既有对外接口与 UI/UX 形态不变，本地采集麦克风轨，并通过版本化、幂等、带租约的共享目录协议编排物理机伴侣采集系统声音轨，将伴侣心跳中的 `sysRms`、`sysSilentMs` 与 `diskFreeMb` 汇总到既有遥测流中。

#### Scenario: 伴侣在线时无感双轨录音
- **WHEN** 物理机伴侣已就绪且 `endpointBridge` 为 `auto` 或 `required`（VDI HDX 旁路场景或显式启用）
- **THEN** 用户按原有方式点击「开始录音」后，系统 SHALL 自动下发带唯一 `sessionId` 与 `generation` 的 `start` 命令，并把伴侣心跳电平实时反映到现有操作条与桌面置顶胶囊

#### Scenario: 伴侣通信中断与租约过期保护
- **WHEN** 录音过程中伴侣心跳超时或桥接目录不可达
- **THEN** 系统 SHALL 丢弃过期遥测、发出 `RECORDER_BRIDGE_LOST` 告警且不中断本地麦克风录制；伴侣侧在租约过期后 SHALL 自动安全停止并保留已落盘音频

#### Scenario: required 模式下伴侣缺失拒绝盲目开录
- **WHEN** `endpointBridge.mode` 为 `'required'` 但桥接目录不可达或伴侣未在线
- **THEN** `recorder.start()` SHALL 拒绝启动并给出可操作错误，不创建残缺录音目录

### Requirement: 伴侣音频回传对齐与发布屏障
使用外部端点伴侣的会议在停止录音后，系统 MUST 通过发布屏障等待伴侣音频回传、RIFF 完整性校验与时间轴对齐完成，方可将会议置为 `queued` 并启动 ASR 转写；任何阶段失败不得销毁唯一可恢复音轨，且必须保持既有 checkpoint v1 本地双轨恢复路径向后兼容。

#### Scenario: 回传未完成前不提前启动 ASR
- **WHEN** 用户停止一场使用伴侣桥接的录音，此时本地麦克风已落盘但伴侣 `system-playback.wav` 仍在拷贝校验中
- **THEN** 会议状态 SHALL 保持过渡态而不进入 `queued`，直到伴侣音轨校验对齐写入会议目录后才启动转写

#### Scenario: 回传校验失败保留已录内容并可恢复
- **WHEN** 伴侣音频回传中断或 WAV 头校验失败
- **THEN** 系统 SHALL 保留已落盘的本地麦克风轨与桥接原始产物，持久化告警，不得静默丢弃音轨或覆盖有效音频

### Requirement: 第三方本地录音补录合入既有会议
宿主 SHALL 提供 `attach_system_audio` 能力，允许为一场系统声音轨为空或缺失的既有会议导入/合入外部录制的音频文件（WAV/MP3/M4A/MP4/WebM），保留原麦克风轨与会中手记并重新触发转写与纪要流程。

#### Scenario: 为 VDI 缺轨会议补录物理机第三方录音
- **WHEN** 用户使用物理机第三方软件（如 Audacity / OBS / 系统录音机）录下系统声音并调用 `attach_system_audio` 合入一场系统轨 0 帧的会议
- **THEN** 宿主 SHALL 校验文件格式并写入该会议目录作为 `system` 音轨，保留原麦克风轨与手记，并将会议重新入队转写与生成纪要
