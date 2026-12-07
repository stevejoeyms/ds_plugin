# Tasks: uiux-monitoring-closure

- [x] **T1 [Spec / Audit]** 完成 `openspec validate uiux-monitoring-closure --strict` 与左移只读规范审计（`pro` subagent），确认无越界及隐含冲突。
  - 影响类别：Spec / Architecture
  - 场景 ID：`SC-MS-08`, `SC-MS-09`, `SC-MS-10`, `SC-MS-11`
  - 验证证据：`openspec validate uiux-monitoring-closure --strict` + 左移审计 `PASS WITH CONDITIONS`

- [x] **T2 [External ASR]** 在 `plugins/meeting-workspace/host-engine.js`、`service.js`、`index.js`、`client.js` 实现 `externalAsrProtocol`（`auto` / `openai-transcriptions` / `openai-chat-audio`）、检查点与 `asrRoute` 指纹绑定、`test_external_asr` 零落盘探活 RPC（草稿隔离、Key/Token 脱敏 + 10s 超时）及 Settings UI 控件。
  - 影响类别：Host Engine / RPC / UI
  - 场景 ID：`SC-MS-08`, `SC-MS-10` (`AC-20`, `AC-21`, `AC-24`, `AC-25`)
  - 测试层级：单测 + 契约校验（`tests/meeting-engine.test.mjs`, `tests/meeting-host.test.mjs`, `tests/meeting-teams.test.mjs`）

- [x] **T3 [UI/UX & Observability]** 在 `plugins/meeting-workspace/client.js`、`service.js`、`teams-monitor.js`、`workflow.js` 修复 P0/P1 页面兼容、Popover 裁剪与关闭、浮球拖拽与三态互斥、最小化直达胶囊、双轨/磁盘遥测、`get` 抖动容错、速记独立报错、Settings 脏拦截/进度/Teams `fault` 暴露、`SPEAKER_LINE` 与队列/导入进度/播放条寻址增强。
  - 影响类别：UI / Service / Monitor / Workflow
  - 场景 ID：`SC-MS-09` (`AC-22`, `AC-23`)
  - 测试层级：单测 + UI 组件/DOM 校验（`tests/meeting-ui-overlay.test.mjs`, `tests/meeting-host.test.mjs`, `tests/meeting-teams.test.mjs`）

- [x] **T4 [Plugin Desktop Pin (PiP)]** 在 `plugins/meeting-workspace/client.js` `RecordingOverlay` 实现基于 `window.documentPictureInPicture.requestWindow` + 懒解析 `createPortal` 的插件原生桌面置顶小窗，包含单窗防重入、`OVERLAY_CSS` 注入、三模式同源渲染（含 `confirmAction` 双向确认）、异步卸载/宿主 `pagehide` 清理及 Electron/无 `react-dom` 优雅降级。
  - 影响类别：UI Overlay / Portal
  - 场景 ID：`SC-MS-11` (`AC-26`, `AC-27`)
  - 测试层级：PiP Mock 与降级单测（`tests/meeting-ui-overlay.test.mjs`）

- [x] **T5 [UI E2E & Full Gate]** 扩充 `scripts/ui-workspace-e2e.mjs`（内置隔离 `127.0.0.1` mock ASR 服务覆盖 Settings `external-api` 配置、探测、保存及设置恢复；注：完整 DSH 宿主 Playwright 实跑需 DSH Desktop 宿主环境，记为 `Host-Gated`），运行全部 Node 测试、Python `unittest` 与 `scripts/run_gate.py`。
  - 影响类别：E2E / Gate
  - 场景 ID：`SC-MS-09`, `SC-MS-10`, `SC-MS-11`
  - 验证证据：`.gate/gate-uiux-closure-v2/report.json`

- [x] **T6 [1+1 Blind Review & Closure]** 执行右移只读盲审（`pro` subagent）、修复缺陷并复跑全量 Gate + `archive-check`，记录 `verification.md`，归档 OpenSpec，更新 `docs/HANDOFF-OPEN-ISSUES.md`，Git 提交并推送 `feat/windows-closure`。
  - 影响类别：Review / Archive / Git
  - 验证证据：`verification.md` + `openspec validate --all --strict` + `git status`

## 边界与对抗测试矩阵（Template A）

| 用例 | 输入 / 触发条件 | 预期拒绝 / 降级与副作用断言 | 对应 AC |
|---|---|---|---|
| PiP 宿主拦截/无 `react-dom` | `documentPictureInPicture` 缺失、`requestWindow` 抛 `NotAllowedError` 或 `createPortal` 非函数 | `pipWin === null`，不弹空窗，应用内 `RecordingOverlay` 完整可用并显示可关闭 `pipNotice` | `AC-27` |
| PiP 双击重入 / 异步卸载 | 连续点击置顶按钮；`requestWindow` resolve 前宿主已 `pagehide` 或卸载 | 单一 `pipWin` 实例、零重复 RPC；卸载后迟到窗口立即 `.close()` | `AC-26`, `AC-27` |
| `get` 瞬时网络抖动 | `list` 活跃期间 `get` 连续 `< 3` 次传输错误 | 保留既有 `liveDetail` 与遥测，`pause`/`resume`/`stop` 仍可用，不转入致命 `error` | `AC-23` |
| 胶囊收起时速记报错 | `padOpen && !expanded` 下 `saveLiveNote` 失败 | `noteError` 在 `.mw-pad-float` 内可见，未保存草稿保留，不触发浮球致命红态 | `AC-22` |
| `SPEAKER_LINE` 边界区分 | `注意：...`、`https://...`、`10:30` vs `[00:05] Speaker A (我方): ...` | 非说话人冒号行不被拆分为 speaker 徽章；合法说话人正确匹配 | `AC-22` |
| 外部 ASR 脏配置与 Key 泄漏 | 非法 `externalAsrProtocol`；缺字段调 `test_external_asr`；HTML 200；401 回显 `Bearer sk-...` | 零网络请求/零落盘；Fail-Closed 不推进检查点；返回错误彻底脱敏 `apiKey`/`Bearer`/`sk-*`/URL | `AC-21`, `AC-25` |
| `teams-monitor` 重启超限 | sidecar 连续退出超过 `maxRestarts` (5) | `enabled = false, fault = true, lastError` 暴露，Settings `teams` 标签可见；非 Win 保持 `{ enabled: false, supported: false, prompt: null }` | `AC-23` |
