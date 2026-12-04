# Tasks: 会议工作台 v3 极简架构与 Figma UI/UX 对齐

> 影响类别：`cross-repo`（契约与 Skills 跨平台同步）、`ui-ia`（端侧原型门禁校验与文档同步）
> 必测场景：`SC-MS-01`、`SC-MS-02`、`SC-MS-03`、`SC-MS-04`

## 1. SSOT 规则与结构化契约更新
- [x] 更新 `contracts/meeting-rules.json`：新增 `R-FACT-05`（会中手记可信融合与防升格原则）。
- [x] 更新 `contracts/meeting-artifact.schema.json`：新增可选 `user_notes`（`id`/`ts`/`text` 必填非空、可选 `line_id`）、`evidence_source`（`"transcript"` | `"user_note"` + 条件 `if/then/else` 时间戳校验），并将 `ssot_rule_refs.minItems` 更新为 `5`。（对应 `SC-MS-02`）

## 2. DSH 原生 Skills 对齐（`.dsh/skills/meeting-*`）
- [x] 更新 `.dsh/skills/meeting-workspace/SKILL.md`：双模输入新增可选 `user_notes` 接收与只读隔离说明，声明 `R-FACT-05`，对齐「会议纪要 / 会中手记 / 转写原文」UI 术语。
- [x] 更新 5 个场景 Skill（`meeting-minutes`、`meeting-requirements-review`、`meeting-client-discovery`、`meeting-project-sync`、`meeting-tech-design`）：补充 `R-FACT-05` 引用与手记自然融合约束。（对应 `SC-MS-01`）

## 3. 确定性校验引擎与 Golden/对抗测试增强
- [x] 更新 `scripts/meeting_guard.py`：
  - `validate_artifact` 严格校验 `user_notes` 结构与 `evidence_source` 枚举，禁止无有效 `user_notes` 时伪造 `evidence_source="user_note"`，仅从 `user_notes[*].text` 构建 `owner` 白名单，精确校验 `"会前"`/`"会后"`/`MM:SS`。
  - `validate_prototype_html`（`SC-MS-04`）补充最新 Figma 交互标记（`openNotePad`、`minimizeNotePad`、`foldNotesIntoMeetingSummary`、`completeMeetingGeneration`、`syncRailRecordBtn`、`initNotePadResize`、`tab-handnotes`、`note-pad`）。
- [x] 更新 `tests/golden/requirements_review_expected.json`：同步 `ssot_rule_refs` 含 `R-FACT-05`。
- [x] 更新 `tests/test_meeting_guard.py`：同步 `SC-MS-01`/`SC-MS-04` 合成夹具（并断言错误消息子串），新增 `R-FACT-05` 手记融合正例与反例（空 `user_notes` 伪造 `user_note`、非法 `evidence_source`、`"transcript"` 伪造 `"会后"`、畸形 `user_notes`、手记外编造 `owner`、缺失 `R-FACT-05`）。（对应 `SC-MS-01`~`SC-MS-04`）

## 4. 整体方案与 Windows TODO 文档更新
- [x] 更新 `README.md`：同步 v3 极简架构方案（`R-FACT-05`、双入口录音、会中速记浮窗、手记隔离与自然融合、异步生成）及阶段 1 Windows 开发待办（含原型 `act-` 前缀一致性与 ID 幂等同步提示）。

## 5. 双门禁校验、1+1 盲审与归档提交
- [x] 执行 `python3 scripts/run_gate.py run --run-id gate-v3-final` 并确认 `SC-MS-01`~`SC-MS-04` 全部 `PASS`。
- [x] 执行独立只读盲审（模板 B，最多 1+1 轮）并将审查摘要、真实门禁报告路径记入 `verification.md`。
- [x] 执行 `python3 scripts/run_gate.py archive-check --report .gate/gate-v3-final/report.json`、`openspec archive meeting-workspace-v3-handnotes-and-async --yes`、`openspec validate --all --strict`，并提交推送 Git。
