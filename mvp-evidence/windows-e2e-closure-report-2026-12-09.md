# Windows 实机闭环报告（3d405a1 基线 + 本分支两个修复）

> 执行日期：2026-12-09 19:00–20:30（Asia/Shanghai）
> 代码基线：`origin/main` @ **3d405a1**（含 574714d UI/UX 与 REQ-MS-14 改动）+ 本分支 `fix/capsule-noactivate-foreground-guard`（56c152c、7d47352 两个修复提交）
> 判定口径：PASS 只记实测通过；环境/硬件不可用项一律 SKIPPED（写明原因），不冒充通过。

## 1. 结论摘要

| 项目 | 结果 | 证据 |
|---|---|---|
| MeetingFloatingCapsule*.cs csc 编译（`/target:winexe /warnaserror+`） | **PASS** | smoke `compileAndCachePath` = pass |
| `node scripts/windows-capsule-smoke.mjs --run` | **PASS** | `.gate/capsule-smoke-run.json`、`.gate/uia-smoke-run*.json` |
| `node scripts/windows-capsule-smoke.mjs --run --uia-disposable-vm` | **PASS（修复后 3 连过）** | `.gate/uia-smoke-run2.json`、`.gate/uia-smoke-run3.json` |
| `node scripts/windows-asr-real-run.mjs`（真实 sherpa 推理） | **PASS** | `mvp-evidence/windows-asr-real-run.json` |
| `node scripts/windows-asr-ab-lock.mjs`（A→B 锁定/恢复） | **PASS** | `mvp-evidence/windows-asr-ab-lock.json` |
| 原版 `scripts/ui-workspace-e2e.mjs` mode1（`--wav --text-only-no-provider` → D1） | **PASS（一次通过）** | `.gate/mode1.log`（见 §4.1） |
| 原版 `scripts/ui-workspace-e2e.mjs` mode2（`--setup-opt-in` → D3/D3b） | **PASS（第 2 次运行）** | `.gate/mode2-attempt-2.log`（见 §4.2） |
| 安装宿主内 WPF 浮窗交互 CAP-P3/C2/C3/U1/U2 | **SKIPPED（环境不可用，见 §5）** | `.gate/cap-run.json`、`mvp-evidence/cap-failure.png` |
| 全量 Node 单测（`node --test`，含 ffmpeg 用例） | **88 pass / 0 fail / 0 skip** | `.gate/full-suite-ffmpeg.log` |

## 2. 环境与基线

- 仓库 worktree：`.gate/main-3d405a1-e2e`（detached→本分支，源于 **3d405a1**；主 worktree 的未提交 desktop-pin WIP 未触碰）
- 宿主：官方安装版二进制 `DeepSeek Harness.exe` → `app.asar/dsh/lib/bin.js` daemon；`--profile e2e --no-open --port 0`
- 隔离 home：`.gate/dsh-home-3d405a1`（`DSH_HOME`，继承 `DSH_PROFILE=desktop`；插件数据目录 `meeting-workspace-v2/desktop`）
- 插件：`node scripts/stage-meeting-bundle.mjs` 产出 bundle（36 文件）→ 换装到隔离 profile → `verify-installed-bundle.mjs` 字节级 0 失配
- 本地 ASR：真实 v1.12.23 资产（SHA `512bc1ad…`，经公网下载/导入链路就绪）
- 浏览器：Playwright + Chrome channel（headless）
- DPI：120（125%）单屏；交互桌面非空闲（用户 GUI 同时运行）
- 凭据：仅测试期间向隔离 home 播种引用，测试后删除并验证（真实 `~/.dsh` 未改动）

## 3. Block A：Windows 原生浮窗与下载专项

### 3.1 csc 编译 + smoke --run（PASS）
`compileFloatingOverlay` 以 Framework64 `csc.exe /target:winexe /optimize+ /warnaserror+ /codepage:65001` 编译三个 `MeetingFloatingCapsule*.cs`（含 manifest），零报错零警告；helper 就绪行、HWND 归属、topmost/no-activate/PerMonitorV2、默认锚点几何、UTF-8 拆包、状态序号、位置持久化恢复、协议 quit、超限帧关闭全部 PASS。

