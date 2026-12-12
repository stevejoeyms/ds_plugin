# Design — add-builtin-test-tone

## 决策 1：本地合成而不是打包音频资源

插件以 tgz 便携安装，包体积与资源校验都敏感。提示音用 `testToneWave()` 纯 JS 合成：
48 kHz / 16-bit / 立体声，12 音的上行动机（C5–F5–G5–…–C6）叠 98 Hz 低音脉冲，
每音带 8 ms 起音、20 ms 释音包络，避免爆音。好处是离线可复现、无二进制依赖、时长可调。

## 决策 2：边播放边探测，探测结束即删临时文件

WASAPI loopback 只能采到「真正播放到该端点」的声音。因此 `probeWithTestTone` 先在系统临时目录
写一个 WAV，等 600 ms（让探测进程打开端点）后用 `System.Media.SoundPlayer.PlaySync()` 播放，
播放与探测并行；结束后 `fs.rm` 清理 WAV 与临时脚本。不写进会议目录，不新增常驻进程。

## 决策 3：播放失败不阻塞判定

提示音播放失败（静音、设备占用）不应当让测试变成错误：降级为 `RECORDER_TONE_FAILED`
可操作警告（提醒检查音量/静音或改「跟随通信设备」），探测结果照常返回，UI 仍给出电平判定。

## 已知边界

- News / 提示音的默认设备是 Windows 默认渲染设备，与「跟随通信设备」策略一致；若用户手动指定了
  另一台播放设备且提示音走默认设备，系统轨可能仍报静音 —— 结果条会明确提示切换策略。
- `SoundPlayer` 走 MCI/WinMM，不做独占模式；对 WASAPI loopback 采集友好，但无法采到 DRM 保护音频（与 Teams 一致）。
