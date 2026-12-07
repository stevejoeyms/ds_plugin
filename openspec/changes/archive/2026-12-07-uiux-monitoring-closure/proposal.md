# Proposal: uiux-monitoring-closure

**威胁模型档位**：`T1 单人本机受信任桌面环境`（本地 Windows DSH Electron 宿主 + 本地 sidecar 进程；用户自持外部 ASR API Key；无公网多租户暴露）。

## 为什么做（Why）

`0.2.2` 合入双轨采集加固与 Teams 提醒后，现场评审与静态审计仍暴露出三类影响日常可用性的闭环缺口：（1）页面与浮层存在 P0/P1 兼容性与可观测性盲区（Popover 裁剪溢出、双轨与磁盘遥测在 UI 丢失、速记窗错误静默、窄屏布局挤压、设置页静默失败与脏状态丢失）；（2）外部 ASR 仅支持 `/audio/transcriptions`，不兼容阿里云百炼 `compatible-mode/v1`（`qwen3-asr-flash`）的 `/chat/completions` + `input_audio` 协议，且缺少连通性探测与 Settings UI E2E；（3）现有悬浮胶囊仅固定在 DSH DOM 内，用户切换至 Teams/PPT 或最小化 DSH 主窗后即被遮挡，需要按 DSH 插件模式提供跨应用桌面置顶小窗能力。

## 可观测结果（What Changes）

1. **插件原生桌面置顶小窗（`Document Picture-in-Picture`）**：在 `client.js` `RecordingOverlay` 中新增「桌面置顶」按钮，通过 `window.documentPictureInPicture.requestWindow` + `ReactDOM.createPortal` 将同一份 React 状态（计时、双轨电平、控录、速记、Teams 提醒）置顶渲染至系统级独立小窗；若宿主 Electron 禁用或不支持则给出内联提示并无损回退应用内浮层。
2. **UI/UX 兼容性与可观测性闭环（P0/P1）**：修复纪要 Popover 裁剪/视口溢出/Esc 与外部点击关闭；实现浮球拖拽与三态互斥、最小化直达胶囊、速记独立报错、`micRms`/`sysRms` 双轨电平与磁盘余量、`get` 瞬时抖动容错、窄屏设置导航与抽屉遮罩、Settings 脏退出拦截、本地 ASR 进度与 Teams 故障暴露、队列/导入进度、`SPEAKER_LINE` 精确匹配及播放条拖拽/键盘寻址。
3. **外部 ASR 双协议扩展、连通性探测与 UI E2E**：支持 `externalAsrProtocol`（`auto` / `openai-transcriptions` / `openai-chat-audio`），兼容 `/audio/transcriptions` 与百炼 `compatible-mode/v1` `/chat/completions` + `input_audio`，新增零落盘、Key 脱敏的 `test_external_asr` 探测 RPC 及 Settings `external-api` Playwright E2E。

## Out of Scope

- macOS（`darwin`）双轨录音 sidecar 与 Mac Teams 探测（本次明确忽略）。
- Windows 原生 C# UI 浮窗 sidecar（`DesktopOverlay.cs`，遵从 DSH 插件前端统一承载 UI 的模式）。
- P2-2 >2 h 自动无损分片、P2-3 `@会议` 只读 Tools，以及仅能在实体 Windows 硬件/Electron Desktop 上执行的真机验证（标记为 `Windows Hardware-Gated`）。
