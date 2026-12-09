# Windows 胶囊 / 本机转写：做了什么、没做什么、测试结果

> 用途：交给外部模型做整体 review + 优化。
> 分支：`review/windows-capsule-e2e-2026-12-09`，基于 `origin/main@da31592`（`docs: refine windows WPF capsule UI/UX plan and add Windows E2E test suite`）。
> 数据截止：2026-12-09 12:20（Asia/Shanghai）。

## 0. 三句话结论

1. **能独立验证的都验证了**：WPF 浮窗（真 HWND）、宿主↔浮窗协议、收回、本机 ASR 真实推理、模型版本 A→B 锁、存储并发竞态修复，都有可复现命令和证据文件。
2. **依赖 DSH 界面点击的都没验证**：宿主没暴露 sender-bound 窗口桥（`打开会议` 只能报可读失败），外部无法点进 DSH（Host 路由 401、Electron 不给外部 UIA 控件树），所以「UI 里真实公网下载 / 置顶→收回 / CAP 交互」是**未测**，不是通过。
3. **「转写 → 纪要 → 摘要 → 交接」整条链没跑过真实会议**：只有注入假 `generate` 的契约测试；真实模型出稿、授权、盲审都是空的。

## 1. 基线与环境

| 项 | 值 |
|---|---|
| 集成基线 | `da3159244338f6e90398f4658bc0f3bbfbb91001` |
| 分支 | `windows-wpf-asr-e2e`（本评审分支在其上再挂文档提交） |
| 提交 | `6093eff` feat → `f6680cf` chore → `0a89590` fix(布局/收回) → `d3d9a9e` style(圆角卡) |
| 改动规模 | 30 文件，+3851 / −733 |
| OS | Windows 11 Pro build 26300，1920×1020 工作区，120 DPI（125%） |
| 运行时 | .NET Framework 4.8.10008；DSH Desktop 0.2.2-rc.5（Electron 44.7.0） |
| 插件 | `dsh-meeting-workspace` 0.2.8（profile 内为 junction → 本地 bundle 目录） |
| 未改动 | 生产 profile 的 `package.json`、用户设置、会议数据、账号配置 |

## 2. 做了什么

### 2.1 WPF 三态浮窗（独立窗口，不抢焦点）
- `plugins/meeting-workspace/native/MeetingFloatingCapsule*.cs`（三个 partial + manifest），.NET Framework 4.8，`csc /target:winexe /warnaserror+` 按源码哈希按需编译进 `<dataDir>/bin/MeetingFloatingCapsule.<sha256>.exe`。
- PerMonitorV2、`WS_EX_NOACTIVATE|TOOLWINDOW|TOPMOST`、工作区 clamp、位置持久化与恢复。
- 三态：胶囊 / 手记面板 / 暂停；窗口尺寸按内容测量后显式设定（修复了控件被排到 HWND 之外的 stale-width 缺陷）。
- 0.2.8 视觉：圆角矩形卡（面板半径 16 DIP、按钮 8 DIP、内边距 12/8、字重 500），与 in-app「速记」卡一致。

### 2.2 宿主 ↔ 浮窗私有协议
- `plugins/meeting-workspace/floating-overlay.js`：stdin/stdout 上的 UTF-8 NDJSON，32 KiB 帧上限；`seq` 单调、按会议 `opId` 幂等、1024 条重放表、500 ms 心跳；读侧容忍半帧/超限帧；EOF/父进程退出/超限都能收敛到 `closed` 并清理子进程。
- `supported` 判定收紧为 `win32 && profileName === 'desktop'`，非桌面端一律走 PiP。

### 2.3 客户端：PiP 优先，原生兜底，可收回
- `client.js`：默认 PiP；原生可用时先握手拿到 `ready` 才接管；失败回退 PiP；chip 文案区分「置顶中」/「原生浮窗置顶中」；`收回应用内` 走同一 `return` 路径。

### 2.4 本机 ASR：可信资产 + 不可变版本锁
- `asr-assets.js` 固定 `v1.12.23`（archive / exe / model / tokens 四个 SHA-256）与 `v1.12.21`，架构与体积上限校验，绝对路径 `System32\tar.exe`，拒绝链接/硬链接条目。
- `local-asr.js`：只读版本目录、`pinVersion(id)`、按 job 锁资产；检查点升级到 `version: 2 + assetId`，旧版检查点直接拒绝（「本机转写检查点缺少可信模型版本」），不回退。
- `host-engine.js`：`waitReady(signal, id)`、按 job 固定版本。

