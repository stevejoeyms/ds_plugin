// User-facing Chinese copy for the structured recorder error codes emitted by
// native/WindowsRecorder.cs. Shared by recorder.js (health) and service.js (safeError)
// so the same failure always reads the same way and never leaks a local path or stack.
export const RECORDER_MESSAGES = Object.freeze({
  RECORDER_PERMISSION_DENIED: '无法访问麦克风，请在 Windows 设置 → 隐私和安全性 → 麦克风中允许桌面应用访问。',
  RECORDER_NO_DEVICE: '未检测到可用的默认麦克风或播放设备，请检查音频设备连接。',
  RECORDER_DEVICE_INVALIDATED: '音频设备在录制中断开，已停止并保留截至断连前的已核实录音。',
  RECORDER_DEVICE_LOST: '音频设备持续不可用，已安全停止并保存当前已录制内容。',
  RECORDER_DEVICE_DEGRADED: '音频设备暂时不可用，正在用静音填充时间轴；其余音轨仍在正常录制。',
  RECORDER_DISK_LOW: '磁盘剩余空间偏低（不足 150 MiB 时将自动暂停录音以保护已录内容），请尽快释放空间。',
  RECORDER_ENDPOINT_MISMATCH: '当前录制的播放设备与系统默认通信设备不同；若另一台设备上有声音，录音会自动跟过去，无需手动修改设置。',
  RECORDER_DEVICE_FALLBACK: '设置中指定的录音设备当前不可用，已自动回退到 Windows 默认设备录制；请到「会议助手设置 → 录音设备」重新选择并测试。',
  RECORDER_SYSTEM_SILENT: '系统声音轨已连上设备，但约 20 秒内只收到静音数据：该设备可能被会议软件的独占/原始模式占用，请检查会议软件的扬声器设置。',
  RECORDER_SYSTEM_NO_PACKETS: '系统声音轨已持续约 20 秒收不到任何声音数据：所有被监听的播放设备都没有输出音频，请确认会议软件正在说话、系统未静音。',
  RECORDER_SYSTEM_ENDPOINT_UNUSED: '正在录制的系统声音设备上没有任何程序在播放，其他播放设备也没有声音：可能是会议软件尚未开始出声，或对方麦克风处于关闭状态。',
  RECORDER_SYSTEM_ENDPOINT_SWITCH: '检测到有声音从另一台播放设备输出，录音已自动切换过去，后续对话不会丢失。',
  RECORDER_TONE_ENDPOINT_MISMATCH: '内置测试音没有播放到本次采集的那台设备，这次测试不能作为通过依据；请改为「跟随通信设备」后重测。',
  RECORDER_NO_DEVICE_NOTIFICATIONS: '未能订阅音频设备变更通知，热插拔后可能需要手动重开录音。',
  RECORDER_TIMESTAMP_SKEW: '录音设备时钟与主机时钟偏差较大，音频已按本地时间轴对齐，请核对录音是否完整。',
  RECORDER_TIMESTAMP_DRIFT: '音频时间戳回退比例偏高，个别片段可能有轻微卡顿，录音已继续。',
  RECORDER_SERVICE_UNAVAILABLE: 'Windows 音频服务（Audiosrv）未运行，请重启音频服务后重试。',
  RECORDER_DISK_FULL: '本机磁盘空间不足，已安全停止并保存当前已录制内容。',
  RECORDER_RIFF_LIMIT: '单场录音接近 WAV 格式 4 GiB 上限，已自动封存当前录音。',
  RECORDER_CHECKPOINT_LOCKED: '录音检查点文件被其他程序（如同步盘或安全软件）持续锁定，请避开同步目录。',
  RECORDER_HEARTBEAT_STALE: '录音已失去健康确认，可能已中断。请结束并恢复已落盘片段；正式会议请立即使用备用录制。',
  RECORDER_NO_TRACKS: '未采集到有效音频帧，请检查设备权限与磁盘状态。',
  RECORDER_FINALIZE: '音频封装失败，已保留原始分片，请检查磁盘状态。',
  RECORDER_UNSUPPORTED_FORMAT: '当前音频设备格式不受支持，请在 Windows 声音设置中改用 16 位 / 48 kHz 后重试。',
  RECORDER_PLATFORM: '双轨录音需要 Windows 桌面端。',
  RECORDER_EXIT: '录音进程已退出，已保留可恢复的录音分片。',
  RECORDER_TIMEOUT: '录音进程未在预期时间内响应，已尝试安全停止。',
  RECORDER_ABORTED: '录音宿主已关闭。',
  RECORDER_DIRECTORY_USED: '录音输出目录已被占用，请更换会议目录后重试。',
  RECORDER_INTERNAL: '录音器遇到内部错误，已保留可恢复的录音分片。',
  RECORDER_TONE_FAILED: '内置测试音未能播放到所选播放设备：请检查系统音量与静音状态，或改用「跟随通信设备」后重测。',
});

const CODE = /^RECORDER_[A-Z_]+$/;

// Warnings a user can act on. Everything else stays internal diagnostics: showing
// "device notifications unavailable" in the meeting banner would only add noise.
export const USER_WARNING_CODES = Object.freeze([
  'RECORDER_DEVICE_DEGRADED',
  'RECORDER_DISK_LOW',
  'RECORDER_ENDPOINT_MISMATCH',
  'RECORDER_DEVICE_FALLBACK',
  'RECORDER_SYSTEM_SILENT',
  'RECORDER_SYSTEM_NO_PACKETS',
  'RECORDER_SYSTEM_ENDPOINT_UNUSED',
  'RECORDER_SYSTEM_ENDPOINT_SWITCH',
  'RECORDER_TONE_ENDPOINT_MISMATCH',
  'RECORDER_RIFF_LIMIT',
  'RECORDER_TIMESTAMP_SKEW',
  'RECORDER_TIMESTAMP_DRIFT',
]);

export function isRecorderCode(code) {
  return typeof code === 'string' && CODE.test(code);
}

export function recorderMessage(code, fallback) {
  if (isRecorderCode(code) && RECORDER_MESSAGES[code]) return RECORDER_MESSAGES[code];
  return typeof fallback === 'string' && fallback.trim() ? fallback : RECORDER_MESSAGES.RECORDER_INTERNAL;
}
