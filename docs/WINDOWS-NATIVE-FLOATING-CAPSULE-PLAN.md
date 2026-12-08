# Windows 桌面置顶极简浮窗方案（适配 `.exe` 安装版 DSH 宿主）

> **适用前提**：用户通过官方 `.exe` 安装包运行 DSH Desktop（无法修改宿主 `app.asar` / Electron `setWindowOpenHandler`），导致插件前端 `window.documentPictureInPicture.requestWindow()` 被宿主拦截，应用内浮球无法脱离 DSH 主窗口置顶。

---

## 1. 架构决策：克制裁剪，不重做整套 UI/UX

- **禁止**把完整 React 工作台（设置、会议列表、纪要、审核、富文本预览）在 C# WinForms/WPF 中重写一遍（双端维护成本极高且易状态漂移）。
- **唯一推荐**：插件后端在 Windows 下按需拉起一个**极简原生 `TopMost` 遥控胶囊**（`MeetingFloatingCapsule.cs` -> `MeetingFloatingCapsule.exe`），仅负责**跨软件桌面置顶状态展示与快捷控录**，所有完整交互留在 DSH 主窗口 React 页面中。

### 原生浮窗只包含 4 个极简元素
1. **状态指示点 + 已录时长**（红：`recording` / 黄：`paused` / 灰：`ready` + `MM:SS`）
2. **暂停 / 继续** 按钮（带幂等 `opId`）
3. **结束录音** 按钮（窗内二次确认气泡/按钮，防误触）
4. **快捷速记输入框 / 展开按钮**（输入一句话按 `Enter` 直写 `service.dispatch('note', ...)`）

---

## 2. 技术实现方案（复用现有 `native/` C# 模式）

### 2.1 窗口特性（Windows 10/11 原生体验）
- 基于 `.NET Framework 4.8`（Windows 10/11 内置，**零额外运行库安装**，沿用 `plugins/meeting-workspace/native/recorder.ps1` 的 `Add-Type` / `csc.exe` 编译缓存模式）。
- 窗口属性：
  - `TopMost = true`、`FormBorderStyle = None`、圆角矩形（`SetWindowRgn` 或 GDI+ 抗锯齿绘制）、支持鼠标左键拖拽移动并持久化位置；
  - `WS_EX_NOACTIVATE`（点击「暂停/继续/结束」时不抢占 Teams/Zoom/PPT 全屏焦点，仅点开「速记输入」时临时激活输入焦点）；
  - DPI 感知（`PerMonitorV2` / `AutoScaleMode.Dpi`），适配 125%/150%/200% 缩放办公本。

### 2.2 进程与通信协议（SSOT 在 `service.js`）
- **禁止**原生浮窗直接操作 `WindowsRecorder.exe` 或音频文件；所有状态与操作权威仍在 `service.js`。
- **通信方式**：`service.js` 启动子进程 `MeetingFloatingCapsule.exe` 时使用 **stdin/stdout NDJSON 管道**（与 `recorder.js` / `teams-monitor.js` 完全一致，无需开本地端口，避免防火墙弹窗与越权访问）：
  - **Node -> C#（状态推送）**：
    ```json
    {"type":"state","meetingId":"...","status":"recording","elapsedMs":125000,"noteCount":2}
    ```
  - **C# -> Node（用户动作，带幂等 `opId`）**：
    ```json
    {"type":"action","action":"pause","meetingId":"...","opId":"uuid"}
    {"type":"note","meetingId":"...","text":"确认周五发版","opId":"uuid"}
    ```
- **生命周期绑定**：`life.signal`（插件卸载/DSH 退出）触发时发送 `{"type":"quit"}` 并在超时后 `kill()`，确保零孤儿窗口残留。

### 2.3 与现有 Document PiP 的共存与降级路由
1. 前端 `RecordingOverlay` 仍保留「桌面置顶」按钮（先尝试 `documentPictureInPicture.requestWindow`）。
2. 当 `requestWindow()` 被 DSH 宿主拦截（抛出异常）且当前为 Windows 环境时，自动提供/触发「使用 Windows 原生置顶胶囊」入口（RPC `native_overlay: { open: true }`），并在应用内浮球显示只读状态条（防止双端重复点停）。

---

## 3. Windows 侧 OpenSpec 执行与验收清单（供 Windows 模型执行）

建议按以下步骤在 Windows 环境用 OpenSpec 闭环推进：

1. **先验证已交付的 `windows-local-asr-download`（Windows 本机模型下载与离线转写）**：
   - 在 Windows 真机运行：
     ```powershell
     node --test tests/meeting-local-asr.test.mjs tests/meeting-host.test.mjs tests/meeting-ui-overlay.test.mjs
     ```
   - 在 Windows `.exe` 安装版 DSH 中打包安装最新插件（`node scripts/stage-meeting-bundle.mjs`），进入「设置 -> 转写与模型」，实测点击「下载本机转写模型（~230 MB）」，验证进度条、取消下载与 `SenseVoice-Small INT8` 离线转写 WAV 样本。
2. **如需开发原生 `TopMost` 胶囊，新建 OpenSpec 变更 `windows-native-floating-capsule`**：
   - 新增 `plugins/meeting-workspace/native/MeetingFloatingCapsule.cs`、`floating-overlay.js`（并加入 `plugins/meeting-workspace/package.json` `files`）；
   - `service.js` / `index.js` 增加 `native_overlay` RPC（校验 `meetingId` / `action` / `opId` 白名单）；
   - 补齐单测（NDJSON 协议、生命周期退出、非法动作拒绝）及 Windows 真机 Teams 会议全屏置顶不抢焦点验收；
   - 跑通全量 `node --test`、`python scripts/run_gate.py run`、`archive-check` 与独立只读盲审后归档。
