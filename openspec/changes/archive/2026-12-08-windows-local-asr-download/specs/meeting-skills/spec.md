## ADDED Requirements

### Requirement: Windows 插件托管本机 ASR 下载、离线导入与推理 (REQ-MS-14)
当 DSH 宿主未启用内置 `speechToText`（`sensevoice-local`）且运行于 Windows x64 环境时，插件 MUST 通过 [local-asr.js](plugins/meeting-workspace/local-asr.js) 提供单实例、可取消、带进度上报的 `sherpa-onnx` + `SenseVoice-Small (INT8)` 下载与离线导入能力（优先 ModelScope / 国内镜像，支持 GitHub Release 与本地路径兜底），并在就绪后直接执行本地 16kHz WAV 切片转写。

#### Scenario: SC-MS-14-A 本机模型下载、进度取消与原子落盘
- **AC-30（正常下载与就绪）**: **WHEN** Windows 环境宿主未启用 `speechToText`，用户在设置页点击「下载本机转写模型（~230 MB）」（可选指定镜像或默认 ModelScope/GitHub 回退源）
  - **THEN** 后端 MUST 启动单实例异步下载（重复触发不并发开第二个下载任务），通过 `status` 轮询实时暴露 `downloading` / `extracting`、`percent`（0–100）、`downloadedBytes`、`totalBytes`，并在校验 `model.int8.onnx`、`tokens.txt` 与 `sherpa-onnx-offline.exe` 完整落盘后进入 `ready` 态；随后使用 `sensevoice-local` 导入或录制音频 MUST 调用本地 `sherpa-onnx-offline.exe` 完成转写而不外发任何音频。
- **AC-31（取消、断网失败与本地导入反例）**: **WHEN** 下载过程中用户点击「取消下载」、或下载源返回 HTTP 非 2xx / 校验缺失必要文件 / 传入不存在的本地导入路径
  - **THEN** 系统 MUST 立即中止网络请求、清理 `.part` / 临时暂存目录、保持已就绪模型不被破坏（无残留半成品伪装为 `ready`），并向界面返回可重试的中文失败/取消状态；当传入包含合法文件的本地目录或归档路径时 MUST 支持离线导入就绪，且非 Windows 平台（宿主未启用时）MUST 显式拒绝而非下载错误架构二进制。
