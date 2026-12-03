# Design: Meeting Workspace v2 — Figma Alignment & Guard v1.1

## 1. 架构不变量与唯一权威归属（SSOT）
| 维度 | 唯一权威归属（SSOT） | 已知消费点 | 不变量 |
| :--- | :--- | :--- | :--- |
| 防幻觉规则与场景枚举 | `contracts/meeting-rules.json` | `.dsh/skills/meeting-*`, `scripts/meeting_guard.py`, `tests/` | `supported_scenes` 为 5 个内置场景 + `custom`；`R-FACT-01~04` 编号与语义唯一 |
| 产物结构契约 | `contracts/meeting-artifact.schema.json` | `scripts/meeting_guard.py`, `tests/golden/` | `decisions`/`action_items` 必须带 `evidence_timestamp`（`R-FACT-03`），即使 UI 复制富文本剥离时间戳 |
| 确定性校验逻辑 | `scripts/meeting_guard.py` | `scripts/run_gate.py`, `tests/test_meeting_guard.py` | 所有边界 Fail-Closed，类型安全校验，禁止 `str(None)` 隐式转换或静默降级 |
| 门禁与防漂移指纹 | `scripts/run_gate.py` | `.gate/<runId>/report.json`, `archive-check` | `SC-MS-01~04` 全部必测，`treeDigest` 覆盖 `contracts/`、`.dsh/skills/`、`scripts/`、`tests/` 与 `docs/dsh-windows-flow.html` |
| 极简 UI/UX 原型 | `docs/dsh-windows-flow.html` | Figma Make (`.figma/`) & Windows Phase 1 UI 对照 | 端侧不展示 `Gate` 等工程标签；所有交互受功能契约约束 |

## 2. 核心设计决策与边界

### 2.1 自定义模板与通用兜底契约
- `contracts/meeting-rules.json` 的 `supported_scenes` 增补 `"custom"`；`contracts/meeting-artifact.schema.json` 的 `scene_type` 同步允许 `"custom"`（`secondary_scenes` 保持 5 个内置专业场景，自定义模板不作为副场景叠加），并新增可选元数据字段：
  - `template_id` (`string`, `minLength: 1`)
  - `template_name` (`string`, `minLength: 1`)
  - `template_source` (`enum: ["auto", "manual"]`)
  - `user_speaker_map` (`object`, `additionalProperties: {"type": "string", "minLength": 1}`)
- 自动路由无法高置信匹配专项场景时，必须回落 `scene_type = "meeting-minutes"`；用户通过「重新生成 ▾」纠偏或使用自定义模板时，记录 `template_source = "manual"` 并保留 `R-FACT-01~04` 约束。

### 2.2 关键人名单与 `R-FACT-04` 防绕过边界
- 设置页维护的 `key_contacts`（姓名/角色）仅作为候选上下文提示传给总结模型，并在 UI 上提供人工一键补全入口；**严禁模型擅自将 `key_contacts` 写入 `user_speaker_map`**。
- `scripts/meeting_guard.py` 校验 `user_speaker_map` 时强制执行：
  1. 必须为 `dict`，且每个 `k, v` 均为非空字符串（`isinstance(x, str) and bool(x.strip())`），否则抛 `ERR_SCHEMA_VIOLATION`；
  2. 当提供 `transcript_text` 时，每个 `k` 必须真实存在于 `transcript_text` 中，否则抛 `ERR_UNCONFIRMED_FABRICATION`（防止虚构映射键洗白编造负责人）；
  3. `action_items[*].owner` 仅当为 `"待确认"`、直接出现在 `transcript_text`、或属于已通过键存在性校验的 `user_speaker_map` 值集合时放行。

### 2.3 Guard v1.1 类型安全与 Fail-Closed 修复
1. **类型安全非空校验**：所有必填字符串字段（`meeting_id`, `title`, `date`, `executive_summary[*]`, `decisions[*].statement`, `action_items[*].task`, `open_questions[*].question`）及可选 `template_id`/`template_name` 均采用 `isinstance(v, str) and bool(v.strip())`，同步校验 `open_questions[*].context` 为 `str`、`template_source` 属于 `{"auto", "manual"}`、`secondary_scenes` 元素属于 5 个内置场景。
2. **`explicit_empty_reason` 字面量检查**：当 `decisions` 与 `action_items` 同时为空时，`explicit_empty_reason` 必须为非空字符串且包含 `"ERR_NO_EXTRACTABLE_ITEMS"`。
3. **非正环境变量阈值 Fail-Closed**：`resolve_chunk_threshold()` 读取 `DSH_MEETING_CHUNK_THRESHOLD` 解析为整数后，若 `parsed <= 0`，直接抛出 `GuardError("ERR_SCHEMA_VIOLATION", ...)`。

### 2.4 UI/UX 与工程校验解耦（`SC-MS-04`）
- `validate_prototype_html()` 检查 `docs/dsh-windows-flow.html`：调用 `node` 校验 `<script>` 语法合法性、确认核心交互函数（嵌套设置、模板管理、无时间戳富文本复制、微球控制）存在、并断言页面文本与脚本中不含 `"Gate 已校验"` 等端侧工程徽章。

## 3. 共存版本与兼容策略
- 所有 v1 既有 Golden 样本（不含 `template_id` / `user_speaker_map`）100% 向后兼容通过。
- Windows 端原生采集与宿主插件能力留待 Windows 环境完成，在 `README.md` 保留阶段 0~3 TODO。