### 2.5 存储并发竞态（真实缺陷修复）
- 聚合轮询 500 ms 读 `meeting.json` 会让 Windows 原子 rename 失败（`EPERM`）：修复前 300 次写里 152 次失败，读也进同一 per-key 队列 + rename 重试 ~1 s 后为 0；宿主套件原先约 1/10 概率 flake，修复后 0/5。

### 2.6 测试与文档
- 新增/改写：`tests/meeting-floating-overlay.test.mjs`、`tests/meeting-asr-version-lock.test.mjs`、`tests/windows-asr-golden-fixture.test.mjs`、`tests/meeting-bundle.test.mjs`（含 WPF 编译门禁）、`tests/meeting-ui-overlay.test.mjs`（原生接管/收回）。
- 脚本：`scripts/windows-capsule-smoke.mjs` + `windows-capsule-smoke-probe.cs`、`scripts/windows-asr-golden-fixture.ps1`、`scripts/windows-asr-real-run.mjs`、`scripts/windows-asr-ab-lock.mjs`。
- OpenSpec change：`openspec/changes/windows-native-floating-capsule/`（proposal / design / delta spec / tasks / verification）。

## 3. 没做什么（按原因分类）

### A. 被上游能力阻塞
| 项 | 现状 |
|---|---|
| `打开会议`（前台 + 导航） | rc.5 没有 sender-bound 窗口/激活桥（preload 1998–2112、`focusPrimaryWindow` 21610–21638、单实例 21771–21773 都拿不到调用方窗口）。当前按钮隐藏，调用会返回可读失败，而不是猜一个窗口。 |
| UI 里走真实公网下载 | 外部点不进 DSH 界面；只能在隔离数据目录里直接调引擎（已做）。 |

### B. 需要人工 / 一次性 VM
| 项 | 缺什么 |
|---|---|
| 1.2 非激活 + IME 刻意聚焦 + ACK/失败保留草稿 | 需要真人敲中文、看候选窗、断连场景 |
| 3.3 CAP-P3/N3/C2/C3/U1/U2 | 需要 Teams/PPT 前台、混合 DPI、拔插屏、崩溃恢复；其中破坏性用例要 disposable 用户/VM |
| 3.4 真实会议工作流 | 需要真实音频、Teams 双轨/切麦、以及单独授权的总结/复盘/交接、独立盲审 |

### C. 没开始
- 3.2 剩余：10 分钟切片计时、Defender 扫描计时、中文用户名路径下的安装态运行、解压中途取消、host-vs-plugin 源优先级。
- 3.4 的授权与盲审流程（含授权记录格式）。
- **OpenSpec 归档**：`archive-check` 通过，但任务 1.2/1.4/3.x 未闭，按要求不归档。
- `openspec validate --all --strict` 仍失败在**上游未改动的** `meeting-skills` 旧场景格式（WHEN/THEN），本 change 的 `--changes --strict` 是 2/2 通过。

## 4. 整体测试结果

| 检查 | 命令 | 结果 |
|---|---|---|
| 单元/契约 | `node --test` | **85 tests，84 pass，0 fail，1 skipped**（缺 ffmpeg）；~8.3 s |
| 门禁 | `python scripts/run_gate.py run --run-id windows-e2e` | **PASS**，`complete: true`，`treeDigest=0f7f3a1f021b72c66b3af203cbf828d6b757cd7aa983cc3d8612f0d27a4be804` |
| 归档门禁 | `python scripts/run_gate.py archive-check --report .gate/windows-e2e/report.json` | **PASS**（同一 digest） |
| OpenSpec（本 change） | `npx -y @fission-ai/openspec validate --changes --strict` | **2 passed, 0 failed** |
| OpenSpec（全量） | `npx -y @fission-ai/openspec validate --all --strict` | **2 passed, 1 failed**（上游 `meeting-skills` 场景缺 WHEN/THEN） |
| WPF 独立冒烟 | `node scripts/windows-capsule-smoke.mjs` | **pass**：真 HWND、topmost、no-activate、PerMonitorV2、不抢前台、位置恢复、半帧 UTF-8、stale seq 丢弃、EOF/quit/超限均发 `closed` 且 HWND 消失 |
| 收回 | `node .gate/return-check.mjs` | **pass**：`{returnButtonPresent:true, closedFrame:true, foregroundUnchanged:true, exit:0}` |
| 已安装包 | `node .gate/installed-capsule-check.mjs` | **pass**：36 文件、用已安装源码自己编译、开→ready、收→closed、0 残留进程（该次记录为 0.2.6；当前安装版本 0.2.8） |
| 本机 ASR 真跑 | `node scripts/windows-asr-real-run.mjs` | **pass**：资产 `512bc1ad…1b8a`，35 s 合成音频 4.5–6.4 s，66 字，四句全中，文本摘要 `881b4a48…7f58` 稳定复现 |
| A→B 版本锁 | `node scripts/windows-asr-ab-lock.mjs` | **pass**：A 锁进 v2 检查点、中断后 4 行恢复在 A、新任务用 B（`f826cb25…8cd9`）、A 仍可 pin/推理、v1 检查点被拒 |
| 视觉 | `docs/evidence/.../preview-*.png` | 胶囊 671×88 px、手记 480×269 px @120 DPI |

