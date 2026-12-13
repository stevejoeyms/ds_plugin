# OpenSpec Instructions — 会议助手插件

本目录按 OpenSpec 规格驱动流程管理 dsh-meeting-workspace 插件的变更。

## 目录结构
- `project.md` — 项目上下文（技术栈、约定、约束）
- `specs/<capability>/spec.md` — 已部署能力的当前真相（归档后合入）
- `changes/<change-id>/` — 进行中的变更提案
  - `proposal.md` — Why / What Changes / Impact
  - `tasks.md` — 实施清单（勾选即进度）
  - `design.md` — 技术决策（可选，跨模块/有风险时必需）
  - `specs/<capability>/spec.md` — 规格增量（ADDED/MODIFIED/REMOVED Requirements）

## 规格写法
- 需求用 SHALL/MUST 表述，每条需求至少一个 `#### Scenario:`（WHEN/THEN）
- 增量头部：`## ADDED Requirements` / `## MODIFIED Requirements` / `## REMOVED Requirements`
- 场景必须可验证；禁止无场景的需求

## 工作流
1. 提案：创建 changes/<id>/，写 proposal + tasks + spec deltas（必要时 design）
2. 实施：按 tasks 勾选；代码与规格同步演进
3. 验证：单测 + 真机闭环证据记入 tasks
4. 归档：部署验证通过后，把 deltas 合入 specs/，变更目录标记 archived

## 当前状态
- add-audio-device-control：已归档（changes/archive/2026-12-11-add-audio-device-control），规格合入 specs/audio-capture 与 specs/meeting-notes；发布版本 0.2.11（已在运行中的 DSH 热重载生效并终验）
- fix-audio-device-test-refresh：已归档（changes/archive/2026-12-11-fix-audio-device-test-refresh），新增「设备测试面板交互」需求并合入 specs/audio-capture；发布版本 0.2.13（热重载后真机验证：静置 20 s 仅 1 次 audio_devices、按钮三态、停止测试可中止）
- add-builtin-test-tone：已归档（changes/archive/2026-12-11-add-builtin-test-tone），新增「设备测试内置提示音」需求并合入 specs/audio-capture；发布版本 0.2.14（真机：sysRms 0 → 0.4053，GUI 显示「系统声音有声音 ✓ / -8 dB」）
- split-per-track-device-test：已归档（changes/archive/2026-12-11-split-per-track-device-test），新增「按音轨分别测试设备」需求并合入 specs/audio-capture（同时改写「设备测试面板交互」「设备测试内置提示音」中指向合测按钮的场景）；发布版本 0.2.17（宿主侧真机：单测系统轨 sysRms=0.3919、testTone.played=true；单测麦克风轨 sysRms=0 互不影响；单测 22/22）
- fix-system-audio-endpoint-truthfulness：已归档（changes/archive/2026-12-11-fix-system-audio-endpoint-truthfulness），改写「设备测试内置提示音」「系统静音主动告警」并新增「系统声音测试结果自检」合入 specs/audio-capture；发布版本 0.2.18（真机取证：SoundPlayer 无法选端点，提示音实际从 Jabra 播放却在对 Realtek 采集，旧链路因此假绿；修复后 -PlayTone 由 WASAPI 渲染到采集端点，testTone.endpointId === open.sysEndpointId、matchesCapture=true；无提示音测试 sysRms 由 0.39 归零；系统轨四态告警新增 RECORDER_SYSTEM_NO_PACKETS / SYSTEM_ENDPOINT_UNUSED；单测 26/26）
- fix-system-audio-endpoint-following：已归档（changes/archive/2026-12-11-fix-system-audio-endpoint-following），新增「进程级采集」策略与 UI 引导、改写「系统声音采集策略」「系统静音主动告警」合入 specs/audio-capture；发布版本 0.2.20（真机 E2E：Edge audio PID 3344 sysRms=0.212 WAV peak=0.3006；根因 IAgileObject + bufferDuration=200ms + playback-before-mic 顺序；单测 31/31）
- follow-all-outputs：已归档（changes/archive/2026-12-13-follow-all-outputs），系统声音默认监听全部输出、支持热插拔并混流，发布版本 0.3.0；后续按用户澄清将静音提示改为短句、有声自动解除并允许重触发（system-sound-resumed），复验 37/37 与 sidecar 编译通过。
- direct-asr-release-downloads：已归档（changes/archive/2026-12-13-direct-asr-release-downloads），发布版本 0.3.0；模型与 CLI 通过 GitHub Release 下载，SHA-256 校验。
- simplify-meeting-ui：已归档（changes/archive/2026-12-13-simplify-meeting-ui），发布版本 0.3.0；应用内与桌面置顶悬浮控制一致，设置页精简；完成部署与真机验证。
