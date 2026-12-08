# Tasks: asr-switch-and-mac-e2e

- [x] **T1**（左移审计）：派发独立只读审计审查 `proposal.md` / `design.md` / `specs/meeting-skills/spec.md` / `tasks.md`（对应 `SC-MS-13`），结论 `PASS WITH CONDITIONS`（C1-C4）。
- [x] **T2**（前端与服务修复｜`[ui-ia][browser-runtime]`｜`SC-MS-13` / `AC-28`, `AC-29`）：修改 [client.js](plugins/meeting-workspace/client.js) 与 [service.js](plugins/meeting-workspace/service.js) 修复 `asrProvider` 下拉框切回锁死与去重、切回时重置 `allowAudioUpload` 避免授权泄漏，并补充 `speech.phase`/`speech.reason` 中文诊断与重试文案。
- [x] **T3**（单测与对抗矩阵补齐｜`[ui-ia]`｜`SC-MS-13` / `AC-28`, `AC-29`）：在 [tests/meeting-ui-overlay.test.mjs](tests/meeting-ui-overlay.test.mjs) 新增测试覆盖：(1) `asrProviders: []` 下 `sensevoice-local -> external-api (save) -> sensevoice-local (save)` 且 `allowAudioUpload === false`；(2) 未保存的非法 `externalAsrBaseUrl` 草稿在切回 `sensevoice-local` 后成功保存；(3) `speech.phase === 'failed'` (`reason: 'network'`) / `'unavailable'` / `'unprepared'` 诊断渲染与重试按钮文案。
- [x] **T4**（macOS 真实宿主 E2E｜`SC-MS-10`, `SC-MS-12`, `SC-MS-13`）：在 macOS 本机使用 `stage-meeting-bundle.mjs` + 隔离 `DSH_HOME` 启动 `DeepSeek Harness.app` CLI 宿主，用真实浏览器跑通端到端验证并记录实测证据至 `verification.md`。
- [x] **T5**（全量回归与盲审｜`1+1` 闭环）：执行全量 Node 单测、Python Golden 单测、`run_gate.py`、`archive-check`，并由独立只读子代理执行盲审。
- [x] **T6**（归档与 Git 交付）：更新 `verification.md`、`openspec archive`、`openspec validate --all --strict`，按逻辑单元提交 Git 并推送远端。
