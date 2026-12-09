# Proposal

## Why

Windows 安装版 DSH 的浏览器置顶路径可能受宿主限制；控录浮窗需要在会议软件前台工作，又不能接管音频或干扰焦点。本机 ASR 同时需要可信资产与可恢复的版本锁，才能验证断网工作流。

## What Changes

- 对照 `da31592`：提供 WPF 微球、控录胶囊和中文速记三态；先尝试 Document PiP，受限时无缝交接到原生小窗，失败则保留应用内控件。
- 把会话绑定、幂等、异常恢复和 ASR 资产校验纳入验收，分开记录自动化与真实桌面证据。
- 范围外：修改宿主、重写工作台、改动生产账本、增加云端回退。宿主恢复/定位入口与断网 Teams 来电测试的可执行前提需在验收前核实，不以模拟通过替代。

## Capabilities

### New Capabilities

无；沿用现有会议工作台规格。

### Modified Capabilities

- `meeting-skills`: 扩展 REQ-MS-11 的 Windows 原生降级链路，加固 REQ-MS-14 的本机 ASR 完整性及恢复语义。

## Impact

Windows WPF、插件 Host/Client、录音控制与手记桥接、本机 ASR 安装与转写检查点；不改变非 Windows 的宿主能力选择。开发和 E2E 用隔离工作树、测试 profile 与合成音频。
