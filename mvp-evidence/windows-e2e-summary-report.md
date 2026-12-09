# Windows E2E 报告 — 574714d 隔离宿主真实链路（2026-12-09）

隔离环境：`DSH_HOME=.gate/dsh-home-e2e`，profile `e2e`（由 desktop 配置复制，插件 v0.2.8 = N5pBCz 完整包），
宿主日志 `.gate/e2e-host.out.log`（URL 含 token，永不外传）。真实凭据副本仅用于隔离宿主启动，两轮测试结束均已删除。

> 2026-12-09 追加：应用户要求以 **glm-5.3-flash** 补齐 LLM 真实链路覆盖，Run C 全部通过（见下），原 Run B 阻塞项已被绕开并部分翻转（D2 未在该路由复现）。

## Layer 1 离线（安装 ffmpeg 后）

- `node --test`（全仓库，FFmpeg 9.1 加入 PATH）：**87/87 通过，0 失败，0 跳过**（日志 `.gate/node-test-ffmpeg.log`）。
  原 skip 项 `decodes local MP3 and MP4 with ffmpeg when installed` 实跑通过（454ms）。
- skip 原因（问题 1 答复）：该用例先 `spawnSync('ffmpeg',['-version'])` 探测，找不到即跳过；与其它测试无关，仅因宿主环境未装 ffmpeg。

## Layer 2 真实宿主 UI E2E（Playwright + Chrome 158，headless）

### Run A：真实会议音频 → 本机 ASR → 隐私边界 —— PASS

语料：AMI Meeting Corpus ES2002a Mix-Headset（CC BY 4.0），裁切第 50–90 秒（`ami-es2002a-kickoff-50s.wav`）。
驱动器 `.gate/e2e-wav-run.mjs`（仓库脚本副本，两处记录在案的偏差：①容忍已就绪模型按钮文案差异；②音频元素按 attached 断言，见 D1）。

通过证据（脚本原样输出）：
```json
{"result":"passed","evidence":["global meeting workspace visible","import persisted across leave/reload",
"defect D1 observed: automation audio display:none under Chrome 158 (controls attribute missing)",
"00:10 evidence seek and muted original-audio playback verified via private same-origin WAV route",
"transcript retained without sending to model"]}
```
即：工作台可见 → WAV 导入 → 本机 SenseVoice（资产 512bc1ad…d61b8a）转写 → 跨重载持久化 →
“未在设置允许向固定模型发送转写”隐私边界 → 00:10 证据定位/高亮 → 私有 same-origin WAV 路由（206 / private / no-store / accept-ranges）→ 静音播放。
会议终态 `处理失败` + 隐私提示 = 设计终点（转写留本机，纪要拒跑）。

### Run B：Golden 文本 + 显式上传同意 → 真实 LLM 摘要 —— 被外部阻塞（真实调用已发生）

- 同意门禁、设置持久化、`resolveModelInfo`、真实 `stream` 调用全部发生；产物校验、错误归因、重试流程均按设计工作。
- 路由结果（均为真实调用）：
  - codex/gpt-6.2-sol → **QUOTA**
  - codex/gpt-6-luna → **QUOTA**（订阅额度不可用）
  - deepseek-account/deepseek-flash → **max-tokens** 截断
  - deepseek-account/deepseek-v4-pro → 5 次调用：4 次 **max-tokens**，1 次完整 JSON 但引用区间跨界 → 工作流
    `ERR_MISSING_EVIDENCE` fail-closed 拒绝
- 结论（问题 2 答复）：mock/stub 测试只覆盖路由与校验逻辑；**真实模型生成在其完整到达 `ready` 前，当前被两个独立因素阻断**：
  账号订阅额度（QUOTA）与 deepseek 路由输出上限截断（max-tokens，非确定性）。

### Run C：真实会议音频 + glm-5.3-flash 真实摘要 → ready → guard → review→handoff —— PASS（2026-12-09 追加）

**测试环境 provider 播种（记录在案的偏差，仓库与桌面 profile 均未改动）**：glm-5.3-flash 是 harness 云端会话模型，
本地安装无对应路由（订阅插件仅 codex/Claude/Grok/Copilot/Antigravity）。凭据存储恰有 `ZAI_CODING_CN_API_KEY`
（智谱 GLM Coding CN）。按 dsh-doc 的官方包说明，对 dsh-base 以 id `llm-pi-ai` 挂载的休眠 pi-ai 孪生适配器做
**id 定向 config 覆盖**（`.gate/dsh-home-e2e/profiles/e2e/cordis.patch.yml`），手声明 OpenAI 兼容路由：
`api: openai-completions`、`baseURL: https://open.bigmodel.cn/api/coding/paas/v4`、`models: [glm-5.3-flash]`、
`apiKeyEnv: ZAI_CODING_CN_API_KEY`（凭据引用，密钥不落配置文件）。装载方言实测：新行必须走 `insert:`，
id 定向覆盖仅命中既有行；误插第二个 pi-ai 实例会因 provider 目录冲突激活失败。播种后探针确认
`zai-glm / glm-5.3-flash` 进入会议插件可选模型列表（11 条路由）。

