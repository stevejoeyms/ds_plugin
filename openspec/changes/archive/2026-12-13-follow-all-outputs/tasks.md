# Tasks — follow-all-outputs

## 1. 原生层（WindowsRecorder.cs）
- [x] `IStream` 抽象 + `TrackStream` 适配（internal 成员不能实现私有接口，改用适配器）
- [x] `OutputFollow`：多端点 loopback、QPC 对齐求和、120 ms 拖尾、`Stop()` 冲刷
- [x] 修复实现期两个真实缺陷：块长被"头在 mixed 之后的输出"截成 0 导致死循环；残留块缓冲被重复累加（峰值 4.9）
- [x] `DeviceWatcher` 上报渲染拓扑变化 → `Rescan()`；单路丢失退避重开
- [x] `Track(strict)`：指定设备失效不再静默回退到控制台默认设备
- [x] `RunCore`：无 pin → `OutputFollow`；失效 pin → follow + `RECORDER_DEVICE_FALLBACK`；process 激活失败 → follow + `RECORDER_PROCESS_UNSUPPORTED`
- [x] follow 模式抑制 `RECORDER_SYSTEM_ENDPOINT_UNUSED`；`capture-mode` 事件与 `captureMode:"all-outputs"` 元数据
- [x] `Probe` 走 follow，`probe-open` 输出 `sysFollow` / `sysFollowedNames`
- [x] `recorder.ps1 -CompileOnly` 通过（PowerShell 5.1 `Add-Type`，C# 5，warnings-as-errors）

## 2. 宿主与文案
- [x] `recorder-errors.js`：follow-all 文案；新增 `RECORDER_PROCESS_UNSUPPORTED`；移除 `RECORDER_SYSTEM_ENDPOINT_SWITCH`

## 3. 真机验证（`_tools/audio-e2e2.mjs`，9 个场景，真实声卡）
- [x] follow-default 与单 `Track` 参考采集一致（RMS 0.125 / 峰值 0.177）
- [x] 非默认端点（ToDesk Virtual Audio）出声 → 录到，RMS 0.176
- [x] 两端点同时出声 → 求和，RMS 0.216 / 峰值 0.42，不削波
- [x] 停止 / 暂停保留拖尾音频
- [x] pin 语义不变（pin-todesk）
- [x] 失效 pin → 回退 follow 并告警（pin-stale）
- [x] 进程模式 → 激活失败回退 follow，仍有声（process-pid）
- [x] 录音中停止 / 暂停（stop-during-tone、pause-during-tone）
- [x] 否定"镜像端点"假设：各渲染端点相互隔离，不会重复播放

## 4. 测试
- [x] `node run-tests.mjs` → passed=37 failed=0
- [x] 新增 `native/recorder-roundtrip.test.js`：Windows 上跑**真实 sidecar**（start → stop → 封装），
      断言 checkpoint 可解析、系统轨 `captureMode:"all-outputs"` 且列出被监听端点（把老 bug 放回去验证过会失败）

## 4b. 闭环验证中发现并修复的缺陷
- [x] **停止录音后封装失败**：`OutputFollow.Metadata()` 多包了一层 `{…}`，而 `Wave.Metadata` 期望不带花括号的字段列表，
      导致走监听全部输出时 checkpoint 必为非法 JSON → `RECORDER_FINALIZE`。此前的真机音频测试只读 `.partial`、
      单测用假 sidecar，都没经过封装。修复后用真实 sidecar 回归测试兜底
- [x] **提示音渲染假定"输入帧数 = 输出帧数"**：端点混音格式与提示音采样率不同且为上采样时越写渲染缓冲并截断播放
      （12.5 s 语音只播出 5643 帧）。改为按输入块转换并暂存余量；修复后 16 kHz 单声道 → 44.1 kHz 端点完整渲染 552,130 帧
- [x] **用户反馈澄清（0.3.0 部署当天）**：按用户最终意思保留无声短句提示，声音恢复后自动清除并复位看门狗，可再次触发。已发 `system-sound-resumed` 事件，`recorder.js` 清理实时告警与事件，`service.js` 不再粘留旧 warning；电平表徽标仍仅指定设备模式显示。复验 `run-tests.mjs` 37/37、`recorder.ps1 -CompileOnly` 通过。

## 4c. 真机闭环（`_tools/e2e-service.mjs`，经插件服务，11/11）
- [x] 真实模型下载（27.6 s，255,748,391 字节）→ 录音（真实 WASAPI）→ 会中手记 → 停止 → 封装
- [x] 语音播到**非默认虚拟端点**（ToDesk Virtual Audio）仍被系统轨录到并转写出来
- [x] 真实 SenseVoice 转写 → 纪要流程 → `status: ready`，两轨 WAV 落盘，无录音告警
- [x] 测试录音与模型临时目录在运行结束后删除

## 5. 收尾
- [x] 规格增量 `specs/audio-capture/spec.md`
- [x] 部署到本机 DSH 并在宿主内确认（见 AGENTS.md 当前状态）
