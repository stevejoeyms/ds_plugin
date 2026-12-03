# Tasks: meeting-skills-and-contract-v1

Impact-Categories: content-budget, contract-ssot

- [x] 1.1 建立双文件 SSOT 契约与 `=>` 语法术语表基线 (`contracts/meeting-rules.json`, `contracts/meeting-artifact.schema.json`, `contracts/glossary.txt`) | 绑定场景: `SC-MS-01`, `SC-MS-02`, `SC-MS-03` | 层级: 契约校验 | 证据路径: `contracts/`
- [x] 1.2 实现 DSH 总控路由 Skill (`.dsh/skills/meeting-workspace/SKILL.md`)，覆盖单场景/混合场景路由、能力探测（Tools 优先/本地文件回退）、渐进式切片与术语表加载 | 绑定场景: `SC-MS-01`, `SC-MS-03` | 层级: 契约校验 + Golden 回放 | 证据路径: `.dsh/skills/meeting-workspace/SKILL.md`
- [x] 1.3 实现 5 大垂直会议场景 Skills (`meeting-minutes`, `meeting-requirements-review`, `meeting-client-discovery`, `meeting-project-sync`, `meeting-tech-design`)，统一引用 SSOT 规则 ID | 绑定场景: `SC-MS-01`, `SC-MS-02` | 层级: 契约校验 | 证据路径: `.dsh/skills/meeting-*/SKILL.md`
- [x] 1.4 构建 0 依赖跨平台 Python 3 校验与切片引擎 (`scripts/meeting_guard.py`, `scripts/run_gate.py`)，含空负载拦截、伪非空文本拦截、`glossary.txt` 严格校验、SSOT 交叉核对、阈值注入切片与 `.gate/<runId>/report.json` 生成 | 绑定场景: `SC-MS-01`, `SC-MS-02`, `SC-MS-03` | 层级: 单测 + 真实 Golden E2E | 证据路径: `scripts/meeting_guard.py`, `scripts/run_gate.py`
- [x] 1.5 构建脱敏中英混杂多场景 Golden 测试样本与对抗负例测试集 (`tests/golden/`, `tests/test_meeting_guard.py`)，覆盖正例、空载/伪命中反例、脏输入、SHA-256 原文只读不变性、配置阈值注入与 `archive-check` 拒绝测试 | 绑定场景: `SC-MS-01`, `SC-MS-02`, `SC-MS-03` | 层级: 单测 + 真实 Golden E2E | 证据路径: `tests/test_meeting_guard.py`, `tests/golden/`
- [x] 1.6 执行全量门禁、生成固定 `verification.md` 证据报告并完成独立只读盲审与归档 | 绑定场景: `SC-MS-01`, `SC-MS-02`, `SC-MS-03` | 层级: 归档前后双门禁 | 证据路径: `openspec/changes/meeting-skills-and-contract-v1/verification.md`, `.gate/`