**C-1：AMI 真实音频全链路**（驱动器 `.gate/e2e-run-c.mjs`，偏差同 Run A 另加 RPC 轮询与有界重试）：
`ami-es2002a-first-minute.wav`（60s，CC BY 4.0）导入 → 本机 SenseVoice 转写 → **glm-5.3-flash 真实生成，attempt-1 即 ready**
（日志行 `attempt-1 -> transcribing / summarizing / ready`，`.gate/e2e-run-c.out.log`）。产物诚实性（G2）：
60 秒 kickoff 片段本无决策/行动项，模型**未编造**——decisions=0、action_items=0、open_questions=1，并以
`explicit_empty_reason` 显式声明 `ERR_NO_EXTRACTABLE_ITEMS` 语义（`mvp-evidence/e2e-run-c-artifact.json`）；
摘要两条均带证据时间戳（00:00-00:40、00:50）。`meeting_guard.py validate-artifact --transcript`：**PASS**
（meeting_id 62d41430…，scene meeting-project-sync）。UI 补充断言（`.gate/e2e-run-c2.mjs --evidence-ami`，PASS）：
D1 复现（UA 隐藏音频）、00:10 证据定位/高亮、私有 same-origin WAV 传输（206/private/no-store/accept-ranges）、静音播放；
设置固定路由 `zai-glm/glm-5.3-flash`、`allowTranscriptUpload=true`。

**C-2：Golden 夹具 + glm-5.3-flash → review→handoff 全路径**（`.gate/e2e-run-c2.mjs --fixture`）：
golden 文本导入 → glm-5.3-flash 真实生成 ready（v1），decisions=2、action_items=2、open_questions=3，
scene meeting-requirements-review，决策均 `status:"已确认"` 且带 `evidence_quote/evidence_timestamp/evidence_source:"transcript"`
（如 02:18-02:45「二期保留现有指标口径，作为已确认规则写进 brd」）。guard validate-artifact：**PASS**（v1 与 retry 后 v2 两版均过）。
审核→交接：勾选 1 条决策（0→1 计数）、未勾选行动项保持未勾、“已保存审核结果。”、**「继续对话」原生 composer
仅含已勾选事实、无用户消息流、无剪贴板兜底**（`mvp-evidence/e2e-run-c2-handoff.png`，result JSON `e2e-run-c2-mode-b-result.json`）。
复用产物时经 RPC `retry` 清审核态并二次真实生成（v2，约 113s，`queued→summarizing→ready`）——顺带验证 ready 会议的 retry 路由。

**关键结论翻转与新增发现**：

- **D2 未在 glm-5.3-flash 复现**：3 次真实调用（C-1 ×1、C-2 ×2）全部一次到达 ready，无 max-tokens 截断——
  deepseek 路由的截断是该模型族的问题，不是流水线普遍缺陷。
- **G2（正面，G1 的成功侧镜像）**：真实模型在“无证据可提取”场景下产出显式空声明而非编造，guard 的
  R-FACT-01..05 与 explicit_empty_reason 规则对真实产物双向验证。
- **D3（仓库 E2E 脚本缺陷）**：`scripts/ui-workspace-e2e.mjs:190-191` 的链式定位器
  `minutes.locator('.mw-minutes > section')` 在 Playwright 中**永不匹配**（链式作用域内 `>` 组合器无法锚定作用域根自身；
  实测 chainSections=0 vs 单作用域=4）。即 review→handoff 断言即使拿到 ready 产物也从未可能通过，属死代码路径；
  包装脚本改用渲染器稳定类 `section.mw-sec-decisions/.mw-sec-actions`。
- **D3b（同上路径）**：`ui-workspace-e2e.mjs:201/203` 使用 `waitFor({state:'checked'/'unchecked'})`，
  而 `locator.waitFor` 仅接受 attached|detached|visible|hidden——该路径首次真实执行即抛参数错误。
  包装脚本以 `waitForFunction` 断言勾选态替代。
- C-1 成功 JSON 未落盘说明：Run C 首跑在 review 步骤失败（D3），成功路径的 result JSON 写在其后，故 C-1 证据由
  `e2e-run-c-meeting.json`、`e2e-run-c-artifact.json`、`.gate/e2e-run-c.out.log`、guard 输出与 Mode A 结果承载。

## 缺陷/发现清单

