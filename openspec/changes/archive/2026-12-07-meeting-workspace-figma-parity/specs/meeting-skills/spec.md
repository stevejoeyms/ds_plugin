# meeting-skills Specification Delta: Figma UI/UX Parity

## ADDED Requirements

### Requirement: 极简端侧微交互、富文本导出与 4 标签设置持久化 (REQ-MS-05)
桌面工作台在保持极简浅色风格（`docs/dsh-windows-flow.html`）与 E2E 契约兼容的前提下，MUST 支持：
1. 自定义音频播放进度条（`.mw-audio-row` / `.mw-scrub-bar`）与隐藏只读兼容 `<audio aria-label="播放原声">`；
2. 原地说话人姓名映射（`speaker_map`）与行动项负责人/截止日期补全（`action_field`），不改写只读转写原文；
3. 纪要头部模板切换重新生成、`...` 更多菜单（富文本预览、纯文本复制、重转写、导出 `.txt`）及 `text/html` + `text/plain` 双格式富文本复制；
4. `Settings` 4 个标签页（`转写与模型`、`关键人与术语表`、`纪要模板`、`开会提醒`）真实可编辑并持久化，且全局速记窗支持 `n`/`s`/`w`/`se` 四边调整大小与 `Alt+N` 快捷键。

#### Scenario: SC-MS-05 原地微交互、双格式复制与设置持久化
- **AC-13**: 在 `status === 'ready'` 时，调用 `action_field` 更新行动项 `owner` 或 `due_date`、或调用 `speaker_map` 更新说话人映射后，系统 MUST 持久化变更并返回最新 `detail`（不修改只读转写原文、不破坏 `review` 勾选态）；当索引越界、状态非 `ready` 或字段值非法时 MUST 明确拒绝。
- **AC-14**: 更新 `settings` 中的 `keyPeople`、`glossaryText`、`templates` 或 `teamsReminder` 时，系统 MUST 校验类型并持久化；当仅修改 `keyPeople` / `templates` / `teamsReminder` 时，MUST NOT 中断当前正在运行的处理任务。
- **AC-15**: `client.js` 必须同时包含 `.mw-scrub-bar` 自定义播放条与 `aria-label="播放原声"` 的 `<audio>` 元素、富文本 `ClipboardItem` 复制逻辑、4 个可编辑设置标签及 `Alt+N` 快捷键绑定。
