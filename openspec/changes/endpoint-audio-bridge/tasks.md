# Tasks — endpoint-audio-bridge

## 阶段 1：核心通用能力与自动化验证（可本地完成）

- [x] 1.1 新增结构化错误码与用户文案：`package/recorder-errors.js` 新增 `RECORDER_VDI_HDX_BYPASS`、`RECORDER_BRIDGE_LOST`、`RECORDER_BRIDGE_SYNC_DEGRADED`、`RECORDER_BRIDGE_UNAVAILABLE`。
- [x] 1.2 实现只读环境与 HDX 旁路探测：`package/native/VdiEnvironment.cs`（并在 `package/vdi-environment.js` / `recorder.js` 透出 `environment` 元数据与零包旁路检测，缓存探测结果以免影响普通物理机启动延迟）。
- [x] 1.3 实现通用外部端点伴侣桥接模块：`package/endpoint-bridge.js`（目录协议 `availability.json` / `commands/` / `acknowledgments/` / `heartbeat.json` / `result.json`、幂等序列号、租约、有界超时隔离、断连/失联心跳检测）。
- [x] 1.4 实现时间轴校验与发布屏障：`package/recording-reconcile.js` 与 `package/recorder.js` 复合会话集成（严格 WAV 头与拷贝后 SHA-256 校验、发布为 `endpoint-system.wav` + `bridge-session.json` 保持 checkpoint v1 兼容）。
- [x] 1.5 实现 `settings` 可选 `endpointBridge` 校验与 `service.js` 发布屏障 + `attach_system_audio` 补录接口（含并发处理锁、WAV 头校验、清空旧转写与纪要重入队）。
- [x] 1.6 新增物理机零管理员权限便携伴侣脚本：`package/companion/dsh-companion.ps1` 与 `package/companion/dsh-companion.cmd`（`MEETING_RECORDER_DIRECTORY` 启动、异步队列不阻塞控制循环、`.wav.partial` 封装校验、租约失效自动停录）。
- [x] 1.7 编写单元测试与假伴侣集成测试（环境诊断、桥接协议幂等/断连/租约过期、截断 WAV 拒绝、`attachSystemAudio` 重入队），运行 `MEETING_TEST_HARDWARE=0 node run-tests.mjs` 全部通过（62 通过、1 跳过实机硬件、0 失败）。
- [x] 1.8 由 `gpt-6.3-astra (medium)` 执行只读独立审查，已修复审查发现的 11 项 P1 与 4 项 P2 缺陷并复测全绿，结论记入 `verification.md`。

## 阶段 2：Windows + Citrix VDI 实机验证门禁（需目标硬件环境）

- [ ] 2.1 在物理机运行 `dsh-companion`（或 Audacity 对照）实测捕获真实 HDX 优化 Teams 通话对端语音（非本地测试音）。
- [ ] 2.2 在目标 VDI 验证 `\\\\Client\\...`（Citrix CDM）从 DSH 宿主进程读写的权限、延迟与 WAV 回传吞吐。
- [ ] 2.3 实机端到端验证：VDI 点击开始录音 → 物理机伴侣采集对端声音 + 悬浮条实时电平 → 结束回传对齐 → SenseVoice 转写与纪要生成。
