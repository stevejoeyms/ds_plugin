# meeting-notes — 会中手记编辑

## Purpose
定义会中与会后手记的独立存储、时间戳格式校验、直接编辑持久化、跨会议隔离以及与只读转写原文隔离融合的契约。

## Requirements

### Requirement: 手记时间戳直接编辑
会中手记 SHALL 支持点击正文直接修改（Enter 保存、失焦自动保存、Esc 取消）之外，同时直接改写该条手记的时间戳；时间戳 SHALL 校验为 MM:SS 或 H:MM:SS，非法值 SHALL NOT 落库；合法修改 SHALL 经既有 note RPC 的 ts 字段持久化并用于原声定位。

#### Scenario: 修正手记时间点
- **WHEN** 用户点击一条手记，把时间戳从 02:15 改为 03:40 并按 Enter
- **THEN** 该手记 SHALL 以新时间戳保存，点击时间戳 SHALL 定位到原声 03:40

#### Scenario: 非法时间戳
- **WHEN** 用户输入 99:99 或自由文本作为时间戳并尝试保存
- **THEN** 编辑器 SHALL 保持编辑态不落库，原时间戳不变

#### Scenario: 仅改正文
- **WHEN** 用户只修改正文、不动时间戳
- **THEN** 保存 SHALL 不携带 ts 字段，原时间戳保持不变
