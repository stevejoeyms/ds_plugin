# Change: 录音设备可选可测 + 系统静音主动告警 + 手记直接编辑

## Why
用户反馈会议助手"系统声音一直收听不到"。真机取证（2026-12-10 两场失败录音的 recorder-checkpoint.json）显示：system 轨 `capturedFrames=0`、`packetsObserved=0`、全程静音填充，且 `commEndpointDiffers=true`——旧版录音器固定采集 Windows **默认控制台播放设备**（eConsole），而 Teams/Zoom 等把通话声音路由到**默认通信设备**（蓝牙耳机/虚拟声卡），导致回环录不到对方声音。旧版仅给一条被动 warning，用户无法在插件内选择设备或验证电平。同时用户要求：会中手记可以直接修改；系统声音/麦克风可在会议助手设置里自行选择与测试。

## What Changes
- **audio-capture**（新增能力规格）
  - 录音器支持按端点 ID 指定麦克风/系统声音设备；系统声音新增 `auto-comm` 策略（跟随默认通信设备，失败回退控制台默认）
  - 解析顺序：显式指定 > auto-comm > 控制台默认；指定设备不可用时自动回退并发出 `RECORDER_DEVICE_FALLBACK` 警告（不中断会议）
  - 新增只读设备枚举（`-ListDevices` → `devices` JSON 行）与有界电平探测（`-Probe`，≤15 s，不写文件、不占 .recorder-lock）
  - 系统轨持续 20 s 无任何包 → `RECORDER_SYSTEM_SILENT` 用户级警告；UI 电平表旁显示"系统无声"徽标
  - 宿主 settings 新增 `micDeviceId` / `systemDeviceId` / `systemCapturePolicy`（严格端点 ID 校验）；新增 RPC `audio_devices`、`audio_test`（录音中拒绝测试）
  - 设置页新增「录音设备」标签：设备下拉（标注默认播放/默认通信）、策略选择、4 秒真实电平测试、通信≠控制台差异提示
- **meeting-notes**（增量）
  - 手记正文点击即改之外，时间戳可直接改写（MM:SS / H:MM:SS 校验），经既有 `note` RPC 的 `ts` 字段持久化；非法时间戳不落库
- 版本 0.2.8 → 0.2.11（0.2.9/0.2.10 为中间包；最终 0.2.11 含原生 README 文档，经热重载在运行中的 DSH 生效）

## Impact
- Affected specs: audio-capture（新建）、meeting-notes（增量）
- Affected code: `native/WindowsRecorder.cs`、`native/recorder.ps1`、`recorder.js`、`recorder-errors.js`、`service.js`、`index.js`、`client.js`
- 兼容性：settings 新字段全部有默认值（空串/default），旧 settings.json 无需迁移；checkpoint 新增 `usedFallback` 为附加字段，读取方不受影响；stdout 协议只增不改
- 风险：auto-comm 在"通信设备就是错误设备"的机器上仍可能录不到 → 由手动指定 + 电平测试兜底；探测与录音互斥由宿主保证
