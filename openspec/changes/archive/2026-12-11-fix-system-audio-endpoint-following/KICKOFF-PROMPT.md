# 交接：修复会议工作台「系统声音录不到」问题

## 你的任务
接手一个已完成初步排查、但**主方案已被实测证伪**的 Windows 音频采集问题。请先完整阅读交接文档，再决定怎么做。

## 必读文件（按顺序）
1. `meeting-assistant-dev/openspec/changes/fix-system-audio-endpoint-following/HANDOFF.md` ← **核心，先读这个**
2. 同目录 `proposal.md`（事故证据）、`design.md`（已废弃方案）
3. `meeting-assistant-dev/package/native/WindowsRecorder.cs`（原生采集层）

## 问题一句话
用户在**桌面版 Teams / Zoom / 腾讯会议**开会时，插件录制的**系统轨（对方声音）全程为空**，麦克风轨正常。设置页测试永远通过（因为它用同一台设备播放并采集自己的测试音），所以用户一直以为"设置没问题"。

## 已经排除的方向（**不要重做**，详见 HANDOFF.md 第二节）
1. ❌ **多端点并行采集 + 影子端点自动切换** —— 实测：录制有真实播放的端点得 958 个数据包，录制空闲端点得 **0** 个。没有活跃音频流的端点不产生任何数据包，"影子端点"根本无法听到别处的声音。此为物理限制，不是实现问题。
2. ❌ **枚举音频会话定位会议软件端点** —— 实测：所有端点 `GetService(IAudioSessionManager2)` 均返回 `0x80004002`。
3. ⚠️ **进程级回环**（`AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK`）—— **方向正确**，但卡在一个我拿不到的常量上。

## 你首先要做的事
向用户索要 **`IID_IActivateAudioInterfaceCompletionHandler` 的 GUID**（在 `mmdeviceapi.h` 里，形如 `{XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX}`）。我这边因公司代理拦截 `learn.microsoft.com` 和 `github.com`、且本机未安装 Windows SDK 而无法获取。

拿到后进程回环大概率一次通过。注意：
- 实现必须聚合 free-threaded marshaler（agile，微软文档明确要求）
- 必须用 `AUDIOCLIENT_PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_PROCESS_TREE`(=1)，否则 Electron 类客户端（新版 Teams 就是）录不到

## 当前代码状态
**工作树已完全回退到发布版 0.2.18 基线，native 文件与已安装插件逐字节一致，单测 26/26 通过。** 可以从干净状态开始。

## 工作方式要求（重要）
上一轮我把 `WindowsRecorder.cs` 反复改坏又修（重复方法、丢签名、错误 GUID、错误作用域），每次都要靠编译器报错才察觉，非常低效。请：
- **小步改、每步编译**：`recorder.ps1 -CompileOnly`，期望输出 `WindowsRecorder compiled (no capture)`
- 改动前先从已安装目录备份干净基线
- 文件是 **CRLF**；用 JS 做字符串替换时锚点若用 LF 会**静默不匹配**
- 跑测试：`cd <工作区根>; & '<node.exe 完整路径>' meeting-assistant-dev\run-tests.mjs` → `SUMMARY passed=26 failed=0`
- Node 不在 PATH，路径见 HANDOFF.md 第五节

## 环境
- 工作区：`C:\Users\UF208954\OneDrive - BBA\Documents\deepseek-harness\default-workspace`
- 插件开发副本：`meeting-assistant-dev/package/`
- 已安装插件：`…\DSH-Portable\home\profiles\desktop\node_modules\dsh-meeting-workspace`（当前 0.2.19）
- 沙箱 danger-full-access，审批已禁用，**不要传 `sandbox_permissions`**
- 用户使用中文

## 如果进程回环也走不通
退而求其次做**「录音前检测 + 明确提示」**：用已验证的方法（同时开多路回环、看哪路真的产出非静音包，实测 958 vs 0 可靠）检测当前哪台设备真有声音，在 UI 上直接告诉用户该选哪台。这不完美，但能把"不知道为什么没声音"变成"一眼知道选哪个"。

---
请先读 HANDOFF.md，然后告诉我你的判断和计划，不要立刻动手改代码。