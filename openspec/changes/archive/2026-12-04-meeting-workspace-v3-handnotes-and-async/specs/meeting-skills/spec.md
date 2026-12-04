# Delta Specification: meeting-skills (v3 Handnotes & Async Alignment)

## MODIFIED Requirements

### Requirement: DSH 原生 Skill 规范、全场景覆盖与混合路由 (REQ-MS-01)
系统 MUST 在 `.dsh/skills/` 下提供符合 DSH 规范的会议总控路由 Skill（`meeting-workspace`）及 5 个垂直场景 Skill（`meeting-minutes`、`meeting-requirements-review`、`meeting-client-discovery`、`meeting-project-sync`、`meeting-tech-design`），每个 Skill MUST 包含合法的 YAML Frontmatter（`name`、`description`）且 `name` 与目录名严格一致。混合会议场景 MUST 采用“1 个主场景框架 + 叠加副场景专属区块”处理；低置信度时显式降级为 `meeting-minutes`。同时契约与总控路由 MUST 支持自定义纪要模板（`scene_type: "custom"` + `template_id`/`template_source`）及用户切换模板重新生成纠偏，支持接收可选的会中手记（`user_notes`）作为第二输入源自然融合进纪要，且所有场景产出仍强制受 `R-FACT-01`~`R-FACT-05` 约束。

#### Scenario: SC-MS-01 全场景 Skill 结构、元数据与 SSOT 引用合规
- **AC-01**: 当校验器扫描 `.dsh/skills/meeting-*/SKILL.md` 时，6 个核心会议 Skill 均存在且 `name` 与目录名一致，`description` 非空且明确声明触发场景；所有 Skill 引用的 `R-FACT-*` 规则 ID 均存在于 `contracts/meeting-rules.json` 中（含 `R-FACT-01`~`R-FACT-05`），无悬空或缺失引用。
- **AC-02（反例拒绝）**: 当任意 Skill 缺失 `name`/`description`、`name` 与目录名不一致、缺失 `R-FACT-05` 等已注册规则、或引用了未在 `contracts/meeting-rules.json` 定义的规则 ID 时，校验器 MUST 判定失败并阻断门禁，且不生成通过报告。

### Requirement: 唯一权威事实防幻觉与防空载契约 (REQ-MS-02)
所有会议场景产出 MUST 遵循 `contracts/meeting-rules.json` 与 `contracts/meeting-artifact.schema.json` 作为唯一权威（SSOT），强制执行 `R-FACT-01`（建议不升格决策）、`R-FACT-02`（未明确负责人/日期标 `待确认`）、`R-FACT-03`（决策与行动项附时间戳证据；仅当 `evidence_source="user_note"` 时允许 `"会前"`/`"会后"` 或 `MM:SS`）、`R-FACT-04`（匿名说话人不擅自猜名，仅当原文明确或用户通过 `user_speaker_map` 显式核实标注时允许映射）与 `R-FACT-05`（会中手记独立存储、与只读转写隔离、自然融合且疑问/待确认项不得升格为已确认决策），并禁止空负载静默放行及嵌套必填字段空字符串绕过。

#### Scenario: SC-MS-02 Golden 多场景产物与对抗负例校验
- **AC-03**: 使用脱敏中英混杂 Golden 会议样本及对应标准产出（含至少 1 条有效决策或行动项），以及带 `scene_type="custom"` + `template_id` + `template_source="manual"` + `user_speaker_map` 的有效扩展产出，以及包含 `user_notes` 与 `evidence_source="user_note"`（如 `evidence_timestamp="会后"`、手记明确提及的 `owner`）的有效融合产出，校验器 MUST 验证全部通过且满足 `contracts/meeting-artifact.schema.json` 契约。
- **AC-04（伪命中与空载反例拒绝）**: 当产出中出现（a）`decisions` 与 `action_items` 同时为空且 `explicit_empty_reason` 缺失或未包含 `ERR_NO_EXTRACTABLE_ITEMS` 字面量、（b）`evidence_source` 缺省或为 `"transcript"` 时决策或行动项缺失 `MM:SS` 时间戳证据（如伪造 `"会后"`）、（c）编造既不在转写原文、也不在 `user_speaker_map` 或 `user_notes` 中的负责人、（d）缺失 `ssot_rule_refs`（含 `R-FACT-05`）、或（e）`title`/`executive_summary[*]`/`decisions[*].statement`/`action_items[*].task` 为空白字符串或非字符串类型时，校验器 MUST 明确拒绝并报告对应违规规则 ID。

### Requirement: 极简 UI/UX 与工程校验解耦规范 (REQ-MS-04)
面向最终用户的桌面工作台 UI/UX MUST 遵循极简浅色风格（以最新 `docs/dsh-windows-flow.html` 为权威原型），支持左侧栏与右下角悬浮微球双录音入口（「先录音、再速记」状态机）、可拖拽缩放的「会中速记」浮窗（缩小回悬浮长条、再收起成微球）、独立「会中手记」Tab、自然融合手记的「会议纪要」、后台异步生成与完成提醒、内嵌设置、无时间戳干净复制；后台工程门禁（`Gate`）状态标签 MUST NOT 暴露在面向用户的纪要主界面中，而 Windows 本机硬件与宿主依赖能力 MUST 在 `README.md` 中保留清晰的阶段化 TODO 清单。

#### Scenario: SC-MS-04 原型语法完整性与端侧 UI 解耦校验
- **AC-08**: 对 `docs/dsh-windows-flow.html` 执行脚本语法与关键交互元素检查时，内联脚本无语法错误，包含内嵌 4 标签设置、模板管理弹窗、无时间戳富文本复制、统一悬浮微球/长条、「会中速记」浮窗与「会中手记」Tab、后台异步生成与手记自然融合函数，且纪要详情区不存在「Gate 已校验」等工程状态徽章。
