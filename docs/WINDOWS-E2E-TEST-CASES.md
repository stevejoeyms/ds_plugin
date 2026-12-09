# Windows 端完整 E2E 测试用例与闭环验收规范

> **适用对象**：Windows 侧执行模型 / 测试工程师  
> **覆盖范围**：  
> 1. **Windows 本机 ASR 下载与离线转写**（`windows-local-asr-download`，已合入 `main`）  
> 2. **Windows 桌面置顶极简原生浮窗**（`windows-native-floating-capsule`，见 [WINDOWS-NATIVE-FLOATING-CAPSULE-PLAN.md](file:///Users/joey/Documents/MyFile/project/company/dsh-meeting-workspace/docs/WINDOWS-NATIVE-FLOATING-CAPSULE-PLAN.md)）  
> 3. **与全链路基线的衔接**（[OPENSPEC-E2E-VERIFICATION-GUIDE.md](file:///Users/joey/Documents/MyFile/project/company/dsh-meeting-workspace/docs/OPENSPEC-E2E-VERIFICATION-GUIDE.md)）

---

## 0. 执行红线与隔离前置（必读）

1. **禁止 Mock 冒充真机**：单元测试 / Mock 结果与真实 Windows `.exe` 安装版 DSH、真实公网/镜像下载、真实 `sherpa-onnx-offline.exe` 推理、真实双轨录音必须**分开记录**；未实测项只能标 `PENDING` 或 `SKIPPED（写明原因）`。
2. **Fail-Closed 与零泄漏**：任何错误提示、日志与截图均不得暴露真实 API Key、带 Token 的 URL、原音内容、速记正文或内部堆栈/`HRESULT`。
3. **测试环境与样本准备**：
   - **OS 覆盖**：至少 1 台 Windows 10 x64 或 Windows 11 x64（建议含 125%/150% 或 200% DPI 缩放办公本，普通用户权限运行官方 `.exe` 安装版 DSH Desktop）。
   - **独立测试账本**：使用独立 `DSH_HOME` / 测试 profile，严禁污染个人生产会议账本；另准备一个**含中文字符的测试路径**（如 `C:\Users\测试用户\dsh-e2e` 或等价中文子目录）专门验证 `E2E-ASR-02`。
   - **标准 Golden 音频样本**：准备一份 **35 秒、16 kHz、16 位、单声道 PCM WAV**，在第 `2s`、`12s`、`22s`、`32s` 分别清晰朗读 4 个预先登记的关键词（含中英文混合，如 `"alpha" / "需求评审" / "beta" / "周五发版"`），用于精确识别分片遗漏、重复与乱序。
   - **打包与安装完整性校验**（每次修改插件代码后必跑）：
     ```powershell
     node scripts/stage-meeting-bundle.mjs
     node scripts/verify-installed-bundle.mjs --dir <installed-plugin-dir>
     ```

---

## 1. Layer 1：离线单测、编译与 OpenSpec Gate（无设备必过基线）

在 Windows 仓库根目录执行（单独记录每条命令退出码）：

```powershell
node --check plugins/meeting-workspace/client.js plugins/meeting-workspace/local-asr.js plugins/meeting-workspace/host-engine.js plugins/meeting-workspace/service.js plugins/meeting-workspace/index.js
node --test tests/meeting-engine.test.mjs tests/meeting-host.test.mjs tests/meeting-workflow.test.mjs tests/meeting-ui-overlay.test.mjs tests/meeting-teams.test.mjs tests/meeting-bundle.test.mjs tests/meeting-local-asr.test.mjs plugins/meeting-workspace/native/recorder-health.test.js plugins/meeting-workspace/native/recorder-recovery.test.js plugins/meeting-workspace/native/teams-monitor.test.js
python -B -X utf8 -m unittest discover -s tests -p test_meeting_guard.py
python scripts/run_gate.py run --run-id windows-e2e
python scripts/run_gate.py archive-check --report .gate/windows-e2e/report.json
openspec validate --all --strict
```

**开发 `windows-native-floating-capsule` 时必须新增到 Layer 1 的测试与门禁**：
1. `tests/meeting-floating-overlay.test.mjs`：覆盖 NDJSON 编解码（含中文、换行、32KB 超限帧、未知 `action`、非活跃 `meetingId` 拒绝）、`(sessionId, meetingId, opId)` 幂等防重、`life.signal` 清理、`Document PiP` 与 `Native Overlay` 互斥、非 Windows 返回 `supported: false`。
2. `tests/meeting-local-asr.test.mjs` 增补：静音 JSON `{"text":""}` 不回退抓取 `stdout` 杂散日志、引号路径剥离、`.tar.bz2` 解压失败归类 `integrity`、已有 `ready/` 时重下失败不覆盖 `failed` 状态、`cancelDownload()` 后立即重试无假取消竞态。
3. **WPF 编译门禁**：用 `%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe /target:winexe` 编译 `MeetingFloatingCapsule.cs` 零报错零警告，不弹出控制台黑框。

---

## 2. Layer 2：Windows 本机 ASR 下载与离线转写（`windows-local-asr-download`）

> 注：需在官方 `.exe` 安装版 DSH Desktop + 独立测试 profile 中执行。

| 用例编号 | 类别 | 测试步骤 | 通过判据 |
|---|---|---|---|
| **ASR-P1** | 正例 · 公网默认下载与断网离线转写 | 1. 清空测试 profile，在宿主无 `sensevoice-local` 时打开「设置 -> 转写与模型」，确认保留 `本机 SenseVoice` 选项。<br>2. 点击「下载本机转写模型（~230 MB）」，观察状态流转与 MB 进度条。<br>3. 就绪后重启 DSH，**断开系统网络**，确认 `allowAudioUpload = false` 且关闭文本外发，导入 35s 标准 WAV。 | 1. 状态经历 `准备 -> 下载 -> 解包 -> 就绪`，进度平滑推进。<br>2. 真实 `sherpa-onnx-offline.exe` 退出码 `0`；4 段关键词顺序正确、时间戳对应分片（`~0-10s / 10-20s / 20-30s / 30-35s`）；点击 `00:12` 原声跳转高亮正常。<br>3. 重启后仍可读转写；纪要提示文本外发未授权；进程出站网络监控记录**零外部请求**。 |
| **ASR-P2** | 正例 · 多源导入与宿主路由优先级 | 1. 分别通过：**自定义受控镜像 URL**、**可信本地目录**、**Explorer 复制的带双引号 `.tar.bz2` 路径**完成准备与同一 WAV 转写。<br>2. 在启用宿主自带 `sensevoice-local` 的环境中重复准备与转写。 | 1. 插件侧 3 条补给路径产出一致资产 SHA-256 与识别结果。<br>2. 宿主提供 `sensevoice-local` 时，UI 明确展示宿主来源且**不启动插件 `sherpa-onnx-offline.exe`**；取消操作回执与实际执行者一致。 |
| **ASR-N1** | 反例 · 坏源、取消与回滚保护 | 1. 在测试镜像分别模拟 `404`、返回 HTML 200 伪页面、截断压缩包、请求超时；导入缺 `tokens.txt` 或 SHA-256 不符的测试包。<br>2. 在「下载中」和「解包中」分别点击「取消下载」，随后点击「重试」。<br>3. 在已有可用 `ready/` 的情况下，断网点击「重新下载本机模型」。 | 1. 失败原因可读（可区分网络/完整性/超时），不进入 `ready`；取消后 `.staging-*` / `.part` 清理干净且重试可正常完成。<br>2. **重下失败时不得静默覆盖为 `ready` 吞错**：旧版仍可转写，同时 UI 清晰保留本次重下失败提示。 |
| **ASR-N2** | 反例 · 中文路径、安全拦截与隐私 | 1. 将 `DSH_HOME` 设为含中文字符路径（如 `C:\Users\测试用户\dsh-e2e`），导入标准 WAV 转写。<br>2. 模拟磁盘空间不足、或 CLI 执行被企业策略/安全软件拦截（`EACCES`）。<br>3. 全程保持网络可观测。 | 1. 中文路径下 `sherpa-onnx-offline.exe` 正常工作、中文识别文本无乱码（若已做短路径/UTF-8 兜底）。<br>2. 错误能区分存储不足、执行受限与路由不可用；**绝不自动回退到外部 API**；日志零原音、零转写/速记正文、零凭据。 |
| **ASR-C1** | 并发 · 多页签竞争、换版中断与重启恢复 | 1. 双开页面同时点击下载；取消后 `200ms` 内立即重试。<br>2. 长音频（10 分钟样本）转写第 1 片完成后触发模型更新，并在第 2 片后强制重启 DSH。 | 1. 同一 profile 最多一个发布者，旧任务不删新任务 staging。<br>2. 恢复后全部切片来自同版资产，无漏片重片；换版中断后至少保留一个完整可用版本，临时 `chunk-*.wav` 按策略清理。 |

---

## 3. Layer 3：Windows 原生 `TopMost` 极简胶囊与 UI/UX 对齐（`windows-native-floating-capsule`）

> 注：需在官方 `.exe` 安装版 DSH Desktop（拦截 `documentPictureInPicture`）中执行。

| 用例编号 | 类别 | 测试步骤 | 通过判据 |
|---|---|---|---|
| **CAP-P3** | 正例 · 完整录音 + 降级置顶 + 二次确认 | 1. 开录后点击应用内「桌面置顶」。<br>2. 在原生胶囊依次操作：`暂停 -> 继续 -> 记手记 -> 提交 1 条速记 -> 收起为微球 -> 展开为胶囊`。<br>3. 点击浅红「结束录音」，首次在确认气泡点「继续录音」；再次点击并点实心红「结束录音」。 | 1. 因宿主拦截 PiP，自动无缝拉起唯一原生 WPF 胶囊；主窗同步隐藏应用内浮球并显示只读 `.mw-pip-chip`（「收回应用内」可用）。<br>2. 暂停冻结计时；首次取消确认后继续录制；二次确认仅封存 1 次并进入本机转写。 |
| **CAP-N3** | 反例 · 协议健壮性与降级容错 | 1. 通过测试管道发送：UTF-8 拆包合法帧、连续粘包两帧、截断帧、`>32KB` 超限帧、未知 `action`、过期 `meetingId`。<br>2. 模拟 `MeetingFloatingCapsule.exe` 启动失败/被拒绝。 | 1. 合法帧各精确处理 1 次；非法/超限帧受控拒绝或断开，会议状态与手记数无异常变化。<br>2. helper 启动失败时**应用内浮球完整可用**，主窗不卡死并展示可关闭提示。 |
| **CAP-C2** | 并发 · 控制面防重与 `opId` 幂等 | 1. 连续快速双击「桌面置顶」。<br>2. 主窗与原生胶囊近同时触发「暂停」与「结束录音」。<br>3. 丢弃一次速记 `ack` 后以同一 `opId` 重发；在下一场会议开始后投递上一场的延迟命令。 | 1. 全程最多 1 个原生胶囊窗口；停录只封存 1 次、转写只入队 1 次、速记只落盘 1 条。<br>2. 过期 `meetingId` 命令被拒绝，主窗与胶囊最终展示同一状态。 |
| **CAP-C3** | 并发 · 刷新、独立崩溃与宿主强杀防孤儿 | 1. 原生置顶中刷新插件页面。<br>2. 单独结束 `MeetingFloatingCapsule.exe` 进程。<br>3. 另一轮录音置顶中直接关闭或 `taskkill /F` 强杀 DSH Desktop。 | 1. 刷新不重复拉起第二个胶囊，状态自动重同步。<br>2. 单独杀掉胶囊后录音不中断，主窗 `.mw-pip-chip` 恢复为应用内浮球。<br>3. DSH 强杀退出后 **3–5 秒内**胶囊进程自动退出，桌面**零孤儿浮窗**；重启 DSH 后 `recoverRecording()` 正常挽救音频。 |
| **CAP-U1** | UI/UX · `WS_EX_NOACTIVATE` 焦点与中文 IME 闭环 | 1. 将 Microsoft Teams 通话、PowerPoint 全屏放映、记事本分别置于前台并记录 `GetForegroundWindow()`。<br>2. 点击原生胶囊拖动、暂停、继续、打开结束确认气泡并按 `Esc` 取消。<br>3. 点击「记手记」输入框，用微软拼音输入中文（含空格/数字选词、Enter 确认候选词、`Shift+Enter` 换行、`Enter` 提交）；提交失败时断连观察草稿。<br>4. 最小化 DSH 主窗后点击胶囊「打开会议」。 | 1. 所有非输入操作前后，**外部前台窗口 HWND 保持不变，PPT 不退出全屏**。<br>2. 仅点击速记框时临时激活以正常弹出中文候选窗；选词不误提交，显式 `Enter` 提交 1 次且收到 ACK 后才清草稿；失败保留草稿；切回胶囊按钮立即恢复不抢焦。<br>3. 点「打开会议」成功将最小化的 DSH 主窗恢复到前台并定位当前会议。 |
| **CAP-U2** | UI/UX · 视觉 1:1 对齐、混合 DPI 与拔屏恢复 | 1. 在 `100%`、`125%`、`150%`、`200%` 缩放下截取原生 `orb`/`capsule`/`notepad` 与 Web 版同态截图逐项比对。<br>2. 跨 100% 副屏与 150% 笔记本主屏拖动胶囊；拖动到副屏后拔掉副屏并重启 DSH。<br>3. 验证双轨 `麦`/`扬` 5 格电平跳动、低磁盘/降级警告条同步及 `prefers-reduced-motion`（关闭动画）。 | 1. `48 DIP` 微球、`999px` 胶囊、`16 DIP` 速记卡、白底 `#e2e7f0` 边框、浅红 vs 实红双层确认、等宽计时、线性图标与 Web 视觉一致，**圆角无锯齿、文字无裁切**。<br>2. 拔掉副屏后位置自动钳制回主屏可见工作区，不飞出屏幕外。 |

---

## 4. Layer 4：Windows 真机全链路闭环（双轨实采 + 原生浮窗 + 本地 ASR）

在装有真实麦克风/扬声器与 Microsoft Teams 的 Windows 10/11 真机上串通以下完整闭环：
1. 运行 `node scripts/ui-workspace-live-record.mjs --log <dsh-log-path> --sustain-seconds 50`（或人工等价走查）；
2. **全程断网 / `allowAudioUpload = false`**：Teams 来电触发右下角开会提醒 -> 同意确认开录 -> 点击「桌面置顶」拉起原生 WPF 胶囊 -> 切换至 Teams 全屏并热插拔耳机一次（观察胶囊电平与降级提示同步恢复）-> 原生胶囊速记卡用中文输入法记录 2 条要点 -> 原生胶囊二次确认结束录音 -> 本机 `SenseVoice-Small INT8` 自动离线转写 -> 回到 DSH 主窗审核勾选 1 条事实点击「继续对话」携带进入新会话草稿。

---

## 5. 验收报告与闭环归档要求

Windows 侧模型完成测试后，必须提交以下产物并完成闭环：
1. **代码与 OpenSpec 收口**：若有修复缺陷，按逻辑单元提交 Git，完成 `openspec validate --all --strict`、Gate 与独立只读盲审并将结果写入对应 change 的 `verification.md` 后归档。
2. **分层结果表**（严禁把 Mock/Single-Unit 标为真机通过）：
   - 环境信息：OS Build、缩放比例、DSH `.exe` 版本、Git Commit SHA、测试 profile 路径类型（含中文路径验证）。
   - Layer 1–4 逐条 `PASS / FAIL / SKIPPED（原因）`。
3. **脱敏证据留存**：
   - `.gate/<runId>/report.json`（Gate 报告与 `treeDigest`）；
   - `mvp-evidence/`（ASR 资产 SHA-256、退出码、带时间戳转写截断样本；`meetingId/opId/seq` 幂等日志；`orb/capsule/notepad` 同态对比截图、前台 HWND 记录、宿主强杀后进程列表截图）。
