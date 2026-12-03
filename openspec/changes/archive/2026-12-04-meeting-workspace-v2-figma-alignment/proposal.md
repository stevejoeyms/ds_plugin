# Proposal: Meeting Workspace v2 — Figma UI/UX Alignment & Guard v1.1

## 1. 背景与目标
Figma Make 已将前端交互原型（`docs/dsh-windows-flow.html`）重塑为极简浅色风格的 **DSH 会议助手（Meeting Assistant）**，新增了内置/自定义纪要模板管理、自动匹配与通用兜底纠偏、常用关键人名单、无时间戳干净富文本复制、内嵌分栏设置、统一悬浮微球（集成 Teams 开会确认气泡）以及“端侧隐藏工程 Gate 标签”等交互。

本变更按 OpenSpec 规范将跨平台规格、SSOT 契约、DSH Skills、确定性校验器（Guard v1.1）与测试基线与 Figma 方案对齐，同时保留 Windows 本机采集/宿主对接项为明确的 Windows 环境 TODO，确保 Mac 端零返工。

## 2. 用户可观测结果
- **自定义与自动匹配模板契约化**：`contracts/` 与 `.dsh/skills/meeting-workspace` 支持 `custom` 模板与 `template_id` / `template_source`（`auto` | `manual`），无法判断时显式兜底 `meeting-minutes`。
- **关键人候选与说话人核验边界**：支持注入 `key_contacts` 与用户显式标注 `user_speaker_map`，未核实匿名标签仍严格执行 `R-FACT-04`。
- **Guard v1.1 补全**：`scripts/meeting_guard.py` 补齐嵌套字段 `minLength` 深度校验、`explicit_empty_reason` 含 `ERR_NO_EXTRACTABLE_ITEMS` 字面量校验、以及非正 `DSH_MEETING_CHUNK_THRESHOLD` 环境变量 Fail-Closed 拦截。
- **UI/UX 与 Windows TODO 收敛**：以 `docs/dsh-windows-flow.html` 为极简 UI/UX 权威原型（端侧不暴露 Gate 工程标签）；`README.md` 同步更新 Mac 已完成项与 Windows 阶段 0~3 TODO 清单。

## 3. Out of Scope（留待 Windows 环境完成）
- Windows WASAPI 双轨音频采集、蓝牙耳机设备热切换保活、Windows 悬浮微球宿主集成。
- Microsoft Teams 进程/麦克风占用后台检测。
- DSH 宿主 `@会议` Tools（`meeting_list` / `meeting_read_transcript` / `meeting_search` / `meeting_get_evidence`）及外部 ASR API / MP4 抽音实机接入。
