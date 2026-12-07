# Tasks: Meeting Workspace Figma UI/UX Parity

- [x] 1. **Left-Shift Spec Audit**：已完成只读审计并修正 `design.md`（`.mw-audio-hidden` 非零盒可见性、`glossaryText` 透传、类型与边界校验）。
- [x] 2. **扩展 `service.js` 设置与原地微交互 RPC**：扩展 `defaults` 与 `settings()` 校验（`keyPeople`、`glossaryText`、`templates`、`teamsReminder`），新增 `speaker_map` 与 `action_field` RPC，并在 `retranscribe: true` 时重置转写触发重转写。
- [x] 3. **对齐 `client.js` Figma UI/UX 细节与风格色系**：自定义 `.mw-audio-row` / `.mw-scrub-bar`、说话人映射气泡、模板切换下拉与 `...` 更多菜单、行动项原地 `owner`/`due_date` 补全、HTML+Plain 富文本复制、4 标签真实可编辑设置、`Alt+N` 与四边拖拽手柄、以及 Figma 极简色系与卡片样式对齐。
- [x] 4. **补充单元测试与回归验证**：在 `tests/meeting-host.test.mjs` 与 `tests/meeting-ui-overlay.test.mjs` 补充测试，33 项 Node 与 14 项 Python 测试全绿。
- [x] 5. **独立只读代码盲审与 `flash` 视觉样式巡检** 与缺陷修复。
- [x] 6. **运行 Gate（`run_gate.py run` / `archive-check`）、归档 OpenSpec 并提交 Git**。
