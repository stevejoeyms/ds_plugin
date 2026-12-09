# Windows 桌面置顶极简浮窗与本机 ASR 落地总方案（Neon × Astra 交叉评审修订版）

> **适用前提**：用户通过官方 `.exe` 安装包运行 DSH Desktop（无法修改宿主 `app.asar` / Electron `setWindowOpenHandler`），导致插件前端 `window.documentPictureInPicture.requestWindow()` 被宿主拦截，应用内浮球无法脱离 DSH 主窗口置顶。  
> **交叉评审共识（Neon × Astra，基于 `main@acf242d`）**：保留“极简遥控胶囊、不重写完整 React 工作台 + `service.js` 单一事实源”的核心架构，**将原生 UI 技术选型从 WinForms GDI+ 升级为 `.NET Framework 4.8` 内置 WPF**，并补齐 UI/UX 1:1 对齐规范、双端控制权交接与 `local-asr.js` Windows 真机隐患清单。

---

## 1. 架构决策：克制裁剪 + 1:1 对齐 React 极简交互

- **禁止**把完整 React 工作台（设置、会议列表、纪要、审核、富文本预览）在原生窗口中重写一遍。
- **唯一推荐**：插件后端在 Windows 下按需拉起一个**极简原生 `TopMost` 遥控胶囊**（`MeetingFloatingCapsule.cs` -> `MeetingFloatingCapsule.<sha256>.exe`），**1:1 复刻 `plugins/meeting-workspace/client.js` 中 `RecordingOverlay` 的三态结构与极简克制视觉规范**，所有重交互留在 DSH 主窗口 React 页面中。

### 1.1 UI/UX 1:1 对齐规范（对照 `client.js` 第 768–865、2484–2601 行）

| 规范项 | `client.js` 现有基准 | Windows 原生 WPF 必须对齐的实现 |
|---|---|---|
| **三态结构** | `orb`（48×48 圆球）↔ `capsule`（`999px` 胶囊）↔ `notepad`（`16px` 圆角速记卡） | **保留完整三态**：点「桌面置顶」默认展开为 `capsule`；点收起折叠为 `48×48 DIP` `orb`；点「记手记」展开为 `360 DIP` 宽 `16 DIP` 圆角 `notepad` 卡片。 |
| **色板与语义 Token** | 白底 `rgba(255,255,255,.98)`、边框 `#e2e7f0` / `#d7dde8`、主墨 `#14171f`、强调 `#4d6bfe`、录制红 `#e11d48` / `#fff1f2` / `#fecdd3`、暂停琥珀 `#b45309` / `#fffbeb`、待命灰 `#5d6779`、次级灰 `#4b5563` / `#f4f6fa` | **1:1 复刻全部 Hex 色值**：胶囊内 `结束录音` 使用**浅红柔底**（`#fff1f2` 底 + `#e11d48` 字 + `#fecdd3` 边）；二次确认气泡中的 `结束录音` 使用**实心危险红**（`#e11d48` 底 + `#fff` 字），形成双层防误触视觉区分。 |
| **微球态 (`orb`)** | `48×48` 圆形，录音中 3 柱动态波形 + `9px` 等宽 `MM:SS` + 红脉冲；暂停双竖杠；有手记右上角 `8px` `#4d6bfe` 蓝点；异常 `!` | 还原 3 柱微波形（尊重 `SystemParameters.ClientAreaAnimation`）、`MM:SS` 等宽计时、暂停琥珀态、蓝点 `hasNotes` 与异常 `!`；左键拖拽位移 `> 4 DIP` 抑制点击，按工作区左右半区智能决定胶囊向左/向右展开。 |
| **胶囊态 (`capsule`)** | 状态点 + 等宽计时 + `DualTelemetry`（`麦`/`扬` 5 格电平 `-55 dBFS` + 磁盘/降级警告）+ `1px` `#e8ecf2` 竖线 + `暂停/继续` + `结束录音` + `记手记` + `打开会议` + `收起` | **补齐双轨电平条与降级/磁盘警告条**；复用 `client.js:46-68` 的 24×24 SVG `d="..."` 路径作为 WPF `Path.Data`；点「打开会议」时利用原生前台权限唤起最小化/被遮挡的 DSH 主窗并定位当前会议。 |
| **速记卡 (`notepad`)** | 顶栏（状态+计时+紧凑电平+控录/收起）+ 本场手记滚动列表 + 底部白框输入框（focus `#4d6bfe` + 发送按钮 + `Enter 保存`） | **不退化为盲打单行框**：保留本场最近手记回显列表（带时间戳）与底部输入框，支持 `Enter` 提交、`Shift+Enter` 换行、`Esc` 收起，**中文 IME 选词 `Enter` 不误提交**，收到服务端保存 ACK 后再清空草稿。 |
| **防误触二次确认** | 主窗使用全屏遮罩 `.mw-modal-mask`，支持 `Esc` 取消 | 原生 `TopMost` **禁止全屏遮罩**，改为**锚定在胶囊上方/内部的轻量确认气泡**（`结束录音并开始处理此次会议？` + `[继续录音]` + 实心红 `[结束录音]`），支持 `Esc` 或点击外部取消；空闲态开录必须走标准参会者同意确认。 |
| **主窗互斥占位** | `pipActive` 时主窗隐藏应用内浮球，仅显示 `.mw-pip-chip` | **先交接成功，再切换控制面**：原生首帧就绪后主窗才切为 `.mw-pip-chip`（「原生桌面浮窗置顶中」+「收回应用内」）；`Document PiP` 与 `Native Overlay` 严格单实例互斥；原生崩溃/关闭/收回立即恢复应用内操作。 |

