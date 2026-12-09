# Spec Delta

## MODIFIED Requirements

### Requirement: 插件原生 Document Picture-in-Picture 桌面置顶小窗 (REQ-MS-11)
`RecordingOverlay` MUST 尝试 Document PiP；Windows Desktop 上不可用或被拦截时 MUST 降级为原生置顶胶囊，二者互斥。仅在小窗就绪后交接控制权；两种置顶均不可用、崩溃或收回时，恢复应用内悬浮控制，不改变录音状态。

#### Scenario: SC-MS-11 桌面置顶小窗生命周期、单实例与降级保护
- **WHEN** 用户点击桌面置顶，且 Document PiP 可用
- **THEN** AC-26：只打开一个可控录、显示双轨电平与 Teams 提醒并可速记的 PiP；主窗只显示收回入口；关闭或 `pagehide` 清理并恢复，无重复派发。
- **WHEN** PiP 缺失、受 Electron 拦截或无 React portal，或用户快速重复点击
- **THEN** AC-27：Windows Desktop 自动尝试单一原生小窗；若原生也不可用，给出可关闭提示并保留原控件，不改变录音或手记。

#### Scenario: SC-MS-11-B 三态、控录焦点与中文速记
- **WHEN** 用户切换微球、胶囊、速记卡，操作暂停/继续/结束确认，输入中文，或点击打开会议
- **THEN** AC-32：非输入控录不改变外部前台 HWND；结束经明确二次确认；三态符合上游视觉规范并同步双轨电平、警告及本场手记。仅主动进入输入框才临时激活，IME 选词不得提交，保存确认后清草稿；打开会议恢复 DSH 并定位当前会议。跨屏、拔屏与重开后控件可见；取消确认或保存失败时不得误停录或清草稿。

#### Scenario: SC-MS-11-C 有界协议、重复回执与异常回收
- **WHEN** 重放同一请求、投递过期会话/会议或非法/超限帧，或页面刷新、helper 崩溃、宿主退出
- **THEN** AC-33：同一请求不重复控录或写手记；无效命令无副作用；刷新不增开小窗，helper 退出不止录，宿主结束后无孤儿窗。

### Requirement: Windows 插件托管本机 ASR 下载、离线导入与推理 (REQ-MS-14)
Windows x64 且宿主未启用内置 `sensevoice-local` 时，插件 MUST 提供单实例、可取消、带进度的可信 `sherpa-onnx` 与 `SenseVoice-Small INT8` 下载和离线导入，支持 ModelScope、镜像、GitHub Release 与本地路径；就绪后直接本地转写 16 kHz WAV，断点恢复使用同一受校验版本，不自动外发。

#### Scenario: SC-MS-14-A 本机模型下载、进度取消与原子落盘
- **WHEN** 用户在无宿主 ASR 的 Windows 环境下载本机模型或导入可信模型与执行程序
- **THEN** AC-30：只存在一个发布者，并报告 `downloading` / `extracting`、百分比及字节数；通过固定可信 SHA-256 匹配才发布，导入或录音后离线转写且不外发。
- **WHEN** 用户取消后立即重试、遇到 HTTP 错误/坏包/缺失来源，或在不支持的平台请求下载
- **THEN** AC-31：中止、清理临时数据，重试不被旧任务吞掉；明确显示可读失败，即使旧版仍可用也不覆盖本次失败；无损保留旧版，不运行未验证执行程序。

#### Scenario: SC-MS-14-B 分片版本锁与 Windows 离线运行
- **WHEN** 正在转写时发布新版资产、转写进程被中断，再从检查点恢复，或源路径包含中文或合法配对引号
- **THEN** AC-34：整场用同一受校验版本、无漏片重片；找不到锁定资产时明确拒绝混版；静音 JSON 不被日志误识别为转写，执行受拦时诊断但不得向外部回退。