| 编号 | 级别 | 内容 |
|---|---|---|
| D1 | 产品缺陷（自动化契约） | `client.js` 的 `<audio class="mw-audio-hidden">` 无 `controls` 属性；Chrome UA `audio:not([controls]){display:none!important}` 使其完全不可见，作者样式（含 `!important`）无法覆盖。`ui-workspace-e2e.mjs` 的 `waitFor visible` 断言在真实 Chrome 上不可达成；设计文档“保留 1px×1px 自动化可见”意图失效。修复建议：给该元素加 `controls` 属性（配合 1px 隐藏），或将自动化契约改为 attached+行为断言。 |
| D2 | 产品缺陷（生成可靠性，路由特定） | 纪要生成在 deepseek-account 两模型上以 `max-tokens` 截断失败（复现 5/6）；`generateMinutes` 的 maxTokens 上限与推理类模型的推理消耗不匹配，无续写/预算处理。**Run C 翻转：glm-5.3-flash 路由 3/3 真实调用一次到达 ready，D2 未复现**——截断限于 deepseek 模型族。 |
| D3 | 测试脚本缺陷（仓库） | `ui-workspace-e2e.mjs:190-191` 链式定位器 `minutes.locator('.mw-minutes > section')` 在 Playwright 中永不匹配（链式作用域无法锚定 `>` 左侧到作用域根；实测 0 vs 单作用域 4）。review→handoff 断言为死代码路径，即使 D2/QUOTA 解决也无法通过。修复：改用单作用域选择器或 `section.mw-sec-decisions/.mw-sec-actions`。 |
| D3b | 测试脚本缺陷（仓库） | `ui-workspace-e2e.mjs:201/203` 的 `waitFor({state:'checked'/'unchecked'})` 使用了 `locator.waitFor` 不支持的状态（仅 attached/detached/visible/hidden），路径首次真实执行即抛错。修复：用 `expect(locator).toBeChecked()` 或 `waitForFunction`。 |
| G1 | 防幻觉门禁验证（正面） | 真实模型两次产出“引用文本跨区间终点”的证据（11:20-11:45、02:18-02:45），工作流均以 `ERR_MISSING_EVIDENCE` 拒绝——R-FACT-03 证据定位在真实模型输出上生效。 |
| G2 | 防编造行为验证（正面，Run C） | 真实 glm-5.3-flash 在无证据可提取的 60s kickoff 片段上产出显式空声明（decisions=0/actions=0 + explicit_empty_reason），未编造条目；两版真实产物（C-1、C-2 v1/v2）均过 `meeting_guard.py validate-artifact`（含 --transcript 证据定位）。 |
| U1 | UX 正面 | QUOTA/max-tokens/ERR_MISSING_EVIDENCE 均以可读中文归因呈现，重试入口可用。 |

## 未覆盖（留给用户或需外部条件）

- 真实麦克风/系统声双轨物理录音（用户自测，目标已声明）。
- 21 分钟完整 AMI 音频的本机转写（每 10s 分片 60s CLI 超时，D-long 既有限制，与本轮无关）。
- codex 订阅额度恢复后的 QUOTA 复测（本轮以 glm-5.3-flash 达成 LLM 覆盖目标，非必需）。

## 证据文件

- `.gate/node-test-ffmpeg.log`（87/87）
- `mvp-evidence/e2e-run-a-result.json`（Run A 原始输出）
- `mvp-evidence/ami-es2002a-asr-excerpt.txt`、`ami-attribution.txt`（真实语料与归属）
- `mvp-evidence/e2e-settings.png`、`e2e-golden-state.png`、`e2e-audio-probe.png`（关键状态截图）
- `.gate/e2e-host.out.log`（宿主日志，URL token 未脱敏，勿外传）
- `.gate/dsh-home-e2e/profiles/e2e/cordis.patch.yml`（Run C 的 pi-ai 路由播种，无密钥）
- `.gate/e2e-run-c.mjs`、`.gate/e2e-run-c.out.log`（C-1 驱动器与状态迁移日志）
- `mvp-evidence/e2e-run-c-meeting.json`、`e2e-run-c-artifact.json`、`e2e-run-c-transcript.txt`（C-1 真实产物与转写）
- `.gate/e2e-run-c2.mjs`、`.gate/e2e-run-c2-b.out.log`（C-2 驱动器与日志）
- `mvp-evidence/e2e-run-c2-meeting.json`、`e2e-run-c2-artifact.json`、`e2e-run-c2-transcript.txt`（C-2 真实产物 v2）
- `mvp-evidence/e2e-run-c2-mode-a-result.json`、`e2e-run-c2-mode-b-result.json`（C-1 UI 补充断言 / C-2 全路径结果）
- `mvp-evidence/e2e-run-c-ami-evidence.png`（Mode A 证据链）、`e2e-run-c2-handoff.png`（交接 composer）
- `.gate/e2e-probe-models.mjs`（模型路由探针）、`.gate/e2e-debug-minutes.mjs`（D3 诊断探针）
- `mvp-evidence/e2e-run-c-failure.png`（C-1 ready 纪要 UI，D3 失败现场）、`e2e-run-c2-b-failure.png`（已审核 2/4 现场）