---

## 2. 技术实现方案（.NET 4.8 WPF + `service.js` SSOT）

### 2.1 窗口与编译策略（为什么选 WPF 而不是 WinForms GDI+）
- **选用 `.NET Framework 4.8` 内置 WPF**（Windows 10/11 默认自带 `PresentationFramework` / `PresentationCore` / `WindowsBase`，**零额外运行库**）：
  - `AllowsTransparency="True"` + `WindowStyle="None"` + `Border.CornerRadius` 原生实现零锯齿圆角、双层柔和 `DropShadowEffect` 与混合 DPI（`PerMonitorV2`）无损矢量缩放；
  - 原生承载 WPF `TextBox` 与微软拼音/五笔 IME 候选窗（WinForms `UpdateLayeredWindow` 无法内嵌标准输入控件）；
  - 线程模型必须标 `[STAThread]`。
- **编译缓存（不走 `powershell.exe -MTA` + `Add-Type` 每次冷编译）**：
  - `service.js` / `floating-overlay.js` 首次检测到源码变更时，调用 `%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe /target:winexe` 编译输出到**用户数据目录** `<dataDir>/bin/MeetingFloatingCapsule.<sha256>.exe`；
  - 后续拉起 **< 150ms**、无控制台闪窗、不污染插件安装目录（不影响 `verify-installed-bundle.mjs` SHA-256 校验）。
- **动态焦点控制（`WS_EX_NOACTIVATE` + 中文 IME 兼容）**：
  - 胶囊/微球态默认设置 `ShowActivated="False"` 与 Win32 `WS_EX_NOACTIVATE`（并处理 `WM_MOUSEACTIVATE -> MA_NOACTIVATE`），拖动、暂停、继续、结束确认均**不抢占 Teams / Zoom / PPT 全屏前台焦点**；
  - **仅当用户点击进入「速记输入框」时**，临时移除 `WS_EX_NOACTIVATE` 并调用 `Activate()`/`Focus()` 挂载中文 IME；提交或切回胶囊/失焦时立即恢复 `WS_EX_NOACTIVATE`。
- **坐标持久化**：位置/尺寸（DIP）存放在独立的 `overlay-state.json`（**禁止写入 `settings.json`**），启动及屏幕变化时按 `SystemParameters.WorkArea` / `MonitorFromPoint` 钳制回可见工作区。

### 2.2 进程通信协议与 SSOT 约束
- **禁止**原生浮窗直接操作 `WindowsRecorder.exe` 或音频文件；所有状态与操作权威仍在 `service.js`。
- **通信方式**：`floating-overlay.js` 通过 UTF-8 NDJSON `stdin/stdout` 管道与 `MeetingFloatingCapsule.exe` 通信（单帧上限 32KB、分片按换行拼接）：
  - **Node -> C#（事件驱动实时推送 + 录中 500ms 电平心跳）**：
    ```json
    {"v":1,"type":"state","sessionId":"...","seq":12,"meetingId":"...","status":"recording","elapsedMs":125000,"telemetry":{"micDb":-28,"sysDb":-42,"diskFreeMb":12400},"notes":[{"id":"n1","tsMs":45000,"text":"确认周五发版"}],"warning":""}
    ```
  - **C# -> Node（白名单动作 + 幂等 `opId`）**：
    ```json
    {"v":1,"type":"action","action":"pause","meetingId":"...","opId":"uuid"}
    {"v":1,"type":"note","meetingId":"...","text":"确认周五发版","opId":"uuid"}
    {"v":1,"type":"action","action":"open_meeting","meetingId":"...","opId":"uuid"}
    ```
  - **Node -> C#（动作回执）**：
    ```json
    {"v":1,"type":"ack","opId":"uuid","ok":true,"error":""}
    ```
