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
  RECORDER_DISK_AUTO_PAUSED: '磁盘剩余空间不足 150 MiB，已自动暂停录音以保护已录内容。',
  RECORDER_ENDPOINT_MISMATCH: '当前只录制指定的那台播放设备：对方声音若从别的设备播出，录音里不会有。',
  RECORDER_DEVICE_FALLBACK: '指定的播放设备不可用，已自动改为监听全部播放输出。',
  RECORDER_SYSTEM_SILENT: '系统声音已约 20 秒无声：请确认会议正在播放、系统未静音。',
  RECORDER_SYSTEM_NO_PACKETS: '系统声音已约 20 秒无声：请确认会议正在播放、系统未静音。',
  RECORDER_SYSTEM_ENDPOINT_UNUSED: '指定的播放设备上没有程序在播放：可改回「自动」监听全部输出。',
  RECORDER_PROCESS_UNSUPPORTED: '当前 Windows 版本不支持仅录会议软件，已自动改为监听全部播放输出。',
  RECORDER_TONE_ENDPOINT_MISMATCH: '内置测试音没有播放到本次采集的设备上，这次测试不能作为通过依据，请重试。',
  RECORDER_NO_DEVICE_NOTIFICATIONS: '未能订阅音频设备变更通知，热插拔后可能需要手动重开录音。',
  RECORDER_TIMESTAMP_SKEW: '录音设备时钟与主机时钟偏差较大，音频已按本地时间轴对齐，请核对录音是否完整。',
  RECORDER_TIMESTAMP_DRIFT: '音频时间戳回退比例偏高，个别片段可能有轻微卡顿，录音已继续。',
  RECORDER_SERVICE_UNAVAILABLE: 'Windows 音频服务（Audiosrv）未运行，请重启音频服务后重试。',
  RECORDER_DISK_FULL: '本机磁盘空间不足，已安全停止并保存当前已录制内容。',
  RECORDER_RIFF_LIMIT: '单段录音接近 4 GiB 上限，请注意分段或及时结束。',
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
  RECORDER_TONE_FAILED: '内置测试音没能播放出来：请检查系统音量与静音状态后重试。',
  RECORDER_VDI_HDX_BYPASS: '检测到 Citrix 音频重定向，系统声音可能被直通到本地耳机；请启动本机录音助手或在本地录制后补录。',
  RECORDER_BRIDGE_LOST: '本机录音助手连接已中断，已保留本机可恢复片段；麦克风仍在继续录制。',
  RECORDER_BRIDGE_SYNC_DEGRADED: '本机系统声音与麦克风时钟偏差较大，已按会议时间轴对齐，请核对转写位置。',
  RECORDER_BRIDGE_UNAVAILABLE: '未检测到可用的本机录音助手，请先在物理机启动伴侣工具或改回默认采集模式。',
});

const CODE = /^RECORDER_[A-Z_]+$/;

// Warnings a user can act on. Everything else stays internal diagnostics: showing
// "device notifications unavailable" in the meeting banner would only add noise.
export const USER_WARNING_CODES = Object.freeze([
  'RECORDER_DEVICE_DEGRADED',
  'RECORDER_DISK_LOW',
  'RECORDER_DISK_AUTO_PAUSED',
  'RECORDER_ENDPOINT_MISMATCH',
  'RECORDER_DEVICE_FALLBACK',
  'RECORDER_SYSTEM_SILENT',
  'RECORDER_SYSTEM_NO_PACKETS',
  'RECORDER_SYSTEM_ENDPOINT_UNUSED',
  'RECORDER_PROCESS_UNSUPPORTED',
  'RECORDER_TONE_ENDPOINT_MISMATCH',
  'RECORDER_RIFF_LIMIT',
  'RECORDER_VDI_HDX_BYPASS',
  'RECORDER_BRIDGE_LOST',
  'RECORDER_BRIDGE_SYNC_DEGRADED',
]);

export function isRecorderCode(code) {
  return typeof code === 'string' && CODE.test(code);
}

export function recorderMessage(code, fallback) {
  if (isRecorderCode(code) && RECORDER_MESSAGES[code]) return RECORDER_MESSAGES[code];
  return typeof fallback === 'string' && fallback.trim() ? fallback : RECORDER_MESSAGES.RECORDER_INTERNAL;
}
