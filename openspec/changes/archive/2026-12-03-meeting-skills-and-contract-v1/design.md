# Design: DSH 全场景 Meeting Skills 与 SSOT 契约

## 1. 模块边界与职责划分
- **契约与基线层 (`contracts/`)**：双文件 SSOT 分工：
  - `contracts/meeting-rules.json`：唯一权威承载 `R-FACT-*` 规则集、渐进式读取阈值默认值（`progressive_char_threshold: 12000`）与 `ERR_*` 错误码字典。
  - `contracts/meeting-artifact.schema.json`：唯一权威承载结构化纪要字段契约（`scene_type`、`secondary_scenes`、`decisions`、`action_items`、`open_questions`、`ssot_rule_refs` 等）。
  - `contracts/glossary.txt`：术语映射基线，唯一分隔符为 `=>`（`规范词 => 别名1, 别名2`），`#` 为注释，空行忽略。
- **DSH Skills 层 (`.dsh/skills/`)**：
  - `meeting-workspace`：总控路由入口。识别单场景或混合场景（采用“**1 个主场景框架 + 叠加副场景专属区块**”；低置信度时降级为 `meeting-minutes` 并提示确认），加载术语表，按渐进式策略切片读取。
  - 5 个垂直场景 Skill：`meeting-minutes`、`meeting-requirements-review`、`meeting-client-discovery`、`meeting-project-sync`、`meeting-tech-design`。各 Skill 仅定义场景专属关注点与模板段落，**禁止重复抄写或改写 `R-FACT-*` 条文与阈值数字**，统一声明引用 SSOT。
- **确定性校验与门禁层 (`scripts/`, `tests/`)**：0 第三方依赖 Python 3 工具，校验 Skill 格式、SSOT 规则引用一致性、Golden 产物防空载与对抗负例拒绝。

## 2. 核心不变量与配置优先级
1. **三层隔离与只读不变量**：原始音频、转写原文（`transcript`）、结构化纪要（`summary`）严格分层，任何处理严禁修改转写原文（测试以 SHA-256 哈希不变性校验）。
2. **事实防幻觉不变量**（归属 `contracts/meeting-rules.json`）：
   - `R-FACT-01`：建议/讨论严禁升格为已确认决策。
   - `R-FACT-02`：未明确提及的负责人或截止日期必须标为 `待确认`，严禁推测编造。
   - `R-FACT-03`：每条已确认决策与行动项必须附带原文时间戳（如 `12:35`），严禁空时间戳或无证据放行。
   - `R-FACT-04`：匿名说话人标签（如 `Speaker A`、`未确认`）未核实时不得擅自映射为真实姓名。
3. **防空负载（Vacuous Pass）不变量**：`decisions` 与 `action_items` 同时为空且未显式声明 `ERR_NO_EXTRACTABLE_ITEMS` 时，校验器必须判定失败。
4. **渐进式读取阈值注入优先级**：`CLI/函数显式参数 > 环境变量 DSH_MEETING_CHUNK_THRESHOLD > contracts/meeting-rules.json 默认值`。超阈值时输出分段索引（`chunk_id`、`start_offset`、`end_offset`、`char_count`、`time_range`、`preview`）。

## 3. 兼容策略与故障处理（Fail-Closed）
- **能力探测（Capability Adapter）**：`meeting-workspace` 按“探测当前 DSH 环境是否提供会议读取/检索工具 → 若有则优先通过工具按需读取 → 否则回退读取本地 `.md`/`.txt`/`.json` 文件”执行，不强耦合未冻结的第三方 Tool 命名。
- **脏输入 Fail-Closed**：空文本、仅含空白/纯标点/无有效内容的伪非空转写，统一返回 `ERR_EMPTY_TRANSCRIPT` / `ERR_INVALID_TRANSCRIPT`；术语表行含 `0` 个或多个 `=>`、或规范词/别名为空时，返回 `ERR_INVALID_GLOSSARY`，均保持零副作用中止。
- **跨平台路径**：所有脚本使用 `pathlib.Path` 与 UTF-8 编码，确保 Mac 开发与 Windows 运行行为一致。