- **服务端幂等与防呆**：`service.js` / `floating-overlay.js` 按 `(sessionId, meetingId, opId)` 去重；只接受当前活跃 `meetingId` 的 `pause/resume/stop/note/open_meeting/close`；错误经 `safeError` 脱敏。
- **防孤儿双保险**：Node 侧绑定 `life.signal` 发送 `{"type":"quit"}` + 关闭 `stdin` + 超时 `kill()`；C# 侧同时监听 `stdin` EOF 与父进程 PID 退出句柄（或 Windows Job Object），确保 DSH 被强杀后零僵尸胶囊残留。

### 2.3 与现有 `Document PiP` 的降级路由
1. 前端 `RecordingOverlay` 保留「桌面置顶」按钮，优先尝试 `documentPictureInPicture.requestWindow`。
2. 当 API 缺失或 `requestWindow()` 被宿主拦截（`NotAllowedError`）且 `nativeOverlay.supported === true` 时，自动调用 `native_overlay: { action: 'open' }` 无缝拉起原生 WPF 胶囊；仅当原生胶囊也启动失败时才展示降级提示。

---

## 3. 已合入 `main` 的 `windows-local-asr-download` 真机隐患修补清单

Neon 与 Astra 交叉审阅 `plugins/meeting-workspace/local-asr.js` 后，发现以下 **需在 Windows 真机闭环前/中同步修补** 的问题：

1. **[P0] 资产完整性固定清单（SHA-256）**：当前 `checkReadyOnDisk` 仅检查 `model.int8.onnx` / `tokens.txt` / `sherpa-onnx-offline.exe` 存在且非空，应对默认及已知版本清单随包提供可信 SHA-256 校验（下载与本地压缩包导入均先校验再发布，并增加体积上限与 `arm64` 架构探测）。
2. **[P0] 中文 Windows 用户名路径与每 10s 分片性能**：实测 `C:\Users\<中文名>\.dsh\...` 下 `sherpa-onnx-offline.exe` 的多字节路径与 UTF-8 输出兼容性（必要时用 8.3 短路径或纯 ASCII 工作目录兜底）；实测 10 分钟音频下每 10s 冷启动 `sherpa-onnx-offline.exe` + Windows Defender 扫描耗时，并对被安全软件拦截的 `EACCES`/`ENOENT` 输出可读提示。
3. **[P0] 转写分片版本锁定**：长音频按 10s 分片检查点恢复时，应锁定同一版本目录与清单摘要直至整场转写结束，避免中途模型更新导致同一场会议混用两版模型输出。
4. **[P1] `local-asr.js` 已定位代码缺陷**：
   - `checkReadySync()` 在磁盘已有旧 `ready/` 时会把「重新下载失败」的 `failed` 状态静默覆盖回 `ready`；
   - `cancelDownload()` 后立即点击重试会因 `stagingDir` 异步清理未结束而触发 `activeJob` 抢占返回 `started: false`；
   - `tar.exe` 应使用绝对路径 `join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')`（避免被 Git for Windows 的 GNU `tar` 抢占），并将解压失败归类为 `integrity`；
   - `validateLocalPath` 需剥离 Windows 资源管理器「复制文件地址」自带的首尾双引号；
   - `parseSherpaOutput` 遇到静音 JSON `{"text":""}` 时应直接短路返回 `""`，不再回退抓取 `stdout` 杂散日志；
   - `DEFAULT_MODELSCOPE_BASE` 建议补充镜像/GitHub Release 兜底源，并在 `cleanupOrphanStaging` 一并清理异常遗留的 `.ready-bak-*` 与 `chunk-*.wav`。

---

## 4. 下一步：Windows 端完整 E2E 闭环执行

所有 Windows 真机可执行测试用例（含正例、反例、并发、UI/UX 与证据留存要求）已统一沉淀至 **[docs/WINDOWS-E2E-TEST-CASES.md](file:///Users/joey/Documents/MyFile/project/company/dsh-meeting-workspace/docs/WINDOWS-E2E-TEST-CASES.md)**，请 Windows 侧模型按该文档逐层执行、修复阻塞项并走完 OpenSpec 归档闭环。
