# DSH 会议工作台｜接手说明

Windows MVP 协作快照，未发布。上游基线 `babb0c9`；只共享源码、测试和脱敏摘要。不要清理或覆盖原开发者工作树。

## 2026-12-07 闭环更新（分支 `feat/windows-closure`）

技术方案 `docs/WINDOWS-REMAINING-TECH-PLAN.md` 的模块一、模块二已落地，模块三的自动化可执行部分已交付，详见 [Windows 闭环报告](WINDOWS-CLOSURE-REPORT.md)。

- **采集加固**：默认设备热切换（`IMMNotificationClient` + 15s 退避 + 内置重采样适配）、48 kHz / 2 ch 落盘上限、QPC 统一基准与首包偏差/回退包比例告警、`Wave.Packet` 缓冲池、磁盘与 RIFF 水位保护、21 个 `RECORDER_*` 结构化错误码及其中文指引；degraded/disk/timestamp 等可操作告警会进入会议行与浮球，`telemetry` 真实电平驱动音量条。双 WAV 单轨文件契约与 `recorder-checkpoint.json` `version: 1` 未变。
- **Teams 提醒**：`native/TeamsDetector.cs` + `native/teams-detector.ps1` + `teams-monitor.js` + `teams_status`/`teams_dismiss` RPC + 浮球气泡。仅只读探测麦克风采集会话，8s 进入防抖、12s 离开滞回、停录后 180s 冷却、30 分钟免打扰；开录仍走既有确认弹窗。
- **门禁**：49 项 Node + 14 项 Python + 6 项 OpenSpec 检查全部通过；两个 C# 子程序编译通过；文件级检查点争用与纯内存重采样测试通过。**尚未进行实体录音、真实模型交接与 Electron Desktop 安装验收**，这三段需要操作者在场。

## 已验证 vs. 未验证

- Windows 上真实 rc.5 隔离 Web 宿主：原生左导航进入独立会议主区，不依赖聊天右栏；同一会议刷新可找回；本机 SenseVoice、本地音轨 200/206、00:10 定位与播放通过。45 分钟**合成**负载完成 ASR，不代表真会议录音质量或长时间采集。
- 默认关闭音频和转写外发，两个设置独立、无静默外部回退。审核版本、重试恢复和只交接已审核项有服务层测试；**真实模型 → 审核 → 新 DSH 对话**还没有端到端证据。
- [详细验收](../mvp-evidence/workspace-e2e-status.md)：浮球在 DSH 「插件」页可展开、打开会议页。是 DSH 内浮层，不是 Windows 跨应用置顶窗。这不证明录音状态下的跨页控制已经通过。
- 正式会议仅恢复 18.9 秒双轨并本地转写，未外发，整场验收失败。原生修复已加入检查点唯一临时文件、Windows 文件争用重试、持久检查点心跳与停滞告警。修复后实际双轨落盘 58.18 秒并确认停止；该次脚本在读状态时超时。**最新**复测换成共享浏览器 Cookie 的 Playwright API 请求读取后，在切到「插件」页、展开浮球后，等待浮球「结束录音」可见超时（8 秒）；清理路径确认停录并留下双轨 27.67 秒。不要把这次回归记成通过；两条复测任务最终显示处理失败，不能仅据此认定采集失败（媒体已落盘，处理与采集是不同阶段）。
- 最近一次全量回归：29 项 Node + 14 项 Python 通过；Windows 文件争用专用测试另有通过记录。Electron Desktop 独立 profile 安装、停用与恢复原生页面未验；生产 GUI 未装新版。

## 恢复后按顺序做

1. 优先修浮球活动状态。对照 [client.js](../plugins/meeting-workspace/client.js)、[service.js](../plugins/meeting-workspace/service.js)和[现场驱动](../scripts/ui-workspace-live-record.mjs)。检查切主页面后 overlay 是否重新挂载、poll 的 life/abort、2.5s 列表/detail 查询、按钮 hidden/accessible 状态；失败时记录无敏感信息的 overlay data-status、展开状态、RPC 状态。先用受控状态回归 UI，再在授权且环境合适时跑实体双轨：开始、切页、从浮球看到并可操作、暂停计时冻结、继续、45–60 秒、停止、两条 WAV 时间轴与信号验证。打开设备须有授权；别默认重开真实会议。失败要按本次会议 ID 确认停止，关浏览器不等于停录。
2. 用隔离环境单独登录的真实模型，仅用脱敏 Golden；人工确认一项后进入新 DSH 会话，验证草稿包含确认项、排除未确认项且未自动发送。不要复制用户现用 DSH 凭据，也不要把正式会议材料发给模型。参照 [回归脚本](../scripts/ui-workspace-e2e.mjs)与[会话交接实现](../plugins/meeting-workspace/handoff.js)。
3. 用 [打包脚本](../scripts/stage-meeting-bundle.mjs) 从当前源码重新生成包，验证 rc.5 Electron Desktop 的安装、进入独立页、停用和回到原生视图，完成长时真实采集验收。旧归档包不代表当前工作树。用 Luna Medium 做机械回归/样本准备。

隔离数据在 .gate/workspace-e2e-home；不要清理、提交或分享其中的记录、实际会议原音、转写或宿主日志。日志含本机登录令牌，仅供测试脚本在本地解析。UI 基准始终是 [Git 原型](dsh-windows-flow.html)，不是旧版右栏截图。

## 并行分工

- UI / 浮球（最高优先）：先模拟活动状态下切到「插件」和聊天，定位重挂、轮询、展开和停录；再安排授权实采。
- Windows 采集：从 [WASAPI 与检查点说明](../plugins/meeting-workspace/native/README.md)开始，无设备先验故障恢复；长会和设备变更待真机。
- 模型交接：[服务与草稿实现](../plugins/meeting-workspace/handoff.js)以及[浏览器回归](../scripts/ui-workspace-e2e.mjs)；仅使用隔离配置和脱敏 Golden。
- Desktop：从源码[打包](../scripts/stage-meeting-bundle.mjs)，隔离 rc.5 profile，不改生产 DSH。
- 整体评审：按[技术评审稿](PRD-DSH-Meeting-Workspace-Technical-Review.md)给出阻断项及验证信号。各任务从本 WIP 基点单独建分支。

## 无设备回归

```powershell
node --test tests/meeting-engine.test.mjs tests/meeting-host.test.mjs tests/meeting-workflow.test.mjs tests/meeting-ui-overlay.test.mjs tests/meeting-teams.test.mjs tests/meeting-bundle.test.mjs plugins/meeting-workspace/native/recorder-health.test.js plugins/meeting-workspace/native/recorder-recovery.test.js plugins/meeting-workspace/native/recorder-protocol.test.js plugins/meeting-workspace/native/teams-monitor.test.js
python -B -X utf8 -m unittest discover -s tests -p test_meeting_guard.py
python -X utf8 scripts/run_gate.py run --run-id gate-windows-closure
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File plugins/meeting-workspace/native/recorder-checkpoint.test.ps1
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File plugins/meeting-workspace/native/recorder-resampler.test.ps1
```

快照前（`babb0c9`）Node 29 项、Python 14 项通过。闭环后（`c91e7b1` + `feat/windows-closure`）Node 49 项、Python 14 项、OpenSpec 6 项检查通过；仍未重跑浏览器、硬件、模型或 Desktop。浏览器驱动需可解析的 `playwright-core` 和 Chrome；只传隔离宿主日志，勿分享日志。旧右栏探针仅供历史参考。
