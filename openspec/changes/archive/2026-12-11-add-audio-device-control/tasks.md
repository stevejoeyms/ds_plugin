## 1. 原生录音器（native/）
- [x] 1.1 WindowsRecorder.cs：Track 增加 preferredId/followCommunications，ResolveEndpoint 解析顺序 pin > auto-comm > console，Open 失败一次性回退
- [x] 1.2 IDevice.OpenPropertyStore 强类型化 + DeviceName/DefaultEndpointId/ListDevices（devices JSON 行）
- [x] 1.3 Probe 模式：打开与录音相同的端点，300 ms 周期 telemetry，probe-done 结束；时长钳制 500–15000 ms
- [x] 1.4 系统轨 20 s 无包看门狗 → warn RECORDER_SYSTEM_SILENT（以包计数为准，静音包不算失联）
- [x] 1.5 MetadataExtra 增加 usedFallback；RunCore/Capture 重连路径同步新警告文案
- [x] 1.6 recorder.ps1：-ListDevices / -Probe / -ProbeMs 参数；设备经环境变量 MEETING_RECORDER_MIC_DEVICE / SYSTEM_DEVICE / SYSTEM_POLICY 传入
- [x] 1.7 CompileOnly + checkpoint/resampler/meter 三个 PS 测试通过

## 2. 宿主（recorder.js / service.js / index.js）
- [x] 2.1 deviceEnv()：设备选择走环境变量不走 argv；start(dir, devices) 透传
- [x] 2.2 listAudioDevices()：有界（15 s）只读枚举，解析 devices 行，结构化错误
- [x] 2.3 probeAudioDevices()：有界探测，聚合 telemetry/open/warnings，超时/中止安全杀进程
- [x] 2.4 settings 默认值 + 端点 ID 正则校验 + 策略枚举校验；record/start 读取设置传给录音器
- [x] 2.5 dispatch 新增 audio_devices / audio_test（activeId 存在时拒绝测试）；index.js methods 注册
- [x] 2.6 recorder-errors.js：ENDPOINT_MISMATCH 文案改为可操作指引；新增 DEVICE_FALLBACK / SYSTEM_SILENT 并入 USER_WARNING_CODES
- [x] 2.7 node --test 22/22 通过（recovery/health/protocol/teams-monitor，isolation:none 适配沙箱）

## 3. 客户端（client.js）
- [x] 3.1 设置页新增「录音设备」标签（AudioDeviceSettings）：设备清单、默认标注、策略选择、手动指定、失效设备提示
- [x] 3.2 4 秒电平测试：麦/扬双 VolMeter + dB 读数 + 回退/通信差异提示；录音中禁用
- [x] 3.3 saveSettings 携带三个新字段；shell 注入 listAudioDevices/testAudioDevices/recordingActive
- [x] 3.4 会中 Telemetry：sysRms 持续低于阈值且 >25 s → "系统无声"徽标（与原生看门狗互补）
- [x] 3.5 手记：editableStamp 时间戳输入（MM:SS 校验、Enter 保存、Esc 取消、焦点互认），saveNote 透传 ts
- [x] 3.6 CSS：mw-note-ts-input 样式

## 4. 闭环验证（真机）
- [x] 4.1 设备枚举实测：识别 Realtek / ToDesk 虚拟声卡 / Jabra 耳机 / AMD 显示器音频，默认通信≠控制台场景可见
- [x] 4.2 Probe 实测：播放 440 Hz 测试音时 sysRms=0.2589（≈-11.7 dB），micRms≈0（安静房间），状态 ok
- [x] 4.3 完整录音闭环：tone.wav 经默认播放设备播放 → system-playback.wav 中段 RMS=0.561、peak=1.0，capturedFrames=298213，CLOSURE_OK
- [x] 4.4 最终发布 dsh-meeting-workspace-0.2.11.tgz（含 native/README 新模态文档）；pnpm 进程两次崩溃（0xC0000409）后改用 tar 手工打包 + 直接同步 node_modules + 对齐 lockfile/.modules.yaml；经 pluginManager/setPluginEnabled 禁用→启用触发热重载生效
- [x] 4.5 GUI/宿主验证（运行中的 DSH 已热加载新插件）：
  - combo bundle 实测含 AudioDeviceSettings / 录音设备 / mw-note-ts-input（HTTP 200，2.27 MB）
  - audio_devices RPC 返回真实设备清单（Realtek/Jabra/AMD/ToDesk）
  - audio_test RPC 真机闭环：播放 440 Hz 测试音时 auto-comm 策略 sysRms=0.259（≈-11.7 dB），安静时 sysRms=0
  - settings 校验实测：非法设备 ID/非法策略被拒（用户可读错误），auto-comm 保存/回读一致
  - note RPC 实测：新增手记带 ts=02:15 → 编辑为 03:40 持久化成功 → 删除清理完成
  - 服务端 ts 格式校验已补（MM:SS / H:MM:SS，非法拒绝），随 0.2.11 安装并在热重载后实测：99:99/abc 被拒（用户可读错误），02:45 接受
  - 热重载后终验：auto-comm + 测试音 sysRms=0.2589，FINAL_CLOSURE_OK；combo bundle 含全部新 UI

## 5. 规格归档
- [x] 5.1 部署验证通过，deltas 已合入 openspec/specs/（本变更归档）
