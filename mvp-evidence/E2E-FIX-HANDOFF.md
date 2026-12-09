# E2E 修复任务交接 — 574714d 基线（Run A/B/C 全量报告附带）

> 给修复模型的入口文档。完整报告：`mvp-evidence/windows-e2e-summary-report.md`（含全部证据索引）。
> 本分支自被测提交 `574714de0e65fc336c7003378f7303564b833084` 拉出（该提交领先本地 main 9 个提交，
> 是 Windows E2E 实际验证的基线）。环境：Windows 11、Chrome 158（`channel:'chrome'` headless）、
> playwright-core 1.65.2、插件 v0.2.8（打包目录 `.gate/meeting-bundle-N5pBCz/`）。

## 修复任务（按优先级）

| 编号 | 位置 | 问题 | 修复建议 | 回归验收 |
|---|---|---|---|---|
| **D3** | `scripts/ui-workspace-e2e.mjs:190-191` | 链式定位器 `minutes.locator('.mw-minutes > section')` 在 Playwright 中**永不匹配**：链式查询的作用域根自身不能作为 `>` 组合器的左侧锚点（实测：链式 sections=0，单作用域=4）。review→handoff 断言因此成为死代码路径，即使产物 ready 也必然超时 | 改为单作用域 `workspace.locator('.mw-minutes > section')`，或直接用渲染器稳定类 `section.mw-sec-decisions` / `section.mw-sec-actions`（`plugins/meeting-workspace/client.js:1909-1910`） | 参照修正版包装脚本 `.gate/e2e-run-c2.mjs`（Mode B）：在 ready 产物上勾选决策 → 计数 0→1 → 继续对话 → composer 断言全部通过 |
| **D3b** | `scripts/ui-workspace-e2e.mjs:201/203` | `locator.waitFor({state:'checked'/'unchecked'})` 使用了不存在的状态——`locator.waitFor` 仅接受 `attached/detached/visible/hidden`（playwright-core 1.65.2 实测抛参数错误）。与 D3 同属从未被执行过才会潜伏的死代码 | 改用 `expect(locator).toBeChecked()`（需 @playwright/test 运行器）或 `page.waitForFunction` 检查 checkbox `.checked` | `.gate/e2e-run-c2.mjs` 已用 `waitForFunction` 等价断言，可作为实现参照 |
| **D1** | `plugins/meeting-workspace/client.js`（`client.js:2246` 附近，自动化音频元素） | `<audio class="mw-audio-hidden">` 无 `controls` 属性；Chrome UA `audio:not([controls]){display:none!important}` 使其完全不可见，作者样式（含 `!important`）无法覆盖。设计文档"保留 1px 自动化可见"意图失效 | 方案 A：给该元素加 `controls` 属性并保持 1px 尺寸；方案 B：维持现状但把自动化契约改为 `attached` + 行为断言（包装脚本已按 B 实现） | `.gate/e2e-run-c2.mjs --evidence-ami`（Mode A）当前按 D1 前提断言 `display==='none'`；采用方案 A 后需同步翻转该断言 |
| **D2**（可选，路由特定） | `plugins/meeting-workspace/host-engine.js:452-484`（`generateMinutes` 预算） | `maxTokens = min(defaultMaxTokens ?? 8192, 8192, floor(window/2))`；deepseek-account 两模型推理消耗超预算，截断复现 5/6；无续写/预算处理。**glm-5.3-flash 路由 3/3 一次到达 ready，未复现**——问题限于 deepseek 推理族 | purpose=`meeting-summary` 时提高输出预算或禁用推理；或实现续写拼接 | deepseek-v4-pro 复跑 Run B（`.gate/e2e-run-b2.mjs`）不再出现 `纪要模型未正常完成（max-tokens）` |

## 回归基线（当前已全绿，修复后不得回退）

- 离线单测：`node --test` 全仓库 **87/87**（需 FFmpeg 9.1 在 PATH；日志 `.gate/node-test-ffmpeg.log`）。
- Run A（真实音频→本机 ASR→隐私边界）：`.gate/e2e-wav-run.mjs`，证据 `mvp-evidence/e2e-run-a-result.json`。
- Run C-1（真实音频→ASR→**glm-5.3-flash 真实摘要**→guard）：`.gate/e2e-run-c.mjs`；产物 `mvp-evidence/e2e-run-c-meeting.json` / `e2e-run-c-artifact.json`；guard PASS。
- Run C-Mode A（00:10 证据定位 + 私有传输 + 静音播放）：`.gate/e2e-run-c2.mjs --evidence-ami --meeting-id <id>`；`mvp-evidence/e2e-run-c2-mode-a-result.json`。
- Run C-2（夹具→真实摘要→review→handoff）：`.gate/e2e-run-c2.mjs --fixture`；`mvp-evidence/e2e-run-c2-mode-b-result.json`。
- guard 校验：`python scripts/meeting_guard.py validate-artifact --artifact <artifact.json> --transcript <transcript.txt>`（真实产物 3 份全部 PASS）。

## 隔离宿主复跑要点（踩坑记录）

1. 隔离 home：`DSH_HOME=<repo>/.gate/dsh-home-e2e`（profile `e2e` 已复制 desktop 配置并 link 安装插件）。
2. **凭据副本**：需把 `%USERPROFILE%\.dsh\.credentials.yaml` 与 `llm-deepseek/` 复制进隔离 home，测完删除（本分支不含任何凭据）。
3. **glm-5.3-flash 路由播种**：`mvp-evidence/run-c-pi-ai-provider-patch.yml` = 隔离 profile 的 `cordis.patch.yml`。
   对 dsh-base 休眠行 id `llm-pi-ai` 做 id 定向 config 覆盖（**新行必须用 `insert:`；id 覆盖只命中既有行**；
   重复 insert 会因 provider 目录冲突激活失败）。`apiKeyEnv: ZAI_CODING_CN_API_KEY` 为凭据引用，密钥不入库。
4. **宿主启动**：用 `Start-Process -FilePath <DeepSeek Harness.exe> -ArgumentList '"<bin.js>"','--profile','e2e','--no-open','--port','0' -RedirectStandardOutput/-RedirectStandardError`，
   前置 `ELECTRON_RUN_AS_NODE=1`、`DSH_NODE_EXECUTABLE=<exe>`、`DSH_HOME=<隔离home>`。
   注意：在后台 pwsh 任务里用 `&` 启动会因 bin.js 守护进程化丢失 stdout（URL/token 拿不到）；Start-Process + 重定向可稳定捕获
   `.gate/e2e-host.out.log` 中的 `dsh web: http://127.0.0.1:<port>/?<token>` 行（**该文件含 token，永不入库**）。
5. 音频夹具本地留存、未入库（CC BY 4.0，归属见 `mvp-evidence/ami-attribution.txt`）：
   `ami-es2002a-first-minute.wav`（60.0s，SHA256 89AE1A1F725BB4E11CE87AD5AB40E32B37C765ED76AFCFEA1EC157AAA47AAB90）、
   `ami-es2002a-kickoff-50s.wav`（00:50–01:30，SHA256 4361291D0335A12E74199EE35A14AC2748102DD73F29FCDAC4235CF909D29B0C）。

## 证据文件清单（本分支已含）

报告、Run A/B/C 结果 JSON、两份真实产物（meeting+artifact+transcript）、guard 输出（见报告）、
全部包装脚本（`.gate/*.mjs`，与仓库脚本的偏差均在文件头注释）、关键截图、FFmpeg 单测日志。
