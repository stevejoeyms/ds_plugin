# Design: Meeting Workspace Figma UI/UX Parity

## 1. 自定义音频播放器与 E2E 兼容
- `Playback` 保留 `<audio ref={audio} aria-label="播放原声" preload="metadata" src={track.url} className="mw-audio-hidden" />`（使用 `position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none;` 而非 `display: none`），确保 `scripts/ui-workspace-e2e.mjs` 的 `player.waitFor({ state: 'visible' })` 与 `a.duration` 检查继续生效。
- 可见控件渲染为 Figma `.mw-audio-row`：圆形播放/暂停按钮（`.mw-play-circle`）、可点击拖拽的进度条（`.mw-scrub-bar` + `.mw-scrub-fill`）以及 `MM:SS / MM:SS` 时间标签。
- 说话人名称渲染为可点击按钮（`.mw-speaker-link`），展示 `mapped ? "${mapped} (${raw})" : raw`，点击弹出气泡从 `config.keyPeople` 选择、自定义输入或恢复匿名，调用 `speaker_map` RPC 持久化 `userSpeakerMap`，绝不修改只读 `transcript`。

## 2. 纪要头部菜单、原地补全与富文本复制
- **模板切换与更多菜单**：
  - 纪要标题下方保留来源/模板按钮（`.mw-meta-tpl`），点击列出 `config.templates`（含内置 5 套 + 用户自定义），选择后调用 `retry({ templateId, templateName, templateSource: 'manual' })`。
  - 顶部操作区保留 `复制纪要`、`继续对话` 及 `...` 更多菜单（`预览富文本输出效果`、`复制纯净文本（无时间戳）`、`切换模板重新生成`、`应用术语表重新转写`、`导出转写原文 (.txt)`）。
- **富文本 + 纯文本复制**：
  - `buildCleanOutputs(artifact)` 生成无时间戳 HTML（含摘要列表、已确认决策列表、行动项三列表格）与无时间戳纯文本。
  - 主按钮 `复制纪要` 优先通过 `navigator.clipboard.write([new ClipboardItem({ 'text/html': ..., 'text/plain': ... })])` 写入，降级 `writeText(plain)`。
- **行动项原地补全 (`action_field`)**：
  - 在 `Minutes` 的行动项中渲染可点击芯片：`负责人：${owner}`、`截止：${due}`（值为 `待确认` 时高亮 `.warn`）。
  - 点击弹出轻量气泡（候选来自 `config.keyPeople` 或快捷日期 + 自定义输入框），提交后调用 `service.js` `action_field` RPC。
  - `service.js` `action_field` 校验 `r.status === 'ready'`、`Number.isInteger(index)` 且在 `action_items` 范围内、`field` 为 `'owner'` 或 `'due_date'`、非空字符串（<= 120 字符且无控制字符），原地更新后返回 `detail(row)`，不重置 `review` 与 `version`。

## 3. Settings 4 标签持久化与策略变更隔离
- `service.js` `defaults` 扩展：
  - `keyPeople`: `Array<{ name: string, role: string }>`（默认含 3 个示例/常用占位或空数组，允许自由增删，校验每项长度与格式）
  - `glossaryText`: `string`（默认空或同步 `contracts/glossary.txt` 规则校验：`=>` 分隔，允许注释/空行）
  - `templates`: `Array<{ id, name, builtin, isDefaultFallback, trigger, prompt }>`（默认含 Figma 5 套内置模板）
  - `teamsReminder`: `boolean`（默认 `false`，UI 明确标注仅 Windows 桌面端生效，当前阶段保留开关持久化）
- **重要边界**：仅当转写/总结策略字段（`asrProvider`、`allowAudioUpload`、`allowTranscriptUpload`、`summaryProvider`、`summaryModel`、`mixTracks`、`glossaryText`）发生实际变更时，才触发 `currentJob?.abort(...)`；仅修改 `keyPeople` / `templates` / `teamsReminder` 不中断后台正在进行的任务。

## 4. 全局速记窗四边拖拽调整与 Alt+N
- `RecordingOverlay` 展开 `mw-pad-float` 时，在四角/四边挂载 `n`、`s`、`w`、`se` 拖拽手柄，直接操作固定坐标与宽高（`minW: 300, maxW: 580, minH: 240`），并在 `mouseup` / unmount 时清理 `window` 监听。
- 在 `RecordingOverlay` 注册 `keydown` 监听：`Alt+N` 在当前存在录音会议（`live`）时切换速记窗展开/收起（若处于 `orb` 状态则切到 `pad`），组件卸载时移除监听。
