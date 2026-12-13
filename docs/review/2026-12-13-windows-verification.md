# Windows 实机验证清单（2026-12-13）

> 分支：`codex/meeting-summary-failure-2026-12-13`  
> 目的：记录 macOS 开发环境下未覆盖的测试项，供 Windows 打包节点与实机测试逐项核验。

---

## 一、macOS 环境已覆盖项（参考基线）

- `node --check`：7 个修改的 `.js` 文件语法检查全部通过（`host-engine.js`, `workflow.js`, `service.js`, `floating-overlay.js`, `recorder.js`, `recorder-errors.js`, `client.js`）。
- 核心单测（7 个套件，**43/43 通过**）：
  - `package/native/meeting-summary.test.js`
  - `package/native/floating-overlay.test.js`
  - `package/native/recorder-system-audio.test.js`
  - `package/native/recorder-recovery.test.js`
  - `package/native/recorder-health.test.js`
  - `package/native/recorder-protocol.test.js`
  - `package/native/teams-monitor.test.js`
- OpenSpec 规范校验：`openspec validate --all --strict` **7/7 通过**。
- 跨模型家族独立盲审：GPT 6.3 Astra M 两轮只读盲审通过。

---

## 二、macOS 未覆盖、Windows + DSH 实机必测项

### 1. Windows 原生 C# 编译与全量单测
- [ ] 在 Windows 宿主机确认以下原生文件编译与加载无报错：
  - `package/native/WindowsRecorder.cs`
  - `package/native/MeetingFloatingCapsule.cs`
  - `package/native/MeetingFloatingCapsule.Surface.cs`
  - `package/native/MeetingFloatingCapsule.Window.cs`
  - `package/native/recorder.ps1`
- [ ] 在 Windows 环境下运行 `node run-tests.mjs`：
  - macOS 下 `local-asr.test.js` 有 3 条 `win32` / `C:\models\sensevoice` 平台相关用例失败、`recorder-roundtrip.test.js` 跳过真实硬件采集；需在 Windows 上补跑并确认全量结果。

### 2. Windows 双轨录音与设备热插拔（WASAPI）
- [ ] **真实双轨采集**：开启会议（Teams / 腾讯会议 / 浏览器音视频），确认系统输出轨（Loopback）与麦克风轨同时录上，转写与音频文件均包含双轨内容，无单轨全零帧。
- [ ] **安静间隙不误报**：在 `all-outputs` 模式下保持一段安静（无人说话、无播放声），确认滑动窗口静音看门狗不再误报 `NO_PACKETS` 没声音告警。
- [ ] **设备热插拔与切换**：录音过程中插拔耳机或切换默认播放/录音设备，确认 `Capture.reconnect` 能稳定重连，且仅在 `track.Start()` 成功后触发切换事件。
- [ ] **轨道探测与告警分级**：`-ProbeTrack mic|system|both` 探测行为正常；磁盘不足自动暂停优先呈现 `RECORDER_DISK_AUTO_PAUSED`；`TIMESTAMP_SKEW/DRIFT` 不再打扰用户。

### 3. 三方 / 订阅模型生成「总结纪要」
- [ ] **三方/订阅模型端到端总结**：在设置中选择三方或订阅模型（如 Anthropic / DeepSeek / OpenAI 兼容 / Codex 等非内置默认模型），完整执行「录音/转写 → 总结纪要」，确认不再卡死、超时挂死或 JSON 解析失败。
- [ ] **特殊输出兼容**：使用带 `<think>...</think>` 推理输出、或不支持高 `reasoning effort` / 空 `tools` 参数的模型测试，确认能正常剥离思维链并产出结构化纪要；异常时给出可读中文报错。
- [ ] **未配置 / 禁止上传状态**：未选模型或关闭 `allowTranscriptUpload` 时，会议状态落为 `ready` 并展示 `summaryPendingReason`，不标记为 `failed`。
- [ ] **设置与重转写**：pinned model provider 暂时不可用时仍可保存其他设置；触发重新转写时旧 `artifact`/`review` 被清理且版本号递增。

### 4. 原生置顶悬浮窗（EV Capture 对齐）与无感降噪
- [ ] **桌面端原生置顶优先**：在 Windows DSH 桌面端确认优先使用原生 `MeetingFloatingCapsule` 置顶胶囊（而非 Document-PiP），跨应用窗口始终置顶且不抢焦点。
- [ ] **交互手感与收起**：
  - 点击非输入按钮后失去焦点，5 秒自动收起为圆球；
  - 按 `Esc` 立即将展开条收起为圆球；
  - 鼠标悬停/离开与确认弹窗（`padOpen` / `confirmAction`）期间不会意外折叠；
  - 过时会议或已忽略 Teams 来电不弹出过期确认框。
- [ ] **跨 DPI 与编辑区**：跨不同缩放比例显示器拖拽胶囊不错位、不跑偏；快速笔记输入框命中准确，切换会议后草稿不串写。
- [ ] **状态降噪与安静反馈**：
  - 空闲圆球移除呼吸光环动画，非致命 `resultWarning` 不在空闲球上挂红 `!`；
  - 常规设置/模板/模型/审计/后台轮询不再频繁弹出 Toast；
  - 录制健康异常（`stale`/`failed`）时停止电平跳动并隐藏 `DualTelemetry`；
  - 录制进行中不提前弹出完成气泡，仅在有真实纪要产物（`hasArtifact`）后提示。
