# 交接文档 — 系统声音采集（fix-system-audio-endpoint-following）

> 写于 2026-12-11 17:xx（Asia/Shanghai）。接手者请先读本文，再读同目录 proposal.md / design.md。
> **本文最重要的作用：避免接手者重复已经证伪的方案。**

---

## 一、用户要解决的真实问题

用户在**桌面版 Teams / Zoom / 腾讯会议**里开会，插件录制的**系统轨（对方声音）全程是空的**，
只有麦克风轨正常。

事故录音 `43ec2ca8`（348 秒，Chrome 对话）的硬证据：

| 项 | 数值 |
|---|---|
| 麦克风轨 | 347.3 s 真实数据，电平 ~0.0002（持续有信号） |
| 系统轨 | 仅 192.5–196.5 s 有声音，峰值 0.85 |
| 那 4 秒是什么 | **插件自己的内置测试音**（`recorder.js` `TONE_SCORE`, `TONE_TEMPO_MS=260`，17 次均匀起音） |
| 其余时间 | `paddingFrames=16523767`（344 s 全是补的静音） |

用户当时的原话：「实际录音中就是没有显示系统声音有声音，只有麦克风有」
「好像是自己放的测试音，测试音才有」。

**关键认知**：设置页测试**永远会通过**，因为它用同一台设备播放并采集测试音。
它只证明"我放的声音我能录到"，**不证明"对方的声音我能录到"**。

---

## 二、已经证伪的方案（不要重做）

### ❌ 方案一：多端点并行采集 + 影子端点自动切换（已完整实现过，已废弃）

**思路**：主端点照录，同时对其余播放端点开"影子"采集，主端点静音 3 秒而影子有声音时自动切换。

**为什么不行 —— 实测数据**：

| 场景 | 数据包数 | 捕获帧 |
|---|---|---|
| 录制 Q2790（AMD 显示器音频）+ **真实音频播放中** | **958** | **454763** |
| 只录 Realtek（空闲，无人播放） | **0** | 0 |
| 只录 Jabra（空闲，无人播放） | **0** | 0 |

**结论**：WASAPI 中**没有任何活跃音频流的端点，一个数据包都不产生**。
"影子端点"和主端点一样是空的 —— 它**根本不具备"听到别处声音"的物理能力**。
这个方案的前提是错的，不是实现不够好。

（曾为此写了约 320 行 C# 代码：`ShadowEndpoint` / `ShadowSet` / `Pick()` / `NoteSwitched()` /
`ReopenOn()` / QPC 对齐等。全部已回退删除，无需找回。）

**顺带查清的两个真实缺陷**（如果将来重做类似逻辑会用到）：
1. 切换后必须同时排除 `current` 和 `recordingId`，否则会每秒自切换一次死循环。
2. 判断"哪台有声音"必须比**电平（loudness）**，不能比**时间戳（freshness）**。
   持续输出静音包的设备时间戳一样很新，用时间戳会把真正有声的设备永久压制。

### ❌ 方案二：枚举音频会话，找出会议软件正占用的端点（已验证，本机不可用）

**思路**：枚举每台渲染端点上的音频会话（`IAudioSessionManager2`），
用 `ISessionControl.GetProcessId` 找出 Teams/Zoom/腾讯会议占的是哪台设备，就录哪台。
逻辑上最干净，而且不需要猜设备。

**为什么不行 —— 实测**：

对全部 3 台渲染端点调用 `GetService(IID_IAudioSessionManager2)`，
**全部返回 `0x80004002` (E_NOINTERFACE)**，即使真实音频正在播放、客户端已 Initialize 也照样失败。

诊断输出：
```
sessions {"Speakers (Realtek(R)":["ERR:GetService=80004002"],
          "Headset Earphone (Jabra EVOLVE 20 MS)":["ERR:GetService=80004002"],
          "1 - Q2790 (AMD High Definition Audio Device)":["ERR:GetService=80004002"]}
```

**重要补充**：这解释了代码库里一个长期存在的怪异现象 ——
`Track.RefreshSessions()` 里的 `sysSessionCount` **一直是 0**，即使真实播放中也是 0。
之前以为"session accounting is unreliable"，**真实原因是这段代码从来没有成功执行过**，
一直是走进 `return` 的空分支。**建议后续把这个字段删掉或修正，它现在是纯误导。**

### ✅ 方案三：进程级回环（`AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK`）— 已实现并真机验证通过

**思路**：不管会议软件往哪台设备送声音，直接锁定"这个进程"来录。
Windows 10 2004+ 支持。**已完整实现并端到端验证成功。**

#### 原 HANDOFF 诊断纠正（重要！）

原文说"根因是 IID 拿不到"——**这是错的**。真实根因和修复如下：

| 项目 | 原文错误 | 实际正确值 |
|---|---|---|
| CompletionHandler IID | 未知/自编 | `41D949AB-9862-444A-80F6-C261334DA5EB` |
| AsyncOperation IID | 误标为上面那个 | `72A22D78-CDE4-431D-B8CC-843A71199B6D` |
| INCLUDE_TREE 模式值 | =1 | **=0**（EXCLUDE=1） |
| 0x8000000E 根因 | 缺少 IID | **.NET Framework CCW 未暴露 `IAgileObject`** |

