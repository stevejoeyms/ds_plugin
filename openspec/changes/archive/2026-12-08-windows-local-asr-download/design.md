# Design: Windows 本机 ASR 模型下载与离线推理（REQ-MS-14）

## 1. 模块边界、SSOT 与生命周期注入（T1 单人本机受信任环境）
- **新增模块**：`plugins/meeting-workspace/local-asr.js`（并在 `plugins/meeting-workspace/package.json` `files` 中显式声明，纳入 `stage-meeting-bundle.mjs` 打包）。
- **唯一实例与生命周期注入**：
  - `index.js` 基于插件 `dataDir`（`root`）与 `life.signal` 创建唯一 `localAsr = createLocalAsrManager({ root: dir, signal: life.signal })`，传入 `createMeetingService(..., { localAsr })` 及 `getLocalSpeechStatus` / `prepareLocalSpeech` / `cancelLocalSpeech`。
  - 未传入 `localAsr` 的旧单测（如仅传 `{}` 的 `ctx`）保持零破坏；`life.signal` 中止时自动终止在途下载与推理子进程。
- **路由与检查点不变量**：
  - `host-engine.js` 的 `transcribeTracks`（主流程）与 `transcribeWave` 优先检查 DSH 宿主 `ctx.get('speechToText')` 中的 `sensevoice-local`（`location: 'host-local'`）。
  - 若宿主未启用且 `id === 'sensevoice-local'`，则路由至 `localAsr`（`location: 'plugin-local'`）：**禁止要求 `allowAudioUpload`**（纯离线本机推理）；若 `localAsr` 处于 `downloading`/`extracting` 则随 `signal` 等待就绪或中止，若 `unprepared`/`failed`/`cancelled`/`unavailable` 则 Fail-Closed 拒绝。
  - `transcribeTracks` 的检查点 `key` 与 `asrRoute` 必须绑定 `location`（`'plugin-local'` vs `'host-local'`），防止宿主与插件模型检查点混用。
- **平台边界**：仅 `platform === 'win32'` 启用插件托管下载/导入与推理；非 Windows 平台返回 `{ phase: 'unavailable', supported: false }` 并在 `prepare` 时明确拒绝。

## 2. 安全、校验与原子落盘
- **下载源与 URL 校验**：
  1. 默认优先 **ModelScope 直链**下载 `model.int8.onnx` 与 `tokens.txt`，`sherpa-onnx` Windows x64 CLI 归档支持镜像前缀 + GitHub Release 兜底；支持用户传入自定义 `mirrorUrl` 或本地 `localPath` 离线导入。
  2. `mirrorUrl` 经 `new URL()` 严格校验：仅允许 `https:`（或本地回环 `http://127.0.0.1|localhost|[::1]`），拒绝内嵌凭据、`hash`、非 2xx、`text/html` 错误页、截断流（校验 `content-length`）及空闲超时。
- **`localPath` 与压缩包安全**：
  - 校验非空字符串、长度上限、无控制字符/NUL、必须为绝对路径、拒绝 Windows 设备路径（`\\.\`）、`lstat` 确认是文件（`.tar.bz2`/`.tbz2`/`.zip`）或目录，只读不改源文件。
  - 统一使用 `execFile(..., argsArray, { shell: false, windowsHide: true })`（禁止 `exec` 字符串拼接及 PowerShell 插值）；解压前用 `tar.exe -tf` 检查条目，拒绝 `..` 路径穿越、绝对路径与符号链接逃逸。
- **单实例、并发锁与错误脱敏**：
  - `activeJob` 保证单实例下载；推理期间设置 `activeInferenceCount > 0` 拒绝并发覆盖替换 `bin/`；启动与下次 `prepare` 清理孤儿 `.staging-*`；Windows 目录替换带 `EBUSY`/`EPERM` 短重试。
  - `index.js` 对 `prepare`/`cancel_prepare`/`status` 错误做路径/URL/Token 脱敏。

## 3. 状态机、轮询与 UI 兼容契约
- `local-asr.js` 与 `client.js` 统一暴露 `phase`（`unprepared` | `downloading` | `extracting` | `ready` | `failed` | `cancelled` | `unavailable`）、`supported`、`source`（`'host'` | `'plugin'`）、`percent`、`downloadedBytes`、`totalBytes`、`reason`。
- 兼容 `REQ-MS-13`：当 `supported !== true` 且 `phase === 'unavailable'` 时保持原有「宿主未启用」引导与「准备本机转写模型」按钮；当 `source === 'plugin'` / `supported === true` 时展示「下载本机转写模型（~230 MB）」、实时 MB 进度、「取消下载」（直连 `cancel_prepare` RPC 并递增 `prepareSeqRef` 防旧轮询回写）及离线 `localPath` / `mirrorUrl` 折叠入口；活跃下载期轮询间隔缩短至 `450ms`。
