# Proposal: 会议工作台 v3 — 对齐最新 Figma 速记、手记融合与异步生成方案

## 1. 背景与目标
最新 Figma Make 原型（`docs/dsh-windows-flow.html` @ `1eff4f5`）已将端侧交互收敛为极简设计：
1. 左侧栏录音主入口与右下角悬浮微球双入口，遵循「先录音、再速记」状态机，录音中提供常驻可拖拽/四向缩放的「会中速记」小窗与实时音量条（缩小回悬浮长条，再收起成微球）。
2. 独立「会中手记」Tab（与只读转写原文隔离），支持行内编辑、会后补记与「根据最新手记更新纪要」，纪要正文自然融合手记且不堆砌来源徽章。
3. 录后「后台异步生成会议纪要」状态流转与完成提醒。

本变更以最新 UI/UX 为准、坚持**简约至上**不新增多余功能，将上述能力最小化同步至 SSOT 契约、`.dsh/skills/`、确定性校验门禁与 `README.md` Windows 开发路线图。

## 2. 用户可观测结果
- 结构化产物契约（`contracts/meeting-artifact.schema.json`）与 SSOT 规则（`contracts/meeting-rules.json`）正式支持可选 `user_notes`（会中手记）、`evidence_source`（`"transcript"` | `"user_note"`）及 `R-FACT-05`（手记可信融合与防升格原则）。
- 6 个 `.dsh/skills/meeting-*` 支持将用户手记作为第二输入源自然融合进纪要，且严格保持与转写原文隔离、不得将手记中的疑问/待确认项升格为已确认决策。
- `SC-MS-04` 原型校验覆盖最新速记小窗、手记 Tab、异步生成与手记融合关键交互，`SC-MS-02` 增加手记融合正反例测试。
- `README.md` 更新完整方案与 Windows 端分阶段 TODO。

## 3. Out of Scope
- 不修改 `docs/dsh-windows-flow.html` 的极简 UI/UX 布局与交互（以最新 Figma 提交为权威基线）。
- 不增加手记置顶、来源徽章、复杂冲突弹窗等已被 Figma 裁撤的冗余功能。
- 不在 Mac 环境实现 Windows 原生录音采集、实时音量采集或后台异步 Worker。
