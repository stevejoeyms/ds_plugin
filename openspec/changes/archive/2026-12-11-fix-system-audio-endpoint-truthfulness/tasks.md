# Tasks — fix-system-audio-endpoint-truthfulness

## 1. 宿主：测试音按端点播放

- [x] 1.1 `WindowsRecorder.PlayTone(endpointId, wavPath)`：eRender + IAudioRenderClient；失败不回落默认设备
- [x] 1.2 `recorder.ps1` 新增 `-PlayTone` 模式
- [x] 1.3 `recorder.js`：`playToneFile` 改为调 `-PlayTone <endpointId>`，返回实际播放端点

## 2. 宿主：探测自检信息

- [x] 2.1 `probe-open` 增加 sysEndpointId / sysEndpointName / sysIsComm / sysSameAsConsole / sysSessionCount
- [x] 2.2 `recorder.js` 透传 `open` 全部字段；`probeWithTestTone` 改为握手后播放（上限 3 s）
- [x] 2.3 结果增 `testTone.endpointId` 与 `verdict`（pass / tone-mismatch / silent / no-endpoint）

## 3. 宿主：系统轨静音四态

- [x] 3.1 `Track` 记录 `nonSilentFrames`/`silentFrames` 与 `sessionCount`
- [x] 3.2 看门狗改为四态互斥告警；新增码 `RECORDER_SYSTEM_NO_PACKETS`、`RECORDER_SYSTEM_ENDPOINT_UNUSED`
- [x] 3.3 `recorder-errors.js` 文案 + `USER_WARNING_CODES` 登记
- [x] 3.4 停止后持久化 `audioDiagnostics`

## 4. 客户端

- [x] 4.1 `runTrack('sys')`：显示"本次探到的是「XXX」端点"；`toneMatchesCapture=false` 时**禁止绿灯**
- [x] 4.2 系统声音卡片 hint 说明"提示音将播放到当前选择的端点"
- [x] 4.3 四态文案映射，端点无会话时给出"切换为跟随通信设备"的一键建议

## 5. 验证

- [x] 5.1 单测全绿（新增端点自检与四态用例）
- [x] 5.2 真机：提示音按指定端点播放（Jabra 有声音、Realtek 无声音）
- [x] 5.3 真机：端点选成"没有会议声音的那条"时测试**必须不通过**
- [x] 5.4 `recorder.ps1 -CompileOnly` 通过

## 6. 归档

- [x] 6.1 规格增量合入 `specs/audio-capture/spec.md`
- [x] 6.2 变更目录移入 `changes/archive/`
