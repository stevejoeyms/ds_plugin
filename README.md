# DSH Meeting Workspace

> **基于 DSH (DeepSeek Harness) 的个人全场景会议工作台**  
> 核心目标：将会议中的非结构化讨论，转化为 DSH Agent 可持续读取、核对与执行的**可信工作上下文（L4 价值）**，而非仅仅做一个录音转文字工具。

---

> **Windows MVP 协作快照，未发布**：先读[接手与分工](docs/HANDOFF-WINDOWS-MVP.md)和[技术评审稿](docs/PRD-DSH-Meeting-Workspace-Technical-Review.md)。以下 Windows 路线图是上游基线，不代表已验收。
> 2026-12-07：采集加固（设备热切换 / 4 GiB 防护 / 结构化错误码）与 Teams 开会提醒已按 [技术方案](docs/WINDOWS-REMAINING-TECH-PLAN.md) 实现并通过无设备门禁，真机三段待验，进度见 [Windows 闭环报告](docs/WINDOWS-CLOSURE-REPORT.md)。

## 一、整体产品与技术方案

### 1.1 核心架构原则
1. **确定性采集与概率性 Agent 解耦**：用户动作直接控制录音起停与状态（Windows 本机采集/插件），Agent 只负责通过 Tools 读取会议与通过 Skills 加工会议，避免会话关闭或模型超时导致整场会议丢失。
2. **三层数据严格隔离与可重处理**：
   - **原始音频层**：双路独立保存（麦克风 + Windows 系统声音），只读证据，永不覆写。
   - **转写原文层（Transcript）**：带时间戳与匿名说话人标签（`Speaker A` / `未确认`），只读保护。
   - **会中手记层（`user_notes`）**：用户会前/会中/会后手记独立存储，与只读转写原文严格隔离，支持行内编辑与时间锚点回听，并自然融合进纪要正文。
   - **结构化纪要层（Summary）**：基于 SSOT 规则提炼的短纪要、决策、待办与未决问题，自然融合手记内容，支持人工修正后重新生成。
3. **能力探测与渐进式上下文加载**：
   - `meeting-workspace` 总控路由优先探测 DSH 环境是否提供会议读取 Tools；未提供时自动回退读取本地 `.md`/`.txt`/`.json` 文件。
   - 超过 `progressive_char_threshold`（默认 `12000` 字符）时，先生成分段索引，按需拉取证据，避免全量逐字稿塞爆上下文。
4. **事实防幻觉铁律（SSOT）**：
   - `R-FACT-01`：建议与讨论严禁升格为已确认决策。
   - `R-FACT-02`：未明确负责人或截止日期必须显式标为 `待确认`，严禁编造。
   - `R-FACT-03`：每条核心决策与行动项必须附带原文时间戳证据（仅 `evidence_source="user_note"` 时允许 `"会前"`/`"会后"`/`MM:SS`）。
   - `R-FACT-04`：匿名说话人未核实时不得擅自猜名。
   - `R-FACT-05`：会中手记独立隔离、可信融合且疑问/待定想法严禁升格为已确认决策。

---

## 二、当前已完成内容（跨平台 0 返工基线）

本仓库已按 **OpenSpec** 工程基线完成以下跨平台资产交付，并已通过全部校验门禁与归档：

| 目录 / 文件 | 用途说明 |
| :--- | :--- |
| `.dsh/skills/meeting-workspace/SKILL.md` | 总控路由器（单/混合场景识别、能力探测、渐进式切片、术语表加载） |
| `.dsh/skills/meeting-minutes/SKILL.md` | 通用结构化纪要与低置信度兜底 Skill |
| `.dsh/skills/meeting-requirements-review/SKILL.md` | 需求评审与 BRD 对齐（变更清单、业务规则 vs 假设、UAT 线索） |
| `.dsh/skills/meeting-client-discovery/SKILL.md` | 客户澄清与需求访谈（痛点、显性诉求 vs 隐性约束、二次确认清单） |
| `.dsh/skills/meeting-project-sync/SKILL.md` | 项目例会与进度同步（里程碑偏差、阻塞与风险、跨团队依赖） |
| `.dsh/skills/meeting-tech-design/SKILL.md` | 技术方案评审与故障复盘（ADR 决策记录、NFR 约束、技术债） |
| `contracts/meeting-rules.json` | 唯一权威（SSOT）防幻觉规则集、阈值默认值与错误码字典 |
| `contracts/meeting-artifact.schema.json` | 结构化会议产物 JSON Schema 契约 |
| `contracts/glossary.txt` | 术语规范化映射表（`规范词 => 别名1, 别名2` 语法） |
| `scripts/meeting_guard.py` | 0 依赖 Python 3 校验与切片引擎（Skill 校验、v1.1 嵌套/阈值/映射白名单防绕过、Fail-Closed 脏输入拦截、Figma 原型校验） |
| `scripts/run_gate.py` | OpenSpec 双门禁执行器与 `archive-check` 防漂移核验（覆盖 `SC-MS-01~04`） |
| `docs/dsh-windows-flow.html` | Figma Make 对齐后的极简浅色 UI/UX 权威原型（双入口录音、可拖拽缩放速记窗、手记隔离与自然融合、异步生成提醒、无时间戳复制、统一悬浮微球） |
| `tests/golden/` & `tests/test_meeting_guard.py` | 脱敏中英混杂需求评审 Golden 样本与对抗负例单元测试 |
| `openspec/` | OpenSpec 配置、主规格基线 (`openspec/specs/meeting-skills/spec.md`) 与已归档变更 |

