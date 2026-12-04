---
name: meeting-requirements-review
description: 需求评审与 BRD/PRD 更新专用技能。当会议涉及需求新增/变更、业务规则确认、UAT 验收标准对齐或与旧版方案冲突检查时使用。
license: MIT
metadata:
  author: dsh-meeting-workspace
  version: "1.0.0"
---

# 需求评审与 BRD 对齐 (Requirements Review)

本技能面向产品经理、BA 与业务分析场景，核心目标是将评审讨论精准拆解为“已确认基线”与“待澄清假设”，防止把未拍板的口头想法直接写入正式需求文档。

## 1. SSOT 规则遵循
严格遵守 `contracts/meeting-rules.json` 中的 `R-FACT-01`、`R-FACT-02`、`R-FACT-03`、`R-FACT-04`、`R-FACT-05`，输出字段对齐 `contracts/meeting-artifact.schema.json`。若提供 `user_notes`，自然融合进纪要与需求区块并保持与转写原文隔离。

## 2. 场景专属输出区块
除标准执行摘要、已确认决策、行动事项与未决问题外，必须额外输出以下需求专属区块：
1. **需求变更清单（Scope Delta）**：按 `[变更类型(新增/修改/砍掉) | 模块/功能点 | 具体说明 | 确认状态 | 原文时间戳]` 列出。
2. **业务规则 vs 未确认假设（Business Rules vs Assumptions）**：
   - **已确认业务规则**：可直接写入 BRD/PRD 的确定性口径。
   - **未确认假设**：仅一方提及或尚待验证的逻辑，严禁混入正式规则。
3. **UAT 验收条件线索（Acceptance Criteria Clues）**：从讨论中提取边界条件、异常兜底与核心验收口径。
4. **与既有方案/文档的潜在冲突**：若用户同时提供了现有 BRD/PRD，显式标出本次讨论与旧文档矛盾之处。
