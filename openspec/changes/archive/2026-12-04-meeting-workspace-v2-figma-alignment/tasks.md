# Tasks: Meeting Workspace v2 — Figma Alignment & Guard v1.1

> **影响类别声明**: `schema-contract` | `guard-logic` | `content-budget` | `ui-ia`
> **关联场景**: `SC-MS-01`, `SC-MS-02`, `SC-MS-03`, `SC-MS-04`
> **测试层级**: 确定性单元测试 (`unittest`) + 门禁全量校验 (`run_gate.py`) + 原型 JS 语法与 DOM 结构检查 (`node` / `python3`)；Windows 本机实机测试因 Mac 环境不可用标记为 `N/A (Deferred to Windows Phase 0/1)`，已在 `README.md` 保留完整 TODO。

## 任务清单

1. **左移方案审视（编码前）**
   - [x] 由独立只读审计子代理按模板 A 审视 `proposal.md`、`design.md`、`specs/` 与 `tasks.md`（已闭环 1 P0 + 2 P1 + 2 P2）。

2. **SSOT 契约与 Skill 对齐 (`SC-MS-01`, `SC-MS-02`)**
   - [x] 更新 `contracts/meeting-rules.json`：`supported_scenes` 增补 `"custom"`，完善 `R-FACT-04` 对 `key_contacts` 与 `user_speaker_map` 的防越权边界说明。
   - [x] 更新 `contracts/meeting-artifact.schema.json`：`scene_type` 允许 `"custom"`，新增可选字段 `template_id`、`template_name`、`template_source`、`user_speaker_map`（`additionalProperties` 要求 `minLength: 1`）。
   - [x] 更新 `.dsh/skills/meeting-workspace/SKILL.md`：补充自定义模板、通用 `meeting-minutes` 兜底、`key_contacts` 仅作候选禁止模型自填 `user_speaker_map`、以及无时间戳复制输出与底层带时间戳证据的区分。

3. **Guard v1.1 与门禁脚本增强 (`SC-MS-02`, `SC-MS-03`, `SC-MS-04`)**
   - [x] 更新 `scripts/meeting_guard.py`：
     - 类型安全校验（`isinstance(..., str)` + strip 非空）覆盖 `meeting_id`, `title`, `date`, `executive_summary[*]`, `decisions[*].statement`, `action_items[*].task`, `open_questions[*].question/context`, `secondary_scenes`, `template_id`, `template_name`, `template_source`；
     - `user_speaker_map` 强制键值非空且所有 key 在 `transcript_text` 存在；
     - `explicit_empty_reason` 在空决策+空行动项时必须包含 `"ERR_NO_EXTRACTABLE_ITEMS"`；
     - `resolve_chunk_threshold()` 对非正 `DSH_MEETING_CHUNK_THRESHOLD` 抛 `GuardError("ERR_SCHEMA_VIOLATION", ...)`；
     - 新增 `validate_prototype_html()`（`node` 校验 `<script>` 语法、关键交互函数及无 `"Gate 已校验"` 端侧徽章）。
   - [x] 更新 `scripts/run_gate.py`：将 `SC-MS-04` 纳入 `scenarios` 与 `archive_check()` 默认 `required_scenarios`，并将 `docs/dsh-windows-flow.html` 纳入 `compute_tree_digest()` 防漂移指纹。

4. **测试补全与 Windows TODO 文档收敛**
   - [x] 在 `tests/test_meeting_guard.py` 增补 v1.1 对抗负例与扩展正例测试（嵌套空串/非字符串、`explicit_empty_reason` 无错误码字面量、`DSH_MEETING_CHUNK_THRESHOLD<=0`、`custom` 模板 + `user_speaker_map` 正例及伪造 key 负例、`SC-MS-04` 原型正/反例）。
   - [x] 更新 `README.md`：移除已完成的 `校验器 v1.1 增强` TODO，明确保留 Windows 阶段 0~3 TODO 与 Figma 极简 UI/UX 对齐说明。

5. **门禁、独立盲审与归档闭环**
   - [x] 运行 `python3 scripts/run_gate.py run --run-id gate-v2-figma` 并确认全部 `PASS`。
   - [x] 委派独立只读子代理执行盲审（模板 B，1+1 收敛）。
   - [x] 编写 `verification.md`，运行 `archive-check`，执行 `openspec archive meeting-workspace-v2-figma-alignment --yes`，复跑 `openspec validate --all --strict` 与唯一性检查，提交并推送 Git。