---

## 三、Windows 端后续 TODO（接手开发路线图）

> 下一步在 Windows 主力机上，**不要直接从零开发录音与 UI**，请严格按以下阶段推进：

### 已完成（2026-12-07，分支 `feat/windows-closure`）

- [x] `WindowsRecorder.cs`：`IMMNotificationClient` 设备热切换 + 15s 退避 + 内置重采样适配；48 kHz/2 ch 落盘上限防 4 GiB；统一 QPC 基准；`Wave.Packet` 缓冲池；磁盘/RIFF 水位保护；QPC 首包偏差与回退包比例告警；21 个 `RECORDER_*` 结构化错误码与中文指引（可操作告警进入会议行与浮球，遥测电平驱动音量条）。
- [x] Microsoft Teams 开会提醒：只读 `IAudioSessionManager2` 会话探测（零采集、零读屏）、8s 防抖 / 12s 滞回 / 180s 冷却 / 30 分钟免打扰、`teams_status`/`teams_dismiss` RPC、浮球气泡（开录仍走确认弹窗）。
- [x] `stage-meeting-bundle.mjs`：`files` 完整性 + 相对 import 解析 + `manifest-sha256.json`。
- [x] `ui-workspace-e2e.mjs`：Windows 下 `playwright-core` 自动回退加载。
- [ ] 实体双轨 50s、45–90 分钟长会（含热插拔）、强杀恢复：需操作者授权，命令见[闭环报告](docs/WINDOWS-CLOSURE-REPORT.md)第四节。
- [ ] 真实模型「审核 → 新对话草稿」与 rc.5 Electron Desktop 生命周期：需隔离账号与安装环境。

### 阶段 0：Windows 现成插件实机验证（预算 2~4 小时）
- [ ] **DSH 版本与宿主兼容核对**：确认当前 Windows 端 DSH 版本是否满足 `pidizai8-crypto/meeting-recording`（DSH Meeting Recorder，要求 `0.2.2-rc.5` ~ `<0.3.0`）或评估其他候选（`dsh-meeting-memo` / `OMR`）。
- [ ] **悬浮窗状态机与双轨物理隔离测试**：实机验证一键开录、**暂停/继续（同一场会议无缝续录且时间轴连续）**、结束完整状态机；确认落盘音频是否为**独立双轨**（麦克风与系统声音分离），而非不可逆混音。
- [ ] **蓝牙耳机与异常恢复压测**：在 Teams/Zoom/腾讯会议中戴蓝牙耳机录音，故意**切换默认音频设备**、**关闭/切换 DSH 窗口**，验证是否出现静默丢包或录音中断。
- [ ] **中英混杂与说话人实测**：使用 `tests/golden/requirements_review_transcript.txt` 场景或真实会议样本，测试 SenseVoice + CAM++ 的术语准确率与“未确认说话人”比例。

