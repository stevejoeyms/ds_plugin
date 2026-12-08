# Proposal: Windows 本机 ASR 模型下载与离线推理闭环（sherpa-onnx + SenseVoice-Small INT8）

## Why
1. **宿主未启用本机语音服务**：实测 `DeepSeek Harness.app (0.2.2-rc.5)` 默认未启用 `speechToText`（`sensevoice-local` 返回 `unavailable`），导致用户在「转写与模型」点击「准备本机转写模型」无法获取离线转写能力。
2. **16GB Windows 办公本适配**：社区实践表明 `sherpa-onnx` + `SenseVoice-Small (INT8)` 体积仅 ~230 MB、运行时内存 ~400–600 MB、纯 CPU 可达 20x+ 实时倍速，且中文（附带英文）精度显著优于同体积 Whisper Small，无需安装 Python。

## What Changes
- 新增插件托管的 Windows 本机 ASR 下载与推理模块 [local-asr.js](plugins/meeting-workspace/local-asr.js)（纳入 `package.json` `files`）：
  - 在不撑大插件安装包体积的前提下，于用户主动点击「下载本机转写模型」时，优先从 **ModelScope / 国内镜像**（并支持 GitHub Release 兜底及离线本地压缩包/目录导入）下载 `SenseVoice-Small (INT8)` 模型与 `sherpa-onnx` Windows x64 CLI 运行时至插件私有数据目录。
  - 支持流式进度上报、取消下载、临时目录原子校验与失败清理，以及 16kHz 单声道 WAV 切片的离线转写推理。
- 当 DSH 宿主 `speechToText` 未启用 `sensevoice-local` 时，[host-engine.js](plugins/meeting-workspace/host-engine.js)、[index.js](plugins/meeting-workspace/index.js) 与 [client.js](plugins/meeting-workspace/client.js) 无缝衔接插件托管的 Windows 本地下载、取消、本地导入与离线转写。

## Out of Scope
- macOS / Linux 平台的插件自托管二进制下载（本次按用户要求优先覆盖 Windows x64；非 Windows 且宿主未启用时保持明确提示）。
- 修改 DSH 宿主内置 `speechToText` 服务或随插件包直接内置 230 MB 模型权重。
