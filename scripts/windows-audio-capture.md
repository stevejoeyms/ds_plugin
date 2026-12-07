# Windows 双轨录音探针

仅用于短时验证，不是生产录音器。PowerShell 默认不编译、不查询端点，也不开流。仅在显式指定 `-Start` 和有效输出目录时打开默认 `eConsole` 麦克风及默认播放端点的 WASAPI 共享模式 loopback。两路使用各自的设备混合格式，不重采样、不混为一轨。无需安装包或修改音频/生产配置。

## 无硬件验证（PowerShell 7）

```powershell
pwsh -NoProfile -File scripts/windows-audio-capture.ps1
pwsh -NoProfile -File scripts/windows-audio-capture.ps1 -CompileOnly
pwsh -NoProfile -File tests/windows-audio-capture.Tests.ps1
```

可单独生成文件：`./scripts/windows-audio-capture.ps1 -Synthetic -OutputDirectory <已有本地目录> -DurationSeconds 1`。合成路径不创建 COM 音频对象，不播放声音，只生成一个前半段 440 Hz 的麦克风轨（16 kHz 单声道 PCM）和一个后半段 880 Hz 的播放轨（48 kHz 双声道 extensible float）。测试逐字节检查各轨应静默的区间，并验证 RIFF/WAVE、数据长度、采样数和格式。合成结果不证明实机双轨可用。

## 授权后手工验收（未执行）

前置条件：操作者已获得同场人员明确同意，使用可控的本地测试内容，关闭会议、通知和其他可能发声的应用；使用耳机避免扬声器声音经空气进入麦克风，避免使用含个人资料的录音或播放内容。在已存在的、未同步的本地目录保存短时结果。Loopback 会录入默认播放端点上的其他应用声音，并不限定某个应用。

```powershell
# 仅在获得授权后执行。输出目录应事先存在。
pwsh -NoProfile -File scripts/windows-audio-capture.ps1 -Start -OutputDirectory 'C:/path/to/local-test-output' -DurationSeconds 10
```

| 场景 | 操作 | 预期 / 证据 |
|---|---|---|
| 实机双轨隔离 | 前几秒只向麦克风说测试词，随后不说话并通过默认耳机播放测试音。 | 保存两份可解析的 WAV；仅麦克风轨应显著出现测试词、仅播放轨应显著出现测试音。记录两轨帧数和各自采样率、时间戳错误计数及不连续计数，区分物理串音和软件混音。 |
| 播放静默 | 全程不播放，只说测试词。 | 麦克风轨有信号；loopback 可能收到静音包，也可能无帧。无帧不等于故障，也不算双轨实录通过；用上一场景复验。 |
| 端点错误及资源清理 | 在独立、授权的测试机上选用缺少默认端点或现有权限受限的场景，或中途拔掉测试用端点。恢复后再运行。 | 错误应含轨名、操作和 HRESULT（如果由 WASAPI 返回）；失败不返回成功报告。不应把残留文件当作完整结果；恢复后重复测试以验证从故障退出。 |

每次运行把 `microphone.wav`、`system-playback.wav` 保存到新建的随机子目录；输出目录必须在固定本地驱动器，拒绝 UNC 和重解析点路径，但操作者仍须确保未启用目录同步。时长默认 5 秒、范围 1–60 秒，自动停止。脚本输出 JSON，包含轨格式、总帧数、静音帧数、数据不连续/时间戳错误计数和首包有效 QPC（若有）。`bothTracksHaveFrames` 只表示两轨各自收到过帧，不代表有可听内容或完成隔离验收。异常或终止时可能留下 `.partial` 或其他不完整输出；仅将有成功 JSON 的运行视为已收尾。验证完毕后按授权范围处理录音文件。

两轨不会补齐无包间隔或强行对齐时钟，长度可不同，首包 QPC 仅供诊断；实时延迟、端点权限、长期时钟漂移、物理隔离、端点失效和清理均需要授权实机验证。暂停/继续、蓝牙热切换恢复、生产状态机和上传不在探针范围。
