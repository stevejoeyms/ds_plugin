# endpoint-audio-bridge

## Why

2026-12-14 Citrix VDI 实测取证表明：在开启 Citrix HDX Teams 优化（`ms-teams.exe` 加载 `CtxWsApi64.dll`，虚拟声卡全部由 `ctxad.sys` 提供）的 VDI 环境下，Teams 对端语音完全绕过 VDI 内部 Windows 音频引擎，直接经由 HDX 虚拟通道送达用户本地物理机耳机。VDI 内部任何基于 Windows 音频栈的采集方案（WASAPI loopback、进程级回环、虚拟声卡）均只能录到 0 帧，而本地测试音却能正常通过，且 `OutputFollow` 在零包场景下会静默或误报「请确认系统未静音」。

同时，方案必须保持**通用性**与**现有 UI/UX 不变**：
- 普通物理机与非旁路环境继续零开销走原生双轨 WASAPI 采集；
- VDI、远程桌面或多端分离场景下，可通过通用「本机伴侣桥接（Endpoint Companion Bridge）」在物理机采集系统声音并自动回传/对齐到同一场会议；
- 当桥接不可用时，支持把第三方本地录音（如 Audacity / OBS / 系统录音机）直接补录/合入既有会议或导入转写，不新增独立页面或复杂向导。

## What Changes

1. **通用运行环境与 HDX 旁路诊断（不破坏普通 PC）**：
   - 新增只读环境探测（`VdiEnvironment.cs` / `environment.js` 集成），区分 `vdiProvider`（`citrix` / `none` / `unknown`）、`hdxEvidence`（`ctxad.sys`、`CtxWsApi64.dll` 等）与 `bypassAssessment`（`unknown` / `suspected` / `corroborated`）。
   - 新增结构化诊断码 `RECORDER_VDI_HDX_BYPASS`、`RECORDER_BRIDGE_LOST`、`RECORDER_BRIDGE_SYNC_DEGRADED`；在确认或高度怀疑 HDX 旁路且系统轨 0 有效帧时，于既有告警条准确提示，不再误导用户「系统未静音」。
2. **通用外部端点伴侣桥接（Endpoint Bridge）**：
   - 新增 `package/endpoint-bridge.js` 与 `package/recording-reconcile.js`，支持通过任意约定的共享目录（如 Citrix Client Drive Mapping `\\\\Client\\...` 或本地/网络共享目录）以版本化、幂等、带租约的目录协议编排物理机伴侣进程。
   - `recorder.js` 保持对外接口（`start` / `pause` / `resume` / `stop` / `recover` / `elapsedMs` / `health`）不变，内部支持在 `endpointBridge` 启用且就绪时作为**复合录音器**（本地麦克风 + 远端伴侣系统轨），将伴侣实时电平（`sysRms`、`sysSilentMs`、`diskFreeMb`）无缝喂给现有悬浮控制条与桌面置顶胶囊。
   - 停止录音时引入发布屏障（Publication Barrier）：在伴侣音频回传、时间轴对齐校验与 `bridge-session.json` 落盘完成前不提前触发 ASR；独立保留断点恢复能力。
   - 提供零管理员权限、免安装的物理机伴侣启动器（`package/companion/dsh-companion.ps1` + `.cmd`，复用 WASAPI `OutputFollow` 回环引擎）。
3. **第三方本地录音与补录兜底（Attach System Audio）**：
   - 在 `service.js` 增加 `attach_system_audio` 能力（HTTP/RPC），允许将物理机第三方软件（Audacity / OBS Studio / Windows 录音机 / QuickTime）录制的音频合入/替换一场系统轨为 0 帧的既有会议并重新触发转写与纪要，同时保留原麦克风轨与手记。
4. **设置兼容与现有 UI/UX 保持**：
   - 悬浮窗、桌面置顶胶囊、主工作区、录音按钮交互保持零结构改动；`settings.json` 仅新增可选 `endpointBridge` 配置（`mode: 'auto' | 'off' | 'required'`，`root` 目录），默认 `auto` 对普通用户完全无感。

## Impact

- 受影响能力：`audio-capture`。
- 不改：悬浮控制三态与操作条布局、设置页信息密度、普通非 VDI 物理机的现有 WASAPI 双轨采集与 checkpoint v1 校验逻辑。
- 兼容性：未配置或未检测到伴侣/VDI 旁路时行为与 0.3.x 完全一致；现有 checkpoint v1 恢复路径原样保留。
- 风险与验证门禁：物理机真实 Teams HDX 语音捕获、企业 Citrix CDM `\\\\Client\\` 读写权限与吞吐需在目标 Windows + Citrix 实机验证（见 `tasks.md` 实机门禁项）。