### 3.2 smoke --run --uia（PASS，修复 56c152c 后 3 连过）
首次运行失败于「invoke 后胶囊成为前台」。诊断（`.gate/uia-diag.mjs`）：`noActivate` 标志未变、高度 88→185（确认气泡打开）、前台停留且确认气泡的 `promptForeground` 被污染——根因是 **WS_EX_NOACTIVATE 只挡点击/Show 激活，挡不住系统前台重分配（前一个前台窗口关闭/最小化）与程序化激活**。
修复：`WM_ACTIVATE` 直通守卫（非编辑器模式收到 WA_ACTIVE/WA_CLICKACTIVE 时把前台还给被停用窗口）。修复后 UIA 全绿：`foregroundUnchanged`、`noStopOnCancel`、`noteRetriedSameOp`（缺 ACK 同 opId 重发）、`failedAckRetainedDraft`、`successfulAckClearedDraft`、`orbGeometry`（72×72）。

### 3.3 本地 ASR 真实推理（PASS）
v1.12.23 导入 → 就绪 → 35s 混合语言 golden WAV 推理 4211ms；关键词 `ready/日程/budget/开会` 4/4 按序命中；文本 SHA-256 `881b4a48…`。

### 3.4 A→B 版本锁定（PASS）
A(v1.12.23) 发布 → 第 1 片后中断 → B(v1.12.21) 发布 → 中断任务在 A 上恢复（4 行）、新任务用 B（4 行）；旧版仍可转写；legacy 检查点被拒（`本机转写检查点缺少可信模型版本…`）。

## 4. Block B：原版 `scripts/ui-workspace-e2e.mjs`（无包装）

### 4.1 mode1：`--wav <35s golden> --text-only-no-provider`（PASS，一次通过）
证据：`global meeting workspace visible`、`import persisted across leave/reload`、`00:10 evidence seek and muted original-audio playback verified via private same-origin WAV route`、`transcript retained without sending to model`。
→ **D1（音频可见性）修复验证通过**：播放器可见、00:10 证据跳转、同源私有传输（200 + audio/wav + private/no-store + Range 206）、静音播放、零模型外发。

### 4.2 mode2：`--setup-opt-in`（PASS，第 2 次运行；含“有界等待纪要终态”补丁）
证据：`opt-in saved through settings`、`import persisted across leave/reload`、`native host composer contains approved item only; no user chat flow`。
→ **D3 选择器链**（`.mw-minutes > section` 从 workspace 根出发 + 决策/行动项筛选）与 **D3b 等待**（`waitChecked` 轮询 `isChecked`）全链路通过；审核勾选 1 条决策后「已审核 1/」出现，继续对话草稿仅含已批准项、不含未勾选行动项、无用户消息。
第 1 次失败在**总结层**（`处理失败`），非选择器层：模型输出 `max-tokens` 截断/证据范围不连续（D2 残留，见 §6.3）。实测 3d405a1 默认分支在「摘要 30s 内未完成」时必然盲败（无终态等待，`getAttribute` 30s 超时）——为此对脚本补了**有界等待纪要终态**（见 §6 表）；补丁后原版选择器一次走通。

## 5. Block C：安装宿主内 WPF 浮窗交互（CAP-P3/N3/C2/C3/U1/U2）

### 已等价覆盖（独立 WPF 交互，非安装宿主壳）
smoke `--uia` 覆盖了 CAP-P3 步骤 2–3 的核心（结束确认→取消不停止、记手记→草稿→保存→ACK 清草稿、收回、72px 微球）、CAP-C2 的 opId 幂等、CAP-N3 的拆包/超限/过期序号、CAP-U1 的前台不变量（invoke 期间前台不变）。

