---
name: meeting-client-discovery
description: 客户访谈、需求澄清与售前咨询专用技能。当会议涉及挖掘客户痛点、梳理业务现状流程、区分客户显性诉求与隐性约束、生成二次确认问题清单时使用。
license: MIT
metadata:
  author: dsh-meeting-workspace
  version: "1.0.0"
---

# 客户澄清与需求访谈 (Client Discovery)

本技能面向咨询、BA 与售前沟通场景，重点区分“客户陈述的痛点/现状”与“客户真正需要的结果”，并沉淀高质量的二次澄清问题清单。

## 1. SSOT 规则遵循
严格遵守 `contracts/meeting-rules.json` 中的 `R-FACT-01`、`R-FACT-02`、`R-FACT-03`、`R-FACT-04`、`R-FACT-05`，输出字段对齐 `contracts/meeting-artifact.schema.json`。若提供 `user_notes`，自然融合进纪要与访谈区块并保持与转写原文隔离。

## 2. 场景专属输出区块
除标准执行摘要、已确认决策、行动事项与未决问题外，必须额外输出：
1. **客户痛点与现状流程（Pain Points & As-Is）**：按 `[痛点描述 | 影响范围 | 原文时间戳]` 归纳客户当前卡点，保留客户原话关键信息。
2. **显性诉求 vs 隐性约束（Explicit Needs vs Implicit Constraints）**：
   - **显性诉求**：客户明确提出想要的能力或交付物。
   - **隐性约束**：合规限制、预算/时间红线、组织阻力、现有系统遗留限制（附证据时间戳）。
3. **待客户二次确认清单（Client Follow-up Questions）**：将未讲透、口径矛盾或缺少数据的部分整理为可直接发给客户的问题列表。
4. **若混合触发需求变更**：按 `meeting-workspace` 混合路由规则追加需求变更区块。
