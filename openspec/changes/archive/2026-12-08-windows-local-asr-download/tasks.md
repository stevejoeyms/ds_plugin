# Tasks: windows-local-asr-download

- [x] **T1**（左移审计）：独立只读审计 `proposal.md` / `design.md` / `specs/meeting-skills/spec.md` / `tasks.md`（`SC-MS-14-A`）。
- [x] **T2**（下载与推理核心｜`[browser-runtime][native-windows]`｜`SC-MS-14-A` / `AC-30`, `AC-31`）：新增 [local-asr.js](plugins/meeting-workspace/local-asr.js) 并加入 [package.json](plugins/meeting-workspace/package.json) `files`，实现单实例流式下载、取消与原子校验、本地路径/归档导入、`sherpa-onnx-offline.exe` WAV 转写与非 Windows 防护。
- [x] **T3**（宿主桥接与前端 UI｜`[ui-ia][browser-runtime]`｜`SC-MS-14-A` / `AC-30`, `AC-31`）：更新 [host-engine.js](plugins/meeting-workspace/host-engine.js)、[index.js](plugins/meeting-workspace/index.js)（新增 `cancel_prepare`、扩展 `prepare` / `status`）与 [client.js](plugins/meeting-workspace/client.js)（下载按钮、进度百分比与 MB 展示、取消下载、离线路径/镜像兜底）。
- [x] **T4**（测试与打包校验｜`[ui-ia][browser-runtime]`｜`SC-MS-14-A`）：新增/扩展单测覆盖正常流式下载+推理、HTTP 失败/取消清理、本地目录导入、非 Windows 拒绝、UI 进度与取消交互，以及 `meeting-bundle.test.mjs` 入包校验。
- [x] **T5**（全量回归、盲审与归档交付）：执行全量 Node/Python 测试、`run_gate.py`、`archive-check`、独立只读盲审（1+1）、`openspec archive` 与 Git 提交推送。