### 安装桌面实例：SKIPPED（环境不可用，原因明确）
- `floating-overlay.js:95` 硬性要求 `profileName === 'desktop'`；daemon（`--profile e2e`）命中 `supported:false`，客户端提示「当前宿主环境不支持桌面置顶小窗」。
- daemon 拒绝 `--profile desktop`：`error: profile "desktop" is managed exclusively by the Electron application`。
- 以官方 GUI 版 + 隔离 `DSH_HOME` + 独立 `--user-data-dir` 再起第二个 Electron 实例时，与用户正在运行的 GUI 发生单实例/缓存冲突（`Unable to move the cache: 拒绝访问`），无法获得该实例的 `dsh web` URL 与桌面窗口。
- 因此 CAP-P3/C2/C3 的「真实 Desktop 壳 + 原生胶囊」场景**未执行**；Teams/PPT 前台焦点、中文 IME、混合 DPI/拔屏按文档属硬件/交互不可自动化项，同样 SKIPPED。
- 建议：在**关闭用户 GUI 的独立会话/VM** 中按 `docs/WINDOWS-E2E-TEST-CASES.md` §3 执行 CAP-P3/N3/C2/C3/U1/U2（需真实 Desktop 壳与交互桌面），再补归档证据。

## 6. 本分支新增修复（均带证据与回归）

| 提交 | 内容 | 由来 |
|---|---|---|
| **56c152c** | `MeetingFloatingCapsule.Window.cs`：WM_ACTIVATE 前台直通守卫（+15 行） | UIA smoke 首跑失败 → 诊断前台重分配/程序化激活；修复后 3 连过 |
| **7d47352** | `workflow.js`：证据定位改用 LF 归一化副本（存储/返回保持原样）；`meeting-workflow.test.mjs` 回归用例（跨行 CRLF 引用） | 原版 e2e 默认分支因「CRLF 导入 + 模型 LF 引用」误报 ERR_MISSING_EVIDENCE；8/8 workflow 单测通过 |
| **（本提交）** | `scripts/ui-workspace-e2e.mjs`：默认分支增加有界等待纪要终态（`--summary-timeout-ms`，默认 300s），`处理失败` 时抛出可读错误 | 3d405a1 原脚本无终态等待，慢 provider（glm ~113s / deepseek ~40-60s）必然 30s 盲败（D5）；补丁后 mode2 走通 |

### 6.3 D2 残留（未修复，需决策）
deepseek 路由的纪要输出存在两类随机失败：`max-tokens` 截断与「跨行引用丢行首前缀」导致证据不可定位（4 次重试仅 2 次 ready）。前者即交接文档 D2（`host-engine.js:462` 输出预算/推理消耗），后者为模型语义问题。建议单列修复（提高输出预算/禁推理/续写拼接，或提示词约束跨行引用格式），不阻塞 D1/D3/D3b 的验收结论。

## 7. 全量回归

`node --test`（全仓库）→ **88 pass / 0 fail / 0 skip**。FFmpeg 9.1 full build 已由 winget 安装并在用户 PATH（`Gyan.FFmpeg…\ffmpeg-9.1-full_build\bin`），ffmpeg 门控的 MP3/MP4 解码用例转绿。88 = 基线 87 + 本分支新增回归用例 1。本分支两处代码改动均有对应单测/证据。

## 8. 证据与复跑命令

证据（本目录，未入 git 的含 token 日志已排除）：`windows-asr-real-run.json`、`windows-asr-ab-lock.json`、`cap-run.json`、`cap-*.png`（含 `cap-failure.png` 的「不支持桌面置顶小窗」提示）、`workspace-local-audio.png`、`workspace-test-failure.png`。

复跑（隔离 home 与 stage/verify 见交接文档）：
```powershell
node scripts/windows-capsule-smoke.mjs --run
node scripts/windows-capsule-smoke.mjs --run --uia-disposable-vm
node scripts/windows-asr-real-run.mjs      # ASR_ARCHIVE 指向 v1.12.23 压缩包
node scripts/windows-asr-ab-lock.mjs      # ASR_ARCHIVE_A/B
node scripts/ui-workspace-e2e.mjs --log <host.log> --wav <golden.wav> --text-only-no-provider
node scripts/ui-workspace-e2e.mjs --log <host.log> --setup-opt-in
```

## 9. 归档/发布建议

1. 两个修复提交（56c152c、7d47352）建议先合并（本分支可直接 PR）。
2. D1/D3/D3b 验收可归档：mode1/mode2 均为原版脚本无包装通过。
3. D2 与 CAP 安装宿主项建议在归档前单列待办：D2 单独立项修复；CAP-P3/N3/C2/C3/U1/U2 在独立桌面实例/VM 执行后补证据。
