---
name: meeting-tech-design
description: 技术方案评审、架构设计与线上故障复盘专用技能。当会议涉及技术选型对比、ADR 决策、接口与非功能性约束、故障根因与技术债整改时使用。
license: MIT
metadata:
  author: dsh-meeting-workspace
  version: "1.0.0"
---

# 技术方案评审与复盘 (Tech Design & Postmortem)

本技能面向研发架构评审与故障复盘场景，重点沉淀“为什么选 A 不选 B”的决策依据、接口/性能/安全硬约束以及可落地的改进项。

## 1. SSOT 规则遵循
严格遵守 `contracts/meeting-rules.json` 中的 `R-FACT-01`、`R-FACT-02`、`R-FACT-03`、`R-FACT-04`、`R-FACT-05`，输出字段对齐 `contracts/meeting-artifact.schema.json`。若提供 `user_notes`，自然融合进纪要与架构区块并保持与转写原文隔离。

## 2. 场景专属输出区块
除标准执行摘要、已确认决策、行动事项与未决问题外，必须额外输出：
1. **架构决策记录（ADR 风格）**：按 `[议题 | 候选方案对比 | 最终选定(若未拍板标"未决") | 选择/放弃理由 | 原文时间戳]` 输出。
2. **非功能性与边界约束（NFR & Boundaries）**：性能指标、兼容性、并发/锁、安全合规与 Fail-Closed 要求。
3. **（若为故障复盘）根因与防复发措施**：区分直接原因、系统性根因与永久整改行动项。
4. **技术债与遗留风险**：记录本次明确暂缓处理但需后续跟踪的技术债。
