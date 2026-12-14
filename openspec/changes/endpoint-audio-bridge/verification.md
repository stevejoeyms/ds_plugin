# Verification — endpoint-audio-bridge

## 1. 独立只读审查（`gpt-6.3-astra`, `model_reasoning_effort="medium"`）

- 审查范围：OpenSpec 提案/设计/规格增量与全部代码变更（`vdi-environment.js`、`VdiEnvironment.cs`、`endpoint-bridge.js`、`recording-reconcile.js`、`recorder.js`、`service.js`、`index.js`、`recorder-errors.js`、`dsh-companion.ps1`、`endpoint-bridge.test.js`）。
- 初审发现 11 项 P1 与 4 项 P2 阻塞项（涵盖：`dsh-companion.ps1` 错误使用 `-OutDir`、未封装 `.wav.partial`、同步读取阻塞、未校验 `version`/`sequence`/租约；`endpoint-bridge.js` 失联返回 `null` 未触发 `RECORDER_BRIDGE_LOST`；`recorder.js` 失败未清理轮询、未保持 checkpoint v1 隔离、required 模式先建目录；`recording-reconcile.js` 截断 WAV 校验与拷贝后校验；`service.js` `attachSystemAudio` 未清空旧 `transcript`/产物与并发状态锁；`vdi-environment.js` 缓存避免普通物理机额外开销）。
- 处置：全部 15 项问题均已在阶段 1 修复并补充对应单测/集成测覆盖。

## 2. 自动化测试验证（复测全绿）

- 命令：`MEETING_TEST_HARDWARE=0 node run-tests.mjs`
- 结果：`SUMMARY passed=63 failed=0`（62 个测试通过，1 个标注 `# SKIP needs Windows audio endpoints` 的实机硬件测试跳过，0 失败）。
- 覆盖新增断言：
  - 普通物理机与 Citrix HDX 旁路判定区分，且伴侣健康时不误报 `RECORDER_VDI_HDX_BYPASS`；
  - `endpoint-bridge` 可用性探测、顺序命令确认、失联/过期心跳判定；
  - `recording-reconcile` 校验 RIFF/data 对齐、拒绝截断 WAV、拷贝后 SHA-256 校验、发布 `endpoint-system.wav` + `bridge-session.json`；
  - `recorder.js` 复合会话在 `required` 伴侣缺失时拒绝启动（不留目录）、VDI 未桥接时触发 `RECORDER_VDI_HDX_BYPASS`、伴侣在线时完整闭环；
  - `service.js` `attachSystemAudio` 合入外部 WAV、清空旧转写与纪要产物并重新触发 ASR。

## 3. 遗留实机门禁（阶段 2，需目标 Windows + Citrix VDI 环境）

- 物理机实测 `dsh-companion.cmd` 捕获 HDX 优化 Teams 对端真实语音；
- VDI 宿主进程读写 `\\\\Client\\...`（Citrix CDM）权限与传输吞吐实测；
- VDI 端到端闭环：开始录音 → 物理机伴侣实时电平 → 结束回传对齐 → SenseVoice 转写与纪要生成。
