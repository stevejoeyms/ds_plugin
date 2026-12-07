# Tasks

## 1. 合入 Figma 极简 UI/UX 与并发/边界修复

- [x] 1.1 [UI/UX][SC-MS-12-A][单测] 从 `origin/figma/refine-meeting-workspace-plugin-ui-ux-for-minimalist-restraint-64d8` 合入 `plugins/meeting-workspace/client.js`（排除 `.figma/` 与 `docs/.vite/`），并运行 `node --check plugins/meeting-workspace/client.js` 与 `node --test tests/meeting-ui-overlay.test.mjs` 验证基础兼容性。
- [x] 1.2 [并发与边界][SC-MS-12-B][单测] 在 `plugins/meeting-workspace/client.js` 落地按会议隔离的 `reviewQueueRef`、`selectedRef`/`currentRef` 校验、`handoff()` 等待在途 `flushReviews()` 并在 `review` 失败时阻断、`DualTelemetry` 磁盘非负/非空守卫、`onResize` 最小化视口保护、`isLeft` 气泡方向/`anchorStyle.maxWidth` 防越界、全局 `preview` `Escape` 关闭与唯一分组 key，并在 `tests/meeting-ui-overlay.test.mjs` 补齐对抗与边界测试矩阵（6/6 PASS）。
- [x] 1.3 [E2E契约][SC-MS-12-A][契约校验] 确认 `scripts/ui-workspace-e2e.mjs` 与 `scripts/ui-workspace-live-record.mjs` 选择器契约兼容（`ui-workspace-live-record.mjs:126` 仅选择录音控制按钮，不受 `记手记`->`速记` 影响），运行 `node --check scripts/ui-workspace-e2e.mjs scripts/ui-workspace-live-record.mjs` 通过。

## 2. 全量门禁、独立审查与归档交付

- [x] 2.1 [门禁][全量][Gate] 运行完整 `node --test` 套件（56 tests: 55 pass, 0 fail, 1 skipped `ffmpeg not installed`）、`python3 -B -X utf8 -m unittest discover -s tests -p test_meeting_guard.py`（14/14 OK）与 `python3 scripts/run_gate.py run --run-id gate-figma-minimalist-uiux-v2` + `archive-check` PASS（注：离线 macOS 下 `ui-workspace-e2e.mjs`/`ui-workspace-live-record.mjs` 需独立 DSH Host 日志，标为 `Host-Gated`）。
- [x] 2.2 [1+1 盲审][全量][独立只读审查] 跨模型家族只读审查 v1 发现 4 项阻塞与 3 项边缘问题，全部修复后 v2 盲审通过（`PASS`），结论与证据已写入 `verification.md`。

## Workflow follow-up

- 执行 `openspec archive figma-minimalist-uiux --yes` 并运行 `openspec validate --all --strict`。
- 提交 Git 变更并推送至 `origin/feat/windows-closure`。
