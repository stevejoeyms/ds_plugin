---
name: meeting-minutes
description: 通用结构化会议纪要生成与默认兜底技能。适用于日常沟通、跨部门对齐、或混合会议置信度不足时的标准结构化输出（摘要、决策、待办、未决问题）。
license: MIT
metadata:
  author: dsh-meeting-workspace
  version: "1.0.0"
---

# 通用结构化会议纪要 (Meeting Minutes)

本技能负责生成面向执行的短纪要，不平均流水账式概括所有闲聊，而是沉淀可直接用于后续追踪的事实资产。

## 1. SSOT 规则遵循
严格遵守 `contracts/meeting-rules.json` 中的 `R-FACT-01`、`R-FACT-02`、`R-FACT-03`、`R-FACT-04`、`R-FACT-05`，输出结构对齐 `contracts/meeting-artifact.schema.json`。若提供 `user_notes`，自然融合进纪要各区块并保持与转写原文隔离。

## 2. 默认输出结构（执行导向）
1. **核心摘要（Executive Summary）**：3～5 条高密度结论，说明会议目的、核心结论与当前状态。
2. **已确认决策（Decisions）**：表格输出 `[决策内容 | 状态(已确认) | 原文依据(时间戳)]`。未拍板的讨论不得列入此处。
3. **行动事项（Action Items）**：表格输出 `[事项 | 负责人(未明确填"待确认") | 截止日期(未明确填"待确认") | 原文依据(时间戳)]`。
4. **未决问题（Open Questions）**：列出存在分歧、缺少信息或需外部确认的事项，附时间戳。
5. **业务背景与约束（Context & Constraints）**：仅保留对后续工作有实质约束的前提条件与边界。
6. **后续在 DSH 中可继续执行的动作**：给出 2～3 条可直接 `@` 发起的下一步指令建议。
