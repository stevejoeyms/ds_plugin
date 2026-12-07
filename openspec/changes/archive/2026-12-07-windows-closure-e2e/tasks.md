# Tasks: windows-closure-e2e

**影响类别**：`recovery-concurrency`、`ui-ia`、`cross-repo`、`content-budget`  
**对应场景**：`SC-MS-01` ~ `SC-MS-08`

## 对抗与边界测试矩阵

1. **两阶段异步控制与 `stop` 抢占**（`SC-MS-06`）：`pausing` 延迟不被 `stale` 误杀，`stop` 抢占队列中的 `pause` 且服务端 `pause`/`resume` 写回不回退状态（`recorder-protocol.test.js`、`meeting-ui-overlay.test.mjs`、`service.js`）。
2. **`ECONNRESET` 传输层恢复与失败透出**（`SC-MS-06`）：传输异常时轮询 `list` 并最多 1 次幂等重试；若服务端已进入 `failed`，`confirmByPolling('stop')` 抛出失败而非伪装确认（`meeting-ui-overlay.test.mjs`）。
3. **Teams 信号防抖与输入拒绝**（`SC-MS-07`）：2 采样进入、3 采样退出、`render` 6 采样（24 s）防误报、`teams_dismiss` 非法 `mode`/空白 `callId` 拒绝且不改状态、`teamsReminder` 不在 `policyKeys`（`teams-monitor.test.js`、`meeting-teams.test.mjs`）。
4. **结构化错误安全收敛**（`SC-MS-06`）：全部 24 个 `RECORDER_*` 错误码及 `ERR_*` 回退经 `safeError` 输出恢复指引且不泄漏 `HRESULT`/路径/堆栈（`meeting-teams.test.mjs`）。
5. **外部 OpenAI 兼容 ASR 校验、抗脏响应与同意边界**（`SC-MS-08`）：URL 归一化与 `checkpoint.key` 隔离；支持 >250 字符 Key/URL（≤2048）；非法 URL/空 Key/空 Model/未同意 `allowAudioUpload` 在保存和执行前均 Fail-Closed；非 2xx、HTML 200 或缺 `text` JSON 拒绝且不推进检查点；配置变更中止在途任务；非 `external-api` 云端提供方不可绕过 `allowAudioUpload`（`meeting-engine.test.mjs`、`meeting-host.test.mjs`）。
6. **开始确认记忆与 Bundle 完整性**（`SC-MS-06`, `SC-MS-08`）：`rememberSkipStart` 默认 `false` 且 `startFromTeams()` 强制走确认弹窗；`verify-installed-bundle.mjs` 对完整包通过、对篡改或额外 `.js` 文件失败（`meeting-ui-overlay.test.mjs`、`meeting-bundle.test.mjs`）。

## 任务清单

- [x] 1. 完成左移规格审计（Template A），将审计采纳的边界矩阵固化到本清单（`SC-MS-06`~`SC-MS-08`，证据：`openspec/changes/windows-closure-e2e/tasks.md`）
- [x] 2. 修复左移审计发现的 P0/P1/P2 缺陷并补充对抗与边界单测（单测层：`tests/meeting-engine.test.mjs`、`tests/meeting-host.test.mjs`、`tests/meeting-teams.test.mjs`、`tests/meeting-ui-overlay.test.mjs`、`tests/meeting-bundle.test.mjs`）
- [x] 3. 执行 Node 全量单测、Python 守卫单测、Bundle 打包与篡改校验（集成/打包层：`node --test`、`unittest`、`stage-meeting-bundle.mjs`、`verify-installed-bundle.mjs`）
- [x] 4. 执行跨模型家族独立只读盲审（Template B，最多 1+1 轮）并闭环有效缺陷（证据：`verification.md`）
- [x] 5. 运行完整 Gate（`run_gate.py run` + `archive-check`），写入 `verification.md` 并归档（证据：`.gate/<runId>/report.json`）
- [x] 6. 归档后执行 `openspec validate --all --strict` 与主规格 ID 唯一性检查并提交推送
