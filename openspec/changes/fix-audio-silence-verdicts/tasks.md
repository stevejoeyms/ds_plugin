# 任务清单：fix-audio-silence-verdicts

## 实现
- [x] `probeAudioDevices` 改为累加各窗口峰值，遥测返回整段最大值
- [x] 录音遥测新增 `sysSilentMs`（距最后一次非静音音频），暂停继续时重置
- [x] `client.js` chip 改为持续静音判定，兼容缺字段的旧遥测
- [x] 复核录音侧 20 s 告警与收尾告警：均为持续时长/累计计数，不改
- [x] 复核悬浮窗：纯电平表，无判定，不改

## 验证
- [x] `node run-tests.mjs` → 49/49 通过
- [x] 真机探针复测：整段峰值 0.1326–0.1446 → 「系统声音正常」，用户在设置页复测为绿
- [x] 真录音 8 s（无播放）：确认零包场景下 `sysSilentMs` 能累加（第一版判据失效在此暴露并修正）
- [x] 真录音 8 s（中途放提示音）：2031 → 4050 → 1020（重置）→ 3044 ms，录音正常收尾、无告警
- [x] 原生 C# 编译验证：每次改完跑一次探针（`Add-Type` 全量编译），无编译错误
- [x] 装车副本与仓库逐字节一致（recorder.js / client.js / WindowsRecorder.cs 的 sha256 前缀 e1f4a2b2d7f8 / 052259300300 / 5eb7e4d3d2f4）

## 待办
- [x] 评审合并 `review/audio-verdicts` → `main`（含 `f279195`、`5a4f794`）
- [ ] 合并后删除被包含的旧分支 `fix/recorder-peak-level-verdict`
- [x] 构建 dsh-meeting-workspace-0.3.2.tgz 并在 Mac 隔离目录解包测试
- [ ] 在 Windows 使用新包替换原来的 0.3.1 手工补丁
- [ ] 装车后按 `verification.md` 复跑一次（设置页测试 + 钉错设备场景）
- [ ] 部署验证通过后归档本变更，把新增需求合入 `openspec/specs/audio-capture/spec.md`
- [x] 复核同一帧恢复与告警解除，回放探针和界面阈值，编译原生代码