> 说明：`windows-asr-real-run.json` / `windows-asr-ab-lock.json` 早先版本里写着 `"status": "fail"`，原因是生成脚本**先写文件、后赋值 status**；已修脚本并重跑，两份证据现在都是 `pass`，推理文本 SHA-256 与之前一致。

## 5. 请重点 review 的地方

1. `local-asr.js`（1004 行重写）：信任链、版本不可变、`pinVersion`/检查点 v2、取消与重试串行化，是否有绕过或死锁。
2. `floating-overlay.js` 协议：32 KiB 帧、1024 重放表、500 ms 心跳、EOF/父进程死亡的收敛路径是否够严格。
3. `MeetingFloatingCapsule.Window.cs` 的 `Clamp()`/DPI/放置恢复：多屏、混合 DPI、拔插是否会算错。
4. `client.js` 的 PiP→原生接管顺序（只在 `ready` 后接管）与 1 s 轮询是否会造成状态抖动。
5. `store.js` 读串行化：正确性已修，但吞吐与长读阻塞的代价是否可接受。
6. `floating-overlay-build.js` 按需编译：`csc` 发现、缓存键、失败是否可见。
7. 版本/发布面：`package.json` 0.2.8、bundle 安装方式（当前是替换 link 目标内容，不是 `plugin_manager install_bundle`）。

## 6. 复现

```powershell
cd .gate/windows-wpf-asr-e2e
node --test
node scripts/windows-capsule-smoke.mjs
node .gate/return-check.mjs
node .gate/installed-capsule-check.mjs
# ASR 需要先备好官方归档与 35 s 合成音频（scripts/windows-asr-golden-fixture.ps1）
node scripts/windows-asr-real-run.mjs
node scripts/windows-asr-ab-lock.mjs
# 门禁：本机 python 不在 PATH 时用 DSH 自带解释器
& "$env:USERPROFILE\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe" scripts/run_gate.py run --run-id windows-e2e
```

归档与音频不在仓库里（`.gate/`、`mvp-evidence/` 均被 gitignore，体积大）；`docs/evidence/windows-capsule-2026-12-09/` 是这些结果的只读副本。

## 7. 已知坑（review 时别踩）

- **编码假象**：Windows PowerShell 5.1 的 `Get-Content` 默认按 ANSI 解码无 BOM 的 UTF-8，控制台里中文会显示成乱码；文件本身是对的，用 `node` 或 UTF-8 工具读。`tasks.md` 里一处 `A→B` 曾被存成 `A鈫払`，已修。
- **`powershell.exe -File` 在本工作区树下会报 `AuthorizationManager check failed`**（同一脚本放 Desktop/TEMP 正常）；golden fixture 测试只对自己的子进程加 `-ExecutionPolicy Bypass`，机器策略未改。
- **解压挂起（未定位）**：迁移版 A/B 脚本有一次重跑卡在 tar 解压 >15 分钟（tar 进程存活、CPU 2 s），kill 后未复现；需确认 `execFile` 的 `timeout` 在该路径确实生效、取消能否中断解压。
- **`.gate` 与 `mvp-evidence` 不入库**：本分支只带 `docs/` 下的文档与证据副本。

## 8. 下一步建议（供 review 后重做 E2E）

1. 若要 `打开会议` 真正可用，需要宿主提供 sender-bound 窗口/激活能力（要么等 rc.6+，要么显式改宿主，属于越界改动，需决策）。
2. 补齐 3.2 的机械项（切片计时、中文路径、取消、Defender），这些不需要真人。
3. 用一次性 VM 做 1.2 / 3.3，并留下录屏或 UIA 日志。
4. 3.4 需要授权与真实会议；先定授权记录格式再跑。
5. 全部通过后再 `openspec archive`。