### 阶段 1：最小差异化改造与能力对接（按阶段 0 结果分流）
- [ ] **分流决策**：若现成插件满足采集可靠性但缺工作流，优先基于本仓库 `.dsh/skills/` 做能力对接；若插件无法保活或仅混音，则采用 `DSH Plugin/Skill + 独立 Windows Recorder (如 OMR)` 架构。
- [ ] **外部素材导入、时间分组与搜索、邮件一键复制**：支持导入 `.mp4`/`.wav`/`.mp3`（抽音走默认 ASR API）以及 `.txt`/`.md` 会议文字（跳过 ASR 直接生成纪要与 Todo）；会议库支持**按时间分组与筛选（今天/昨天/更早）+ 关键词搜索（匹配标题、纪要与转写原文）**；支持**一键复制邮件/IM 格式的执行纪要 & Todo**。
- [ ] **ASR 默认外部 API + 固定总结模型选择**：默认优先使用外部 ASR API（本地 ASR 作为后续可选）；插件设置页支持从 DSH 已配置模型中**固定选择**会后自动总结模型（避免随不同会话模型漂移），设置页单面配置即可。
- [ ] **对接 `@会议` Tools**：在 Windows 端实现或适配标准会议读取接口（`meeting_list`、`meeting_read_transcript`、`meeting_search`、`meeting_get_evidence`），使 `meeting-workspace` 自动从本地文件回退模式切换为 Tools 模式。
- [ ] **自定义 ASR Provider & 术语表接入**：支持将 `contracts/glossary.txt` 注入 ASR 热词/后处理管线。
- [ ] **Microsoft Teams 开会弹窗提醒（防忘记录）**：后台轻量检测 Teams 进入通话/麦克风占用状态时，右下角弹出非侵入式提醒（“检测到 Teams 正在开会，是否开始录音？”），由用户确认后启动，绝不自动偷录；其他会议软件暂不接入。
- [ ] **纪要准确性与回溯增强（轻量实用）**：
  - 设置页支持维护**常用关键人名单**（姓名/角色，随术语表一并注入总结上下文），无需每场会来回改说话人，偶有需要时直接修改即可；
  - 支持在转写原文时间戳旁**点击回听对应原声**（基于 `<audio>.currentTime` 定位）；
  - 支持**自动识别会议类型 + 通用模板兜底 + 场景模板重生成**（默认由大模型判断属于需求评审/客户澄清/项目例会/技术复盘等；置信度低或日常闲聊自动回落 `meeting-minutes` 通用纪要；5 套内置模板可编辑/恢复默认，也可创建自定义模板，详情页通过 `重新生成 ▾` 纠偏切换）；
  - 一键复制纪要输出**不含时间戳的富文本**（适配邮件/文档/IM 直接粘贴），富文本预览/纯文本复制/切换模板重生成统一收纳于「更多 `...`」与标题元信息模板菜单；
  - **双入口录音与「先录音、再速记」状态机**：左侧栏「开始录音」主入口 + 右下角悬浮微球/长条双入口，对接本机麦克风/系统音量实现实时音量监测；未开录时屏蔽速记入口，录音中提供默认常驻、可自由拖拽与四向缩放的「会中速记」小窗（缩小先回悬浮长条便于随时续记，再收成微球）；
  - **独立「会中手记」与自然融合（`R-FACT-05`）**：手记独立落盘于 `user_notes`（与只读 `transcript` 隔离），支持行内编辑、会后补记与点击时间锚点回听原声；纪要正文自然融合手记且不堆砌来源徽章。Windows 端实现「根据最新手记更新纪要」时需按手记 ID 做幂等替换/增量更新（避免原型中的 `act-`/`un-act-` 前缀差异与纯追加重复）；
  - **后台异步转写与纪要生成**：停录后立即落盘并创建 `processing` 状态会议条目，后台异步完成转写与纪要生成后，通过悬浮微球脉冲与气泡主动提醒用户查看；
  - **工程校验与 UI 解耦**：`scripts/meeting_guard.py` / `run_gate.py` 门禁（Gate 校验）仅作为底层工程质量与防幻觉校验机制在后台/CI 运行，**不在面向用户的纪要界面中展示「Gate 已校验」等工程状态标签**。
- [ ] **UI/UX 与 Windows 宿主组件对接（遵循 Figma 极简规范）**：Windows 端 DSH 宿主视图与交互样式以 `docs/dsh-windows-flow.html` 为视觉与交互基准，如遇与 `openspec/specs/meeting-skills/spec.md` 功能契约冲突，以功能契约为准。

### 阶段 2：两周真实工作流度量
- [ ] 记录连续两周真实会议数据：每周节省的会后整理时间、人工修正耗时、通过 `@会议` 在 DSH 中继续处理业务（更新 BRD/提取 UAT 等）的复用次数，验证 ROI。

### 阶段 3：按真实痛点演进（未出现不提前开发）
- [ ] 按需引入：会中实时字幕、跨会议决策检索、更多会议软件提醒适配、项目模板扩展。

---

## 四、如何让新环境的 Agent / DSH 快速接手

当你在 Windows 新环境拉取本仓库后，可按以下顺序让新 Agent 读取上下文并验证基线：

1. **让 Agent 优先阅读**：
   - 本文件 `README.md`
   - `openspec/specs/meeting-skills/spec.md`（当前主规格基线）
   - `contracts/meeting-rules.json` 与 `contracts/meeting-artifact.schema.json`
   - `.dsh/skills/meeting-workspace/SKILL.md`
2. **在新环境一键验证基线完整性**：
   ```bash
   python3 scripts/run_gate.py run --run-id gate-win-check
   openspec validate --all --strict
   ```
### Windows 文本试跑（不安装录音插件）

1. 在 DSH Desktop 新会话中选本仓库根目录为工作区。输入：
   > 使用 meeting-workspace 处理 tests/golden/requirements_review_transcript.txt。日期按测试元数据 2026-12-03；不要读取 expected.json。将纪要输出为 mvp-evidence/desktop-draft.json，列出每项原文证据，等我确认后再生成 BRD/UAT 草稿。
2. 从仓库根目录在 PowerShell 执行：
   ```powershell
   python -X utf8 scripts/run_gate.py run --run-id windows-local
   python -X utf8 scripts/run_gate.py archive-check --report .gate/windows-local/report.json
   python -X utf8 scripts/meeting_guard.py validate-artifact --artifact mvp-evidence/desktop-draft.json --transcript tests/golden/requirements_review_transcript.txt
   ```
3. 对照原文确认两条决策，并确保 AI-Agent 入口仍是未决建议。14:00 的「尽量这周五」只能标为建议时间，不能视作承诺；数据团队是沟通对象，不是已确认负责人。确认后再让同一会话生成独立 BRD/UAT 草稿。

### 后续变更

遵循 `openspec/config.yaml` 规范，使用 `openspec new change <name>` 开启新变更（如 `windows-recorder-probe-v1`）。
