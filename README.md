# DSH 会议助手（`dsh-meeting-workspace`）

DeepSeek Harness（DSH）桌面端会议助手插件：支持 **Windows 系统声音 + 麦克风双轨录音**、**本地离线语音转写（SenseVoice）**，以及**调用宿主/三方模型自动生成结构化会议纪要**，并配有类似 EV Capture 的极简置顶悬浮窗。

> 当前版本：`0.3.0`（分支 `main`），支持 DSH `>= 0.2.2-rc.5`。

---

## 核心功能

- **双轨静音兜底录音**：同时采集系统输出（扬声器/耳机）与麦克风输入，支持耳机热插拔自动重连；静音看门狗避免安静会议误报。
- **本地离线转写**：基于 Windows SenseVoice 实现离线语音转文字，支持实时进度展示与停录后重新转写。
- **结构化总结纪要**：支持宿主内置模型及三方/订阅模型生成纪要，内置 `<think>` 标签剥离、JSON 容错提取、分段汇总与事实引用校验。
- **无感置顶悬浮窗**：桌面端优先使用 Windows 原生置顶胶囊（`MeetingFloatingCapsule`），支持跨 DPI 拖拽、失焦 5 秒自动收起、`Esc` 一键折叠及快捷笔记。

---

## 快速上手

### 1. 日常使用
1. 在 DSH 中启用插件后，桌面端会自动出现极简悬浮球，点击展开操作条即可开始/暂停/结束录音。
2. 录音结束后自动进入本地转写与纪要总结；若未配置总结模型或关闭了上传转写，会议会安全保留在「就绪」状态，可随时补跑总结。
3. 在会议设置页可选择默认总结模型、模板与参会关键人。

### 2. 开发与测试

```bash
# 语法检查（示例）
node --check package/service.js

# 运行全量测试套件（自动发现 package/native/*.test.js）
node run-tests.mjs
```

- 在 macOS 上会跳过或平台受限于 Windows 原生采集与本地模型路径用例；完整实机验证请参考 [Windows 实机验证清单](docs/review/2026-12-13-windows-verification.md)。

---

## 目录与文档

| 内容 | 路径 |
| --- | --- |
| 插件核心逻辑与前端 | [package/](package/) |
| Windows 原生录音与置顶悬浮窗（C#） | [package/native/](package/native/) |
| OpenSpec 规范与归档记录 | [openspec/](openspec/) |
| Windows 实机验证清单 | [docs/review/2026-12-13-windows-verification.md](docs/review/2026-12-13-windows-verification.md) |
