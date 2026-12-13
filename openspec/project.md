# Project Context — DSH 会议助手（dsh-meeting-workspace）

## Purpose
DSH 桌面端会议助手插件：双轨录音（麦克风 + 系统声音回环）、本地/外部 ASR 转写、结构化纪要生成、会中手记。本仓库目录承载该插件的规格驱动变更（OpenSpec）。

## Tech Stack
- 宿主：Node.js ESM 插件（DSH cordis bundle，`index.js` / `service.js` / `recorder.js`）
- 原生录音器：C#（WASAPI 共享模式 + loopback），经 Windows PowerShell 5.1 `Add-Type` 编译为 sidecar 进程，stdin/stdout 行协议控制
- 客户端：React（classic script，`client.js`，无构建步骤）
- 存储：每会议一目录（WAV + meeting.json + recorder-checkpoint.json），settings.json 原子写

## Project Conventions
### Code Style
- 宿主 JS：紧凑 ESM，错误经 `safeError`/`recorderMessage` 脱敏（不外泄路径/堆栈）
- 原生 C#：结构化故障码 `RECORDER_*`，stdout 只输出协议行（error/warn/event/telemetry/状态行），设备名只允许出现在显式的 `devices` 枚举行
- 客户端文案：简体中文，面向非技术用户

### Architecture Patterns
- 浏览器不直接开音频设备；一切采集由宿主拥有的 sidecar 完成
- 一场会议一个私有目录；`.recorder-lock` 防复用；checkpoint 原子替换
- 设置变更只影响后续录音，不打断进行中的会议
- 原始音频与转写原文只读；手记是独立第二输入源（R-FACT-01~05）

### Testing Strategy
- 原生：`recorder.ps1 -CompileOnly` + checkpoint/resampler/meter PS 测试
- 宿主：`node run-tests.mjs`（自动发现 `native/*.test.js`；多数用 fake sidecar，`recorder-roundtrip.test.js` 在 Windows 上跑真实 sidecar，可用 `MEETING_TEST_HARDWARE=0` 跳过）
- 桌面浮窗：`node _tools/compile-capsule.mjs`（与随包选项一致的 csc 编译 + 离屏渲染各状态）
- 界面：`_tools/harness`（假 RPC 渲染插件真实 React 代码，无头 Chrome 截图回归）
- 真机闭环：播放已知语音 → 录制 → 转写 → 纪要（`_tools/e2e-service.mjs`），结束后删除测试录音

### Git Workflow
- 插件以 tgz 发布（plugins/dsh-meeting-workspace-x.y.z.tgz），profile 经 pnpm file: 依赖安装
- 语义化版本：行为新增 → minor/patch 递增（0.2.20 → 0.3.0：监听全部输出、Release 直链下载、悬浮窗与设置页重设计）

## Domain Context
- "系统声音录不到"的根因：会议声音落在哪台播放设备上不可预测（通信设备 ≠ 控制台设备、开会才插的耳机、软件自选端点）。
  0.3.0 起系统轨默认**监听全部播放输出并混为一条**，不再押注单台设备
- WASAPI loopback 绑定的是"渲染端点"，选错端点 = 0 包 = 全静音填充
- 空闲的渲染端点不产生任何数据包，"影子端点听别处的声音"的方案不成立（已证伪）
- 本机（Windows 26300）进程级回环激活失败（0x80070057）；代码保留兼容入口并自动降级
- 本机转写模型经 GitHub Release 分发（`stevejoeyms/dsh_package@asr-sensevoice-int8-v1`），模型站不可达时仍可下载

## Important Constraints
- 录音必须用户显式确认；sidecar 不得在 start 命令前初始化 WASAPI
- 单文件 WAV ≤ 4 GiB（RIFF），格式封顶 48 kHz/2ch
- 磁盘 < 256 MiB 拒绝开始，< 150 MiB 自动暂停
- 不上传原始音频（allowAudioUpload 默认 false）

## External Dependencies
- Windows WASAPI（MMDeviceEnumerator / IAudioClient / IAudioCaptureClient）
- DSH connection RPC（/api/meeting-workspace/*）
- SenseVoice 本地 ASR / 外部 OpenAI 兼容 ASR / beacon 总结模型
