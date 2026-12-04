---
name: meeting-project-sync
description: 项目周会、例会与站会同步专用技能。当会议涉及进度偏差（Plan vs Actual）、阻塞与风险排查、跨团队依赖协调及承诺事项追踪时使用。
license: MIT
metadata:
  author: dsh-meeting-workspace
  version: "1.0.0"
---

# 项目例会与进度同步 (Project Sync)

本技能面向项目推进与交付例会，聚焦“偏差、阻塞、依赖与承诺”，过滤纯状态播报中的冗余信息。

## 1. SSOT 规则遵循
严格遵守 `contracts/meeting-rules.json` 中的 `R-FACT-01`、`R-FACT-02`、`R-FACT-03`、`R-FACT-04`、`R-FACT-05`，输出字段对齐 `contracts/meeting-artifact.schema.json`。若提供 `user_notes`，自然融合进纪要与进度区块并保持与转写原文隔离。

## 2. 场景专属输出区块
除标准执行摘要、已确认决策、行动事项与未决问题外，必须额外输出：
1. **关键里程碑与进度偏差（Progress & Variance）**：仅记录出现延期风险、范围变化或关键节点达成的事项 `[任务 | 原计划 vs 现状 | 偏差原因 | 原文时间戳]`。
2. **阻塞与风险清单（Blockers & Risks）**：按严重程度列出当前卡点 `[风险/阻塞 | 影响面 | 缓解措施 | 负责方(未明确填"待确认") | 原文时间戳]`。
3. **跨团队/外部依赖（Dependencies）**：明确需要谁在何时提供什么输入。
4. **行动事项**：严格区分“个人口头意愿”与“明确承诺的交付物及日期”。
