# Proposal: Meeting Workspace Figma UI/UX Parity

## Why
第一阶段（`meeting-workspace-uiux-and-contracts`）已修复浮球跨页停录阻断（G1）、对齐 `R-FACT-05` 契约并建立了极简三态浮球、会中手记闭环与无 Gate 徽章纪要结构。
但对照权威 Figma 原型 [docs/dsh-windows-flow.html](file:///Users/joey/Documents/MyFile/project/company/dsh-meeting-workspace/docs/dsh-windows-flow.html)，端侧 `client.js` 与 `service.js` 在细节交互与设置持久化上仍有 4 组未对齐项：
1. **自定义音频播放条**：`Playback` 仍使用浏览器原生 `<audio controls>`，未对齐 Figma 的 `.audio-row` + `.play-circle` + `.scrub-bar` + 时间进度显示（同时需保留 `<audio aria-label="播放原声">` 供 E2E 校验）。
2. **纪要与转写原地微交互 + 富文本导出**：缺少纪要头部的模板切换下拉（`切换模板重新生成`）与 `...` 更多菜单（富文本预览弹窗、复制纯文本、应用术语表重转写、导出 `.txt`）、行动项原地 `owner` / `due_date` 气泡补全、转写说话人原地 `userSpeakerMap` 映射气泡、以及「复制纪要」的 `text/html` + `text/plain` 双剪贴板输出。
3. **设置 4 标签真实可编辑与持久化**：`关键人与术语表`（`keyPeople` + `glossaryText` 实时语法校验）、`纪要模板`（内置 + 自定义模板列表与新建/编辑/重置/删除弹窗）、`开会提醒`（`teamsReminder` 开关）目前为只读占位，需接入 `service.js` `settings` 持久化（Windows Teams 进程自动探测继续保持 hold，仅保留开关持久化与明确提示）。
4. **全局速记窗体验细节**：`mw-pad-float` 缺少四边拖拽调整尺寸手柄（`n`/`s`/`w`/`se`）与全局 `Alt+N` 快捷键切换。

## What Changes
- **服务端 (`plugins/meeting-workspace/service.js`)**：
  - 扩展 `settings` 持久化字段：`keyPeople`、`glossaryText`、`templates`、`teamsReminder`（向后兼容旧配置）。仅当影响转写/总结策略的字段变更时中止当前进行中任务。
  - 新增 `speaker_map` RPC：原地持久化 `userSpeakerMap`（不改写只读转写原文），返回最新 `detail`。
  - 新增 `action_field` RPC：在 `status === 'ready'` 时原地更新 `artifact.action_items[index].owner` 或 `due_date`（保留当前 `version` 与 `review` 勾选态），使「继续对话」可直接携带最新负责人/截止日期。
- **端侧 (`plugins/meeting-workspace/client.js`)**：
  - `Playback`：实现 Figma `.audio-row` + `.play-circle` + `.scrub-bar` 自定义播放条，并保留隐藏但可用的 `<audio aria-label="播放原声">` 以兼容 `scripts/ui-workspace-e2e.mjs`。支持点击说话人打开 `speaker_map` 气泡映射姓名。
  - `Minutes` & Header：增加模板切换下拉（调用 `retry` 传入 `templateId`/`templateName`/`templateSource: 'manual'`）、`...` 更多菜单（富文本预览弹窗、复制纯文本、应用术语表重转写、导出 `.txt`）、行动项 `负责人` / `截止日期` 原地编辑气泡、以及 `复制纪要` 写入 `text/html`（带表格）+ `text/plain`。
  - `Settings`：保留 Tab 1（`转写与模型`）所有 E2E 必需控件，将 Tab 2（`关键人与术语表`）、Tab 3（`纪要模板` + 模板编辑弹窗）、Tab 4（`开会提醒`）改为真实可编辑并持久化保存。
  - `RecordingOverlay`：`mw-pad-float` 增加 `n`/`s`/`w`/`se` 拖拽调整手柄及 `Alt+N` 快捷键开关（卸载时清理事件监听）。
- **测试 (`tests/meeting-host.test.mjs`, `tests/meeting-ui-overlay.test.mjs`)**：
  - 覆盖 `settings` 扩展字段校验与持久化、`speaker_map` 与 `action_field` RPC 正常/异常路径、以及 `client.js` 关键 UI/UX 契约（`.scrub-bar`、`<audio aria-label="播放原声">`、`Alt+N`、`ClipboardItem` 等）。

## Impact
- **受影响文件**：`plugins/meeting-workspace/service.js`、`plugins/meeting-workspace/client.js`、`tests/meeting-host.test.mjs`、`tests/meeting-ui-overlay.test.mjs`。
- **Hold / 不改动**：`native/WindowsRecorder.cs`、`scripts/windows-audio-*` 等 Windows 本机录音与 Teams 进程探测能力继续 hold。
- **E2E 兼容性**：完整保留 `scripts/ui-workspace-e2e.mjs` 与 `scripts/ui-workspace-live-record.mjs` 所需的所有选择器、按钮文本与状态流转。
