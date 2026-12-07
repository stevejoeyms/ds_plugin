# Design: uiux-monitoring-closure

## 1. 模块边界与唯一权威归属（SSOT）

| 能力域 | 权威模块（SSOT） | 消费点 | 关键不变量 |
|---|---|---|---|
| **插件桌面置顶小窗 (PiP)** | `RecordingOverlay` (`client.js`) + `createRecordingStore` | 应用内浮层 & `documentPictureInPicture` Portal | 单一 `pipWin` 实例；懒解析 `require('react-dom')?.createPortal` 共享同一 store；仅用户点击触发；宿主拦截时保留全部应用内控制并提示 `pipNotice`。 |
| **UI/UX 兼容与悬浮状态** | `client.js` (`MeetingWorkspace`, `Settings`, `RecordingOverlay`) | 纪要详情、设置页、浮球/胶囊/速记 | `.mw-minutes ul` 不裁剪且 Popover 受视口钳制；`mode` (`orb`/`capsule`/`notepad`) 三态互斥；`noteError` 独立渲染；瞬时 `get` 抖动（`< 3` 次）不降级为致命 `error`。 |
| **遥测、故障与进度暴露** | `service.js` + `teams-monitor.js` + `workflow.js` | `client.js` (`VolMeter`, `Settings`, 详情队列) | 上报 `micRms`/`sysRms` 与 `diskFreeMb`；`teams-monitor` 达 `maxRestarts`(5) 输出 `fault: true`+`lastError`（正常/非 Win 保持原字段）；输出转写/总结/导入进度。 |
| **外部 ASR 双协议与探测** | `host-engine.js` (`resolveExternalAsrProtocol`, `testExternalAsr`) | `service.js` (`settings`, `dispatch`, `run`), `index.js`, `client.js` | 单一协议解析（`auto`\|`openai-transcriptions`\|`openai-chat-audio`）；检查点与 `asrRoute` 同绑 `(baseUrl, model, protocol)`；探测零落盘且脱敏 `apiKey`/URL。 |

## 2. 插件原生桌面置顶小窗（`Document Picture-in-Picture`）

1. **兼容加载**：在 `client.js` 懒解析 `require('react-dom')?.createPortal`（缺省返回 `null`），不破坏仅 stub `react` 的无头单测；保留 `OVERLAY_CSS` 中 `aside.mw-float{position:fixed;...z-index:80;` 原有规则。
2. **生命周期与单一实例**：点击「桌面置顶」后通过 `openingRef` 单飞锁调用 `window.documentPictureInPicture.requestWindow({ width: 420, height: padOpen ? 460 : 184 })`，向 `pipWin.document.head` 注入 `OVERLAY_CSS` 与 `.is-pip` 布局样式，并通过 `createPortal` 挂载单一受控视图（支持 `recording`/`paused`、`teamsPrompt` 内嵌确认弹窗、`quickNote` 及 `readyBubble`）。
3. **不变量与降级**：PiP 开启期间应用内仅渲染只读占位条（禁止双份 `RecordControls`/`Notes`）；PiP 内所有 DOM 事件绑定到 `node.ownerDocument`；监听 `pipWin` `pagehide` 与宿主卸载统一清理句柄；若 API 缺失或 Electron 拦截抛错，置空 `pipWin` 并展示可关闭 `pipNotice`。

## 3. UI/UX 兼容与可观测性闭环

- **Popover 与响应式**：移除 `.mw-minutes ul { overflow: hidden }`；Popover 统一接入 `usePopoverDismiss`（外部 `pointerdown` + `Escape`）与视口边界翻转；`<details class="mw-more">` 点击选项后自动收起；`buildCleanOutputs` 表格外包 `overflow-x: auto`；`.mw-detail-wrap` 增加 `position: relative`，`<= 790px` 抽屉加遮罩/`Esc`，`<= 540px` 设置导航改为紧凑横向条。
- **三态互斥与拖拽**：浮球支持视口内拖拽（位移 `> 4px` 抑制点击），新增 `mw-sonar` 动画与 `.mw-orb-note-dot`；`createRecordingStore` 统一维护悬浮态，`最小化` 按钮直达胶囊；`saveLiveNote` 错误写入 `noteError` 并在速记窗内直接显示。
- **Settings 护栏与 `SPEAKER_LINE`**：离开未保存 Settings 弹出应用内确认框；模板弹窗独立局部保存不串提交其他标签草稿；`speech` 轮询报错显式展示、`preparing` 禁用按钮；`summaryModel` 未勾选 `allowTranscriptUpload` 显示内联警告；`SPEAKER_LINE` 限定合法说话人/人名模式，拒绝 `注意：`/`http://`/`10:30`；播放条支持指针拖拽与方向键寻址；`importMeeting` 改用 `XHR` 上报上传百分比。

## 4. 外部 ASR 双协议与连通性探测

- **协议路由**：`externalAsrProtocol`（`auto` | `openai-transcriptions` | `openai-chat-audio`，存量缺省回退 `'auto'`）。`auto` 下若 `baseUrl` 含 `compatible-mode` 或 `model` 匹配 `/^qwen.*asr/i` 则走 `openai-chat-audio`，否则走 `openai-transcriptions`。URL 若已以 `/chat/completions` 或 `/audio/transcriptions` 结尾则直接复用不重复拼接。
- **Chat Audio 载荷与解析**：向 `<baseUrl>/chat/completions` 发送 `input_audio: { data: "data:audio/wav;base64,<b64>", format: "wav" }`（`stream: false`）；从 `choices[0].message.content`（字符串或文本分片数组）或 `audio.transcript` 提取文本，允许静音返回 `""`，但缺失 `choices[0].message` 或返回 HTML 时 Fail-Closed 拒绝且不推进 `asrCheckpoint`。
- **并发与安全**：保留 `service.js` 原 `policyKeys` 字面量不变，另在 `settings()` 校验 `externalAsrProtocol` 变更中止在途任务并同步纳入 `service.js` `asrRoute` 指纹；`test_external_asr` 复用 `externalAsrConfig()`（支持未保存草稿参数），发 0.25s 静音 WAV（10s 超时）验证 2xx 协议响应，零落盘并强制脱敏错误中的 `apiKey`、`Bearer` Token 与 URL。
