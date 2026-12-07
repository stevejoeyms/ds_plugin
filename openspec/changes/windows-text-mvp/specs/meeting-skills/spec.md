# meeting-skills delta

## ADDED Requirements

### Requirement: 文本证据定位与人工确认
在提供原转写时，校验器 SHALL 确认转写决策与行动项的证据时间戳对应真实行首时标；若是范围，两端均须存在且顺序正确。

#### Scenario: 格式正确但不存在的时间戳
- **WHEN** 原文无 09:59 锚点而草稿引用 09:59
- **THEN** 拒绝该草稿且不改原转写

#### Scenario: 技术校验后继续处理
- **WHEN** 草稿的证据位置校验通过
- **THEN** DSH 将草稿交用户核对，未确认时不得用作正式 BRD 或 UAT
