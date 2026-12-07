# meeting-skills Delta Specification

## MODIFIED Requirements

### Requirement: 唯一权威事实防幻觉与防空载契约 (REQ-MS-02)
所有会议场景产出 MUST 遵循 `contracts/meeting-rules.json` 与 `contracts/meeting-artifact.schema.json` 作为唯一权威（SSOT），强制执行 `R-FACT-01`（建议不升格决策）、`R-FACT-02`（未明确负责人/日期标 `待确认`）、`R-FACT-03`（决策与行动项附时间戳证据；仅当 `evidence_source="user_note"` 时允许 `"会前"`/`"会后"` 或 `MM:SS`）、`R-FACT-04`（匿名说话人仅在原文明确或 `user_speaker_map` 显式映射时标注）与 `R-FACT-05`（手记独立存储与隔离融合，疑问不升格决策），禁止空负载静默放行及嵌套必填字段空字符串绕过。

#### Scenario: SC-MS-02 Golden 多场景产物与对抗负例校验
- **AC-03**: 使用脱敏中英混杂 Golden 会议样本及对应标准产出（含至少 1 条有效决策或行动项），以及带 `scene_type="custom"` + `template_id` + `template_source="manual"` + `user_speaker_map` 的有效扩展产出，以及包含 `user_notes` 与 `evidence_source="user_note"`（如 `evidence_timestamp="会后"`、手记明确提及的 `owner`）的有效融合产出，校验器 MUST 验证全部通过且满足 `contracts/meeting-artifact.schema.json` 契约。
- **AC-04（伪命中与空载反例拒绝）**: 当产出中出现（a）`decisions` 与 `action_items` 同时为空且 `explicit_empty_reason` 缺失或未包含 `ERR_NO_EXTRACTABLE_ITEMS` 字面量、（b）`evidence_source` 缺省或为 `"transcript"` 时决策或行动项缺失 `MM:SS` 时间戳证据（如伪造 `"会后"`）、（c）编造既不在转写原文、也不在 `user_speaker_map` 或 `user_notes` 中的负责人、（d）缺失 `ssot_rule_refs`（含 `R-FACT-05`）、或（e）`title`/`executive_summary[*]`/`decisions[*].statement`/`action_items[*].task` 为空白字符串或非字符串类型时，校验器 MUST 明确拒绝并报告对应违规规则 ID。

#### Scenario: SC-MS-02-B 插件工作流 R-FACT-05 与 Schema 契约对齐
- **AC-09**: 当 `workflow.js` 接收含 `notes` 的会议并执行 `buildWorkflow` 时，产出 `artifact.user_notes` MUST 使用 `ts` 字段（符合 `meeting-artifact.schema.json`），支持 `evidence_source="user_note"`（`"会前"` / `"会后"` / `MM:SS`）与手记中明确指派的 `owner`，且透传 `user_speaker_map` 与 `template_*` 元数据。
- **AC-10（反例拒绝）**: 当 `notes` 为空却出现 `evidence_source="user_note"`、或手记引用不存在于 `notes[*].text`、或疑问/不确定手记（含 `?`/`？`/`是否`/`待确认`/`建议`）被放入 `decisions` 时，`buildWorkflow` MUST 明确拒绝（`ERR_MISSING_EVIDENCE` / `ERR_SCHEMA_VIOLATION`）且不修改只读原文。

### Requirement: 极简 UI/UX 与工程校验解耦规范 (REQ-MS-04)
面向最终用户的桌面工作台 UI/UX MUST 遵循极简浅色风格（以 `docs/dsh-windows-flow.html` 为权威原型），支持双录音入口、应用内显式确认弹窗、跨页固定定位的三态悬浮控制（微球 / 长条 / 全局可拖拽手记窗）与后台完成气泡提醒、支持行内编辑/删除/更新纪要的「会中手记」、以及无冗余工程徽章的「会议纪要」；Windows 本机硬件与宿主依赖能力 MUST 在 `README.md` 中保留阶段化 TODO 清单。

#### Scenario: SC-MS-04 原型语法完整性与端侧 UI 解耦校验
- **AC-08**: 对 `docs/dsh-windows-flow.html` 执行脚本语法与关键交互元素检查时，内联脚本无语法错误，包含内嵌 4 标签设置、模板管理弹窗、无时间戳富文本复制、统一悬浮微球/长条、「会中速记」浮窗与「会中手记」Tab、后台异步生成与手记自然融合函数，且纪要详情区不存在「Gate 已校验」等工程状态徽章。

#### Scenario: SC-MS-04-A 浮球跨页状态同步与安全停录 (G1)
- **AC-11**: 当用户处于 `recording` 或 `paused` 状态并从会议页切换至「插件」或对话页（含 overlay 重挂）时，悬浮层 MUST 保持 `position: fixed` 可见且不丢失当前会议 ID，展开后可操作 `暂停录音`/`继续录音`/`结束录音` 及应用内全局「会中速记」浮窗；若发生迟到轮询、重挂或错误响应，MUST NOT 伪装待命、重置进行中 `busy` 或丢弃停录目标。

#### Scenario: SC-MS-04-B 极简手记闭环与后台完成提醒
- **AC-12**: 当用户在「会中手记」行内编辑或删除手记并点击「根据最新手记更新纪要」，或后台纪要生成转为 `ready` 时，系统 MUST 保留只读原文不变并触发重新生成，且悬浮微球 MUST 展示「查看纪要」完成提醒气泡（当转写为空或无效时拒绝触发并保持零副作用）。
