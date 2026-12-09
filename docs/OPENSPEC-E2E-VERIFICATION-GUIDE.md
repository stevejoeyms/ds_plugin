# DSH Meeting Workspace — OpenSpec 全链路 E2E 验收测试指南

> 适用基线：`main` / `feat/windows-closure`（已归档 `uiux-monitoring-closure`、`figma-minimalist-uiux`，覆盖主规格 [spec.md](file:///Users/joey/Documents/MyFile/project/company/dsh-meeting-workspace/openspec/specs/meeting-skills/spec.md) `REQ-MS-01` ~ `REQ-MS-12`）。  
> **Windows 本机 ASR 下载与原生置顶胶囊专项 E2E 用例**：见 [WINDOWS-E2E-TEST-CASES.md](file:///Users/joey/Documents/MyFile/project/company/dsh-meeting-workspace/docs/WINDOWS-E2E-TEST-CASES.md)。

---

## 1. OpenSpec 验收红线与原则

1. **禁止凭空负载 Mock 放行**：必须包含穿通全链路的脱敏 Golden 回放 + 伪命中/脏输入反例；Mock 跑通与真实宿主/真机/实网调用必须**分开记录**，不得将 Mock 结果写成真机通过。
2. **Fail-Closed 与零泄漏**：非法 URL/Key/协议、HTML 200 伪响应、HTTP 401 回显 `Bearer sk-...` 必须拒绝推进检查点且彻底脱敏（不得泄露 Key、Token、内部堆栈或 `HRESULT`）。
3. **单一事实源与并发不变量**：`selectedRef` / `reviewQueueRef` 按会议隔离；`handoff()` 必须等待当前会议在途 `review` 落盘且无失败后才能发起；`confirmBeforeRecord` 仅写 `localStorage['mw.skipStartConfirm']`，不得污染 `dirtySettings`。
4. **独立只读验证**：若由另一代理执行 E2E，验证代理仅执行测试、检查日志/截图并出报告，不直接改业务代码；发现缺陷应记录复现步骤交回 DRI 修复。

---

## 2. 环境前置准备

### 2.1 生成并校验安装产物
```bash
node scripts/stage-meeting-bundle.mjs
```
- 产出 `.gate/meeting-bundle-<id>/`（含 `manifest-sha256.json`）。
- 挂载到独立测试用 DSH 宿主后，执行安装完整性校验（若缺文件或 SHA-256 不一致必须失败退出）：
```bash
node scripts/verify-installed-bundle.mjs --dir <installed-plugin-dir>
```

### 2.2 独立测试账本与 DSH Host 启动日志
- 启动隔离的 DSH Host（使用独立测试数据目录，勿污染个人生产会议账本），保留启动日志（需包含 `dsh web: http://127.0.0.1:<port>/?...` 行）。
- 后续 Playwright E2E 通过 `--log <dsh-log-path>` 注入该地址（**严禁在报告或日志中打印带 token 的完整 URL 或 API Key**）。

---

## 3. 分层 E2E 测试矩阵

### Layer 1：离线单测、Golden 回放与 OpenSpec Gate（必过基线）
在仓库根目录执行：
```bash
node --check plugins/meeting-workspace/client.js scripts/ui-workspace-e2e.mjs scripts/ui-workspace-live-record.mjs
node --test tests/meeting-engine.test.mjs tests/meeting-host.test.mjs tests/meeting-workflow.test.mjs tests/meeting-ui-overlay.test.mjs tests/meeting-teams.test.mjs tests/meeting-bundle.test.mjs plugins/meeting-workspace/native/recorder-health.test.js plugins/meeting-workspace/native/recorder-recovery.test.js plugins/meeting-workspace/native/teams-monitor.test.js
python3 -B -X utf8 -m unittest discover -s tests -p test_meeting_guard.py
python3 scripts/run_gate.py run --run-id gate-e2e-verify
python3 scripts/run_gate.py archive-check --report .gate/gate-e2e-verify/report.json
openspec validate --all --strict
```
**通过标准**：
- Node 全量单测 0 失败（若本机已安装 `ffmpeg`，MP3/MP4 解码用例也应 PASS 而非 SKIP）。
- Python Golden/对抗单测 14/14 OK。
- `run_gate.py` `SC-MS-01` ~ `SC-MS-04` 全 PASS，`archive-check` PASS，`openspec validate --all --strict` 0 失败。

---

### Layer 2：Playwright UI E2E（Host-Gated：需真实 DSH Host）

#### 2.1 标准文本导入 -> 纪要 -> 审核 -> 富文本 -> 继续对话闭环
```bash
node scripts/ui-workspace-e2e.mjs --log <dsh-log-path> --setup-opt-in
```
**必测项**：
- 4 个 Settings 标签（`转写与模型`、`关键人与术语表`、`纪要模板`、`开会提醒`）可切换；`templates` 标签隐藏全局 `保存设置` 按钮（弹窗局部保存）；修改设置后离开触发「未保存设置提醒」，仅切换 `teams` 页签「录音前确认提示」不出现脏点且不触发离开拦截。
- 导入 Golden 文本后展示阶段进度，生成 `ready` 纪要（无「Gate 已校验」等工程徽章）。
- 勾选审核条目 / 点击「全选事实」/「清空已选」，`approvedCount === 0` 时「继续对话」禁用；`>= 1` 时点击「继续对话」携带已审核条目进入新会话。
- 打开受控 `.mw-more` 菜单（点击外部与 `Esc` 均可关闭），打开「预览富文本输出效果」模态弹窗并按 `Esc` 关闭（即使焦点不在 `.mw-detail-wrap` 内）。
- 操作提示以 `.mw-toast` 悬浮胶囊展示（成功/信息约 3.2s 自动消失，报错持久可手动关闭）。

#### 2.2 外部 ASR 双协议 Mock E2E
```bash
node scripts/ui-workspace-e2e.mjs --log <dsh-log-path> --external-asr-mock
```
**必测项**：
- Settings `转写与模型` 选择 `external-api`，切换 API Key `显示/隐藏` 眼睛按钮（`password` <-> `text`），点击「测试连接」触发 `test_external_asr` 零落盘探测并保存。

#### 2.3 外部 ASR 实网 E2E（阿里云百炼 `qwen3-asr-flash` 等）
在真实隔离 DSH Host 中手工或脚本配置 `compatible-mode/v1` + `qwen3-asr-flash`：
- **正向**：`test_external_asr` 10s 内返回 `{ ok: true, protocol: 'openai-chat-audio', model, latencyMs }`；导入真实短音频完成转写并生成纪要。
- **反例**：故意传入错误 API Key（触发 HTTP 401）或错误 Base URL（返回 HTML 200），确认前端错误 Toast 与服务端日志**不包含**真实 `sk-...` 或原始 URL 凭据，且检查点未推进。

---

### Layer 3：Electron `Document Picture-in-Picture` 桌面置顶小窗（Desktop-Gated）
在 **DSH Desktop（Windows / macOS Electron）** 中实测：
1. 点击浮球/胶囊中的「桌面置顶」，确认打开唯一 `pipWin`、注入 `OVERLAY_CSS`、同步显示控录按钮、双轨电平、`Teams` 提醒与「速记」面板。
2. 确认应用内仅保留只读 `.mw-pip-chip`（「桌面小窗置顶中」+「收回应用内」），连续点击「桌面置顶」不打开第二个小窗。
3. 在小窗内点击 `暂停`/`继续`/`结束录音`（走确认弹窗，`Esc` 可取消）并输入速记按 `Enter` 保存，验证主工作台实时同步。
4. 关闭 `pipWin` 或切换宿主页面触发 `pagehide`，确认小窗句柄清理并无损恢复应用内浮球。
5. 若宿主禁止 `documentPictureInPicture`（抛出 `NotAllowedError`），确认显示可关闭降级提示且应用内浮层完整可用。

---

### Layer 4：Windows 原生双轨采集与 Teams 提醒（Windows Hardware-Gated）
仅在 **Windows 10/11 真实音频设备 + Microsoft Teams** 环境执行：
```bash
node scripts/ui-workspace-live-record.mjs --log <dsh-log-path>
```
**必测项**：
1. **双轨采集与热插拔**：开始录音 -> 拔插耳机/切换默认播放设备 -> 确认自动恢复且音轨时长连续；播放音乐与人声测试 `-55 dBFS` 实时电平波动。
2. **两阶段异步控制与 `stop` 抢占**：连续点击 `暂停` 后立即点击 `结束录音`，确认 `stop` 抢占成功且无状态回退。
3. **磁盘遥测与告警**：正常磁盘（`>= 500 MB`）或未知状态（`-1` / `null`）不显示 `.mw-disk-badge`；注入/模拟 `< 500 MB` 显示 `.is-warn`、`< 150 MB` 显示 `.is-crit` 并自动暂停保护。
4. **Teams 只读探测**：开启 `teamsReminder` 后进入 Teams 通话，确认约 8s 后右下角出现确认气泡；播放 12s 铃声不误报；点击「忽略」/「30 分钟内不提醒」或关闭开关立即抑制；模拟 sidecar 连续崩溃 5 次后 Settings 显示 `fault: true` 告警且重新勾选开关可自愈。

---

### Layer 5：并发与 UI 边界对抗手工/自动化走查
1. **切会防串扰**：在会议 A 连续勾选 2 条纪要后立即切换至会议 B 并勾选 B，确认 A 的第 2 次勾选未丢失；若 A 的 `review` RPC 失败，B 的勾选态与队列不被清空；在 A 的 `review` 失败后点击「继续对话」，必须阻断并提示审核保存失败，不得使用旧服务端审核态放行。
2. **重跑状态互斥**：对会议 A 点击「应用术语表重新转写」进入 `等待处理` 后，迟到的旧版本 `review` 响应不得将界面回退为 `ready`。
3. **浮球与弹窗边界**：将浮球拖拽至屏幕左侧（`left < 50%`）展开气泡，确认气泡向内侧展开不推挤浮球；展开胶囊时窗口边缘自动钳制不溢出；最小化窗口后恢复，浮球保持原位置不重置到左上角；音轨 `<= 3` 条时在「转写原文」页显示 `.mw-track-switch` 分段按钮。

---

## 4. 验收报告与证据留存要求

执行 E2E 的模型或测试人员在交付时 MUST 提供：
1. **环境标识**：OS 版本、DSH 版本（Web / Electron Desktop）、Git Commit SHA。
2. **分层结果表**：逐层标注 `PASS` / `FAIL` / `SKIPPED（说明原因，如无 Windows 声卡）`，**不得将 `Host-Gated` 或 Mock 用例标为实机通过**。
3. **证据路径**：
   - `.gate/<runId>/report.json`（Gate 摘要与 `treeDigest`）
   - `mvp-evidence/`（Playwright 关键步骤截图与脱敏控制台日志）
   - 若为 OpenSpec 变更验收，将结果写入对应 change 的 `verification.md`。
