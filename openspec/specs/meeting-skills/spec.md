# meeting-skills Specification

## Purpose
定义 DSH 会议工作台的跨平台原生 Skills（`.dsh/skills/meeting-*`）、SSOT 事实防幻觉与结构化契约（`contracts/`）以及确定性校验门禁基准，使非结构化会议记录能够安全、可追溯地转化为 DSH Agent 可复用的工作上下文。

## Requirements

### Requirement: DSH 原生 Skill 规范、全场景覆盖与混合路由 (REQ-MS-01)
系统 MUST 在 `.dsh/skills/` 下提供符合 DSH 规范的会议总控路由 Skill（`meeting-workspace`）及 5 个垂直场景 Skill（`meeting-minutes`、`meeting-requirements-review`、`meeting-client-discovery`、`meeting-project-sync`、`meeting-tech-design`），每个 Skill MUST 包含合法的 YAML Frontmatter（`name`、`description`）且 `name` 与目录名严格一致。混合会议场景 MUST 采用“1 个主场景框架 + 叠加副场景专属区块”处理；低置信度时显式降级为 `meeting-minutes`。同时契约与总控路由 MUST 支持自定义纪要模板（`scene_type: "custom"` + `template_id`/`template_source`）及用户切换模板重新生成纠偏，且自定义模板产出仍强制受 `R-FACT-01`~`R-FACT-04` 约束。

#### Scenario: SC-MS-01 全场景 Skill 结构、元数据与 SSOT 引用合规
- **AC-01**: 当校验器扫描 `.dsh/skills/meeting-*/SKILL.md` 时，6 个核心会议 Skill 均存在且 `name` 与目录名一致，`description` 非空且明确声明触发场景；所有 Skill 引用的 `R-FACT-*` 规则 ID 均存在于 `contracts/meeting-rules.json` 中，无悬空引用。
- **AC-02（反例拒绝）**: 当任意 Skill 缺失 `name`/`description`、`name` 与目录名不一致、或引用了未在 `contracts/meeting-rules.json` 定义的规则 ID 时，校验器 MUST 判定失败并阻断门禁，且不生成通过报告。

### Requirement: 唯一权威事实防幻觉与防空载契约 (REQ-MS-02)
所有会议场景产出 MUST 遵循 `contracts/meeting-rules.json` 与 `contracts/meeting-artifact.schema.json` 作为唯一权威（SSOT），强制执行 `R-FACT-01`（建议不升格决策）、`R-FACT-02`（未明确负责人/日期标 `待确认`）、`R-FACT-03`（决策与行动项附时间戳证据）与 `R-FACT-04`（匿名说话人不擅自猜名，仅当原文明确或用户通过 `user_speaker_map` 显式核实标注时允许映射），并禁止空负载静默放行及嵌套必填字段空字符串绕过。

#### Scenario: SC-MS-02 Golden 多场景产物与对抗负例校验
- **AC-03**: 使用脱敏中英混杂 Golden 会议样本及对应标准产出（含至少 1 条有效决策或行动项），以及带 `scene_type="custom"` + `template_id` + `template_source="manual"` + `user_speaker_map` 的有效扩展产出，校验器 MUST 验证所有已确认决策与行动项均包含有效时间戳引用、未确认负责人标为 `待确认`、且满足 `contracts/meeting-artifact.schema.json` 必填字段与嵌套 `minLength` 契约。
- **AC-04（伪命中与空载反例拒绝）**: 当产出中出现（a）`decisions` 与 `action_items` 同时为空且 `explicit_empty_reason` 缺失或未包含 `ERR_NO_EXTRACTABLE_ITEMS` 字面量、（b）决策或行动项缺失时间戳证据、（c）编造非原文且未在有效 `user_speaker_map` 标注的负责人（或 `user_speaker_map` 的 key 未出现在转写原文中 / 键值为空）、（d）缺失 `ssot_rule_refs`、或（e）`title`/`executive_summary[*]`/`decisions[*].statement`/`action_items[*].task` 为空白字符串或非字符串类型时，校验器 MUST 明确拒绝并报告对应违规规则 ID。

### Requirement: 术语表格式、能力探测与脏输入 Fail-Closed 保护 (REQ-MS-03)
会议处理入口与校验管线 MUST 兼容能力探测（环境会议工具优先、本地文件回退），严格按 `=>` 语法解析 `contracts/glossary.txt`（支持 `C++`、`AI-Agent`、`HTTP/2` 等含特殊符号术语），并在遇到空/伪非空转写、损坏术语表、非正切片阈值配置或超限上下文时执行 Fail-Closed 或渐进式切片，严禁静默吞错或修改原文。

#### Scenario: SC-MS-03 术语表加载、超限切片与脏输入拒绝
- **AC-05**: 当加载包含 `C++`、`AI-Agent` 等技术术语的 `contracts/glossary.txt` 并执行规范化解析时，解析器 MUST 正确识别 `规范词 => 别名` 映射，且原转写文件前后 SHA-256 哈希完全一致（只读零修改）。
- **AC-06（脏输入与非法阈值反例拒绝）**: 当输入空文本、仅含空白/纯标点的伪非空转写、包含 `0` 个/多个 `=>` 的损坏 `glossary.txt` 行、或设置非正环境变量 `DSH_MEETING_CHUNK_THRESHOLD=0` / `-5` 时，系统 MUST 显式返回 `ERR_EMPTY_TRANSCRIPT` / `ERR_INVALID_TRANSCRIPT` / `ERR_INVALID_GLOSSARY` / `ERR_SCHEMA_VIOLATION` 并中止处理，零副作用（不写入任何输出文件）。
- **AC-07（配置阈值生效）**: 当通过参数或环境变量 `DSH_MEETING_CHUNK_THRESHOLD` 注入较小的正整数阈值（如 `200` 字符）时，切片索引器 MUST 触发分段并输出包含 `chunk_id`、`start_offset`、`end_offset`、`char_count`、`preview` 的索引清单而非全量直出。

### Requirement: 极简 UI/UX 与工程校验解耦规范 (REQ-MS-04)
面向最终用户的桌面工作台 UI/UX MUST 遵循极简浅色风格（以 `docs/dsh-windows-flow.html` 为权威原型），支持在「会议助手」内嵌设置（转写与模型、关键人与术语表、纪要模板、开会提醒）、无时间戳干净富文本/纯文本复制、以及统一悬浮微球状态控制；后台工程门禁（`Gate`）状态标签 MUST NOT 暴露在面向用户的纪要主界面中，而 Windows 本机硬件与宿主依赖能力 MUST 在 `README.md` 中保留清晰的阶段化 TODO 清单。

#### Scenario: SC-MS-04 原型语法完整性与端侧 UI 解耦校验
- **AC-08**: 对 `docs/dsh-windows-flow.html` 执行脚本语法与关键交互元素检查时，内联脚本无语法错误，包含内嵌 4 标签设置、模板管理弹窗、无时间戳富文本复制与统一悬浮微球控制，且纪要详情区不存在「Gate 已校验」等工程状态徽章。
