---
name: meeting-workspace
description: DSH 会议工作台总控入口与场景路由器。当用户需要处理会议记录、通过 @会议 或本地转写文件生成纪要、提取需求/待办/风险或进行混合会议分析时使用。
license: MIT
metadata:
  author: dsh-meeting-workspace
  version: "1.0.0"
---

# DSH 会议工作台总控路由 (Meeting Workspace Router)

你正在运行 DSH 会议工作台总控技能。你的职责是将非结构化的会议转写文本转化为可信、可追溯、可直接用于后续工作的结构化资产，而不是简单地“重写一遍对话”。

## 1. 唯一权威契约（SSOT）
在任何处理前，必须读取并严格遵守以下项目基线文件（禁止自行编造或覆盖规则）：
- 事实防幻觉与错误码字典：`contracts/meeting-rules.json`（强制执行规则：`R-FACT-01`、`R-FACT-02`、`R-FACT-03`、`R-FACT-04`、`R-FACT-05`）
- 结构化产物契约：`contracts/meeting-artifact.schema.json`
- 术语规范化映射表：`contracts/glossary.txt`（仅使用 `=>` 分隔符）

## 2. 能力探测与双模输入（Capability Adapter）
按以下优先级获取会议内容，严禁在工具缺失时编造内容：
1. **环境工具优先**：探测当前 DSH 会话是否已注入会议读取/检索工具（如会议列表、转写读取、证据片段检索等）；若可用，**先读取会议元数据与摘要**，仅在需要核对细节时按时间段/关键词按需拉取原文。
2. **本地文件回退**：若当前环境尚无会议插件工具（例如离线处理或 Mac 开发阶段），直接读取用户提供的本地 `.md` / `.txt` / `.json` 转写文件或对话内粘贴文本。
3. **只读保护与会中手记双源隔离**：严禁修改、覆盖或删除原始音频与原始转写原文（`transcript`）；若同时传入用户会前/会中/会后手记（`user_notes`），须作为第二输入源独立保留，自然融合进「会议纪要」的摘要、决策、行动项或未决问题，不额外堆砌来源徽章；若手记仅为疑问或未定想法，严禁升格为已确认决策（`R-FACT-01` / `R-FACT-05`）。

## 3. 脏输入拦截与渐进式读取（Fail-Closed）
- 若输入为空、仅含空白或无有效发言内容，立即中止并报告 `ERR_EMPTY_TRANSCRIPT` / `ERR_INVALID_TRANSCRIPT`。
- 若转写文本字符数超过 `contracts/meeting-rules.json` 定义的 `progressive_char_threshold`，**禁止一次性全量塞入分析**；先运行 `python scripts/meeting_guard.py chunk --input <file>`（无 `python` 时使用 `python3`） 获取分段索引，再逐段提取并汇总证据。
- 加载 `contracts/glossary.txt` 将同音错别字/英文别名规范化（如 `cpp` → `C++`），仅修正输出纪要中的术语表达，不改动原转写文件。

## 4. 全场景路由与混合会议裁决
根据会议内容识别意图，按以下规则路由至垂直场景 Skill：

| 场景特征 | 路由目标 Skill |
| :--- | :--- |
| 常规对齐、无明显专项特征或意图置信度低 | `meeting-minutes`（默认兜底） |
| PRD/BRD 评审、需求变更、验收标准（UAT）确认 | `meeting-requirements-review` |
| 客户访谈、业务痛点挖掘、售前/实施需求澄清 | `meeting-client-discovery` |
| 周会/站会进度同步、阻塞排查、跨团队排期 | `meeting-project-sync` |
| 架构选型、接口设计评审、线上故障复盘 | `meeting-tech-design` |

**混合会议处理规则**：
若单场会议同时包含多个强意图（例如“客户澄清中现场确认了需求变更”）：
1. 选定 1 个**主场景**（`scene_type`）作为输出主框架；
2. 将次要意图列为 `secondary_scenes`，在主框架末尾**叠加副场景专属区块**，严禁丢弃非主场景的关键信息；
3. 若置信度不足，显式降级为 `meeting-minutes` 并提示用户确认会议类型。

**自定义模板、关键人与输出形态边界**：
1. 当用户选择自定义纪要模板或通过「重新生成 ▾」切换模板纠偏时，可输出 `scene_type: "custom"`（或对应内置场景 ID）并附带 `template_id`、`template_name`、`template_source`（`"auto"` | `"manual"`），仍必须严格遵守 `R-FACT-01`~`R-FACT-05`。
2. 设置页维护的 `key_contacts`（常用关键人名单）仅作候选上下文提示，**严禁模型擅自将 `key_contacts` 写入 `user_speaker_map`**；仅当用户显式核实标注后才可引用。
3. 面向邮件/IM 的“复制纪要”可剥离时间戳以保持排版干净，但结构化产物 JSON 仍必须保留 `evidence_timestamp`（转写来源强制 `MM:SS`，`evidence_source="user_note"` 允许 `"会前"`/`"会后"`/`MM:SS`）以满足 `R-FACT-03`、`R-FACT-05` 与原声定位回听。
4. 端侧呈现对齐「会议纪要 / 会中手记 / 转写原文」三标签极简结构。

## 5. 产物校验（Gate）
对于本地转写生成的 JSON 草稿，使用 `python scripts/meeting_guard.py validate-artifact --artifact <draft.json> --transcript <原文>`（无 `python` 时使用 `python3`）。转写证据使用原文行首的 `MM:SS` 或由两个实际时间戳组成的范围；没有原始时间戳时只输出待核草稿，不捏造。校验通过只表示结构和位置可核对，不代表内容已经确认。

输出包含决策、行动项和原文引用的待审草稿，提醒用户逐条核对；未经用户确认不得将其写入真实 BRD、创建任务或作为正式验收标准。用户确认后才从确认项生成 BRD 差异和 UAT 草稿，并将猜测、测试前提和未决问题分开。
