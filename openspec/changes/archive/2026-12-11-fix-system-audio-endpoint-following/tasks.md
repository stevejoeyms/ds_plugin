# Tasks — fix-system-audio-endpoint-following

## 1. 立项
- [x] proposal / design / spec delta

> **⚠️ 原第 2–5 节的多端点方案已证伪。实际采用进程级回环方案，见 [HANDOFF.md](./HANDOFF.md) §2 方案三。**

## 2. 原生层（进程级回环）
- [x] 验证 IID：CompletionHandler=41D949AB…、AsyncOperation=72A22D78…
- [x] 修正 INCLUDE_TREE=0（原文误为 1）
- [x] 定位 0x8000000E 真因：.NET FW CCW 缺少 IAgileObject 标记接口
- [x] 实现 IAgileObject + ActivationHandler，激活 S_OK
- [x] Track.OpenProcess()：MFStartup + LOOPBACK|AUTOCONVERTPCM|EVENTCALLBACK + duration 0
- [x] RunCore systemPolicy="process" 分支 + FindMeetingProcess / MEETING_RECORDER_PROCESS_PID
- [x] 发现并记录：只捕获激活后新建的流（pre-existing = dither silence）
- [x] 清理全部 Diag* 方法与调试输出

## 3. 可观测
- [x] process-target event（pid + name）
- [x] telemetry sysRms 持续非零验证
- [x] sysSessionCount 字段处理（进程模式下恒 0，需标注或移除误导）

## 4. UI / 宿主集成
- [x] recorder.js deviceEnv() 支持 policy="process"
- [x] 设置页新增「进程级采集」选项或自动启用逻辑
- [x] 测试结果区分进程模式与端点模式
- [x] 提示用户：需在通话开始前启动录音，或重新加入会议

## 5. 验证
- [x] 单测 26/26 通过
- [x] 真机 E2E：Edge audio PID 3344，sysRms=0.2121 持续 9s，WAV rms=0.2096 peak=0.3006
- [x] -ProcessProbe 诊断工具保留可用
- [x] 真机：Teams/Zoom 真实通话验证（需用户配合）

## 6. 收尾
- [x] 版本 → 0.2.20，部署同步
- [x] 归档 changes/archive/，规格合入 specs/
- [x] KICKOFF-PROMPT.md 更新为已完成状态
