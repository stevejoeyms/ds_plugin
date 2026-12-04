# Design: 会议工作台 v3 极简架构与契约对齐

## 1. 架构原则（简约至上，以 Figma UI/UX 为准）
1. **双源隔离、自然融合**：
   - `transcript`（转写原文）始终只读，永不写入用户手记。
   - `user_notes`（会中手记）作为独立结构化数组存储（`{id, ts, text, line_id?}`）；生成/更新纪要时由 Skill 自然融合进摘要、决策、行动项与未决问题，UI 不额外暴露来源徽章。
   - 后台异步生成状态（`processing` / `ready`）由端侧列表与 Worker 状态机维护，不污染已落盘的会议产物契约。
2. **最小增量契约**：
   - `user_notes` 与 `decisions[*].evidence_source` / `action_items[*].evidence_source` 均为可选字段；未声明 `evidence_source` 时默认 `"transcript"`。
   - `contracts/meeting-rules.json` 新增 `R-FACT-05`，`ssot_rule_refs` 同步升级为 `minItems: 5`（含 `R-FACT-01`~`R-FACT-05`）。

## 2. 冲突裁决与 SSOT 唯一权威归属
| 冲突点 | 权威裁决 | SSOT 归属 |
| :--- | :--- | :--- |
| 会前/会后补记时间戳（`"会前"`/`"会后"`）vs `R-FACT-03` (`MM:SS`) | 当且仅当 `evidence_source == "user_note"` 且产物存在非空 `user_notes` 时，允许 `evidence_timestamp` 精确为 `"会前"`、`"会后"` 或匹配 `MM:SS`；缺省或 `"transcript"` 仍强制 `MM:SS`；非法 `evidence_source` 或空 `user_notes` 伪造 `user_note` 一律拒绝。 | `contracts/meeting-artifact.schema.json` (`if/then/else`) + `scripts/meeting_guard.py:validate_artifact` |
| 手记中出现的真实姓名（如 `陈明`）vs `R-FACT-04` 禁猜名 | 用户手记属显式人工输入（同 `user_speaker_map`），仅从 `user_notes[*].text` 提取允许的 `owner` 溯源白名单；未出现在 `transcript`、`user_speaker_map` 与 `user_notes[*].text` 的姓名仍判 `ERR_UNCONFIRMED_FABRICATION`。 | `contracts/meeting-rules.json` (`R-FACT-05`) + `scripts/meeting_guard.py:validate_artifact` |
| 手记疑问/试探想法不得升格决策 | 无论来自转写还是手记，疑问/未定项均不得记入 `decisions`（`R-FACT-01` + `R-FACT-05`）。 | `contracts/meeting-rules.json` + `.dsh/skills/meeting-*/SKILL.md` |

## 3. 消费点与爆破半径清单
1. **SSOT 规则与契约**：
   - `contracts/meeting-rules.json`：新增 `R-FACT-05`（会中手记可信融合与防升格边界）。
   - `contracts/meeting-artifact.schema.json`：新增可选 `user_notes`（严格校验 `id`/`ts`/`text` 非空及可选 `line_id`）、`evidence_source`（`"transcript"` | `"user_note"` + 条件 `if/then/else` 时间戳校验），并将 `ssot_rule_refs.minItems` 更新为 `5`。
2. **DSH 原生 Skills（`.dsh/skills/meeting-*`）**：
   - `meeting-workspace/SKILL.md`：双模输入补充可选 `user_notes` 接收与只读隔离原则，对齐「会议纪要 / 会中手记 / 转写原文」术语，声明 `R-FACT-05`。
   - 5 个场景 Skill（`meeting-minutes` 等）：同步引用 `R-FACT-05`，明确自然融合手记的约束。
3. **确定性门禁（`scripts/meeting_guard.py`）**：
   - `validate_skills()`：自动校验 6 个 Skill 均引用 `R-FACT-01`~`R-FACT-05`。
   - `validate_artifact()`：严格校验 `user_notes` 元素结构，仅从 `user_notes[*].text` 构造 `owner` 白名单，拒绝非法 `evidence_source` 与无 `user_notes` 时的 `evidence_source="user_note"` 伪造，并精确校验 `"会前"`/`"会后"`/`MM:SS`。
   - `validate_prototype_html()`（`SC-MS-04`）：补充校验 `openNotePad`、`minimizeNotePad`、`foldNotesIntoMeetingSummary`、`completeMeetingGeneration`、`syncRailRecordBtn`、`initNotePadResize`、`tab-handnotes`、`note-pad`。
4. **Golden 样本、单测与文档**：
   - `tests/golden/requirements_review_expected.json`：同步 `ssot_rule_refs` 含 `R-FACT-05`。
   - `tests/test_meeting_guard.py`：同步 `SKILL.md` 合成夹具（`L59,65,74`）与 `SC-MS-04` 合成 HTML 夹具（`L293,302` 并断言错误消息子串），新增 `R-FACT-05` 手记融合正例与防伪造/防畸形反例。
   - `README.md`：更新最新整体方案与 Windows 端阶段 1 TODO（含原型 `act-` 前缀一致性与 ID 幂等更新提示）。
