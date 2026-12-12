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
- 宿主：`node --test native/*.test.js`（fake sidecar，无硬件依赖）
- 真机闭环：播放已知测试音 → 录制 → 校验系统轨 RMS（见 changes 内验证记录）

### Git Workflow
- 插件以 tgz 发布（plugins/dsh-meeting-workspace-x.y.z.tgz），profile 经 pnpm file: 依赖安装
- 语义化版本：行为新增 → minor/patch 递增（本次 0.2.8 → 0.2.9）

## Domain Context
- "系统声音录不到"的头号根因：Windows 默认**通信**播放设备（蓝牙耳机通话模式）≠ 默认**控制台**播放设备；旧版只录 eConsole
- WASAPI loopback 绑定的是"渲染端点"，选错端点 = 0 包 = 全静音填充
- 企业机器常见虚拟声卡（ToDesk Virtual Audio 等）干扰设备选择

## Important Constraints
- 录音必须用户显式确认；sidecar 不得在 start 命令前初始化 WASAPI
- 单文件 WAV ≤ 4 GiB（RIFF），格式封顶 48 kHz/2ch
- 磁盘 < 256 MiB 拒绝开始，< 150 MiB 自动暂停
- 不上传原始音频（allowAudioUpload 默认 false）

## External Dependencies
- Windows WASAPI（MMDeviceEnumerator / IAudioClient / IAudioCaptureClient）
- DSH connection RPC（/api/meeting-workspace/*）
- SenseVoice 本地 ASR / 外部 OpenAI 兼容 ASR / beacon 总结模型