#### 真正的修复：IAgileObject 标记接口

`ActivateAudioInterfaceAsync` 内部 QI 检查 handler 是否支持 `IAgileObject`
（IID `94EA2B94-E9CC-49E0-C0FF-EE64CA8F5B90`）。.NET Core/5+ 的 CCW 默认暴露它；
.NET Framework 4.x（PowerShell 5.1 Add-Type）**不暴露** → 即使 IID 完全正确、
即使 IMarshal/FTM 聚合显示 agile，仍返回 `E_ILLEGAL_METHOD_CALL`。

**修复**：在 handler 类上声明实现 `IAgileObject`（空标记接口），激活立即 S_OK。
不需要 FTM 聚合、不需要 IMarshal 转发、不需要 RoInitialize。

#### 关键行为发现：只捕获激活后新建的流

进程回环**只 tap 激活之后新创建的音频流**。已存在的流只会收到 dither 静音
（hex `00-00`/`FF-FF`/`01-00`，RMS≈0）。这意味着：
- 必须在会议发声**之前**激活，或在新通话开始时重新激活
- 对 Teams/Zoom：启动录音时若通话已在进行，需提示用户重新加入或等待下次发言
- 实测验证：先启动 probe → 再播放 WebAudio 440Hz tone → rms=0.1962 peak=0.3004 ✓
  反之（先播后 probe）→ rms=0.0000 ✗

#### 正确的初始化参数（本机验证通过）

```
MFStartup(MF_VERSION=0x00020070, MFSTARTUP_LITE=1)  // 必须先调
Initialize(SHARED, LOOPBACK|AUTOCONVERTPCM(0x80000000),
           hnsBufferDuration=2000000 /* 200ms */, hnsPeriodicity=0,
           fmt=44100/2ch/16bit PCM, null)
// 不要用 EVENTCALLBACK + duration=0：本机构建下会导致全静音
// 用 polling (Thread.Sleep(5)) 代替事件等待
```

#### 关键顺序要求

**进程回环 Track 必须在麦克风 Track 之前创建。** 若先打开麦克风 WASAPI 采集客户端，
同一线程上的后续进程回环激活虽返回 S_OK，但捕获的数据全为 dither 静音。
交换创建顺序后 sysRms 立即恢复正常（0.212）。

#### 已验证的结构体布局（逐字节确认）

`ActivationParams` = 12 字节顺序布局：`[type=1][pid][mode=0]`
`PropVariantBlob` = 24 字节（x64）：vt=65 at 0, cbSize at 8, pBlobData at 16

#### 集成状态

- `Track` 类新增 `processPid` 字段 + `OpenProcess()` 路径
- `RunCore` 支持 `systemPolicy="process"`，自动查找会议进程或用 `MEETING_RECORDER_PROCESS_PID` 指定
- E2E 验证：Edge audio service PID 3344，sysRms=0.2121 持续 9s，WAV 数据 rms=0.2096 peak=0.3006
- 单测 26/26 通过
- `-ProcessProbe` 诊断开关保留用于真机排查

---

## 三、代码现状（务必先确认）

**工作树已包含进程级回环完整实现，不再与 0.2.18 基线一致。**

| 文件 | 状态 |
|---|---|
| `meeting-assistant-dev/package/native/WindowsRecorder.cs` | 新增 IAgileObject / OpenProcess / process policy（~1970 行） |
| `meeting-assistant-dev/package/native/recorder.ps1` | 新增 -ProcessProbe 开关、pipe guard 后移 |
| `meeting-assistant-dev/package/recorder-errors.js` | **有未提交改动**（见下，这部分是好的，应保留） |
| 测试 | `SUMMARY passed=26 failed=0` |

已安装插件位置：
`C:\Users\UF208954\OneDrive - BBA\Desktop\DSH-Portable-1.0.2-win-x64 (1)\DSH-Portable\home\profiles\desktop\node_modules\dsh-meeting-workspace`
当前版本 **0.2.19**。

**回退方法**：直接从上面安装目录把 `native/*.cs`、`native/recorder.ps1` 复制回 dev 目录即可获得干净基线。

---

## 四、已验证可用的东西（有价值的成果，别丢）

### 1. `recorder-errors.js` 的文案重写（**已改，建议保留**）

原先 4 条告警文案会明示或暗示"你去改设置"，但用户**已经按提示设了指定设备，问题依旧**，
文案等于在骗人。已改为陈述证据而非给出指令：

| 常量 | 原问题 | 现在 |
|---|---|---|
| `RECORDER_ENDPOINT_MISMATCH` | 暗示用户改设置 | 陈述"实际录的端点与设置不同" |
| `RECORDER_SYSTEM_ENDPOINT_UNUSED` | 同上 | 陈述"该端点未产出数据" |
| `RECORDER_SYSTEM_NO_PACKETS` | 同上 | 陈述"没有收到任何数据包" |
| `RECORDER_SYSTEM_SILENT` | 同上 | 陈述"只收到静音包" |

并新增 `RECORDER_SYSTEM_ENDPOINT_SWITCH`（'检测到有声音从另一台播放设备输出…'），
已注册进 `USER_WARNING_CODES`。**若最终不做自动切换，这条要么删掉要么改用途。**

### 2. 本机设备实测基线（重新枚举后 ID 会变，仅供理解）

| 类型 | 设备 | 说明 |
|---|---|---|
| 渲染 | `Speakers (Realtek(R)` | **死的**，0 包 0 会话，可当"错误 pin"测试夹具 |
| 渲染 | `Headset Earphone (Jabra EVOLVE 20 MS)` | 耳麦 |
| 渲染 | `1 - Q2790 (AMD High Definition Audio Device)` | 显示器音频，**控制台默认 = 通信默认** |
| 采集 | `Microphone Array (AMD Audio Device)` | |
| 采集 | `Headset Microphone (Jabra)` | 两者默认都是 Jabra |

**实测电平**：空闲端点 **0.000**（精确 0）；真实播放约 **0.02**；插件测试音约 **0.40**。
> 坑：一开始把信号门槛设成 0.02，正好等于真实播放电平，把真信号切掉了。
> 若要检测"哪个端点有声音"，门槛应取 **0.005 左右**。

### 3. "哪台设备此刻真有声音"的检测方法（可靠，已验证）

上面的 958 vs 0 vs 0 实验证明：**同时开多个回环录音，看哪个真的产出非静音包**，
就能可靠判断声音走的是哪台。这可以支撑"录音前提示该选哪台设备"的功能。

### 4. 测试 harness 的坑

- `[console]::beep` **不走音频管线**（走系统蜂鸣器），音量为 0，必须用 `SoundPlayer` + 真实 WAV
  （`C:\Windows\Media\Alarm01.wav`）。
- 拉起副作用进程时必须传 `env MEETING_RECORDER_DIRECTORY`，且用 `-MTA`。
- `recorder.ps1` **没有 `-Directory` 参数**，目录只走环境变量。
- WAV 解析：`data` chunk 头写的 size 是 0，且有 `fact` chunk，
  **实际音频从 offset 80 开始**（fmt=40）。
- 设备选择只通过环境变量传递：`MEETING_RECORDER_MIC_DEVICE`、
  `MEETING_RECORDER_SYSTEM_DEVICE`、`MEETING_RECORDER_SYSTEM_POLICY`（`default`|`auto-comm`|`process`）、`MEETING_RECORDER_PROCESS_PID`（可选，显式指定目标进程），
  由 `recorder.js` 的 `deviceEnv()` 构造。

---

## 五、环境信息

- 工作区：`C:\Users\UF208954\OneDrive - BBA\Documents\deepseek-harness\default-workspace`
- 插件开发副本：`meeting-assistant-dev/package/`
- Node 不在 PATH，需用：
  `…\DSH-Portable\home\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe`
- 跑测试：
  `cd 工作区根; & '<上面那个 node>' meeting-assistant-dev\run-tests.mjs` → 期望 `SUMMARY passed=26 failed=0`
- 编译原生层：
  `powershell -ExecutionPolicy Bypass -File …\package\native\recorder.ps1 -CompileOnly` → 期望 `WindowsRecorder compiled (no capture)`
- 文件是 **CRLF** 换行。用 JS 的 `string.replace` 拼接时若锚点用了 LF 会**静默不匹配**（我踩过）。
- 沙箱：danger-full-access，审批已禁用，**不要传 `sandbox_permissions`**。
- 用户语言：中文。用户对反复改坏文件非常敏感 —— **请小步改、每步编译验证**。

---

## 六、给接手模型的建议

1. **先向用户要 `IID_IActivateAudioInterfaceCompletionHandler`**。拿到了，进程回环大概率一次通过，
   这是最优解。拿不到，别在它上面耗时间。
2. **不要重做本文第二节的两个已证伪方案**，只做进程回环。
3. 如果进程回环也走不通，退而求其次做**"录音前检测 + 明确提示"**：
   用已验证的 958-vs-0 方法检测哪台设备真有声音，在 UI 上直接告诉用户选哪台。
   这不完美，但能把"不知道为什么没声音"变成"一眼知道该选哪个"。
4. **每一步都要编译 + 跑测试**，不要像上一轮那样堆积改动后才发现结构损坏。
5. 修改 `WindowsRecorder.cs` 前，先备份干净基线（直接从已安装目录复制一份）。

---

## 七、用户视角的期望（原话摘录）

- 「这个实际录音是跟设置里面 keep 一致的么？」—— 用户期望**设置里选什么，实际就录什么**
- 「但我刚刚就是这么做的，指定特定的，现在就提示这样的」—— 用户已按提示操作，仍失败
- 「这个对话录音中就是没有显示系统声音有声音，只有麦克风有，可能还不是你说的别人没说话的问题」
- 主要使用场景：**桌面版 Teams、Zoom、腾讯会议**
