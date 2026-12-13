# meeting-summary Specification

## Purpose
定义会议纪要生成链路在多 Provider 枚举隔离、Token 预算估算、自适应推理、流式协议兼容、证据定位容错与断点续跑下的契约。

## Requirements

### Requirement: Provider 枚举隔离与配置容错
`listEngineOptions` SHALL 对每个 LLM Provider 独立设置超时与异常隔离；单个 Provider 异常或超时 MUST NOT 阻塞其他 Provider 返回或使设置页不可保存。已保存的固定模型在对应 Provider 暂时不可枚举时 SHALL 被保留，且用户 SHALL 随时可以关闭上传授权或保存无关设置。

#### Scenario: 单 Provider 异常不影响其余模型
- **WHEN** 三个已配置 Provider 中有一个 `listModels` 抛出错误或超时
- **THEN** 其余两个 Provider 的模型 SHALL 正常返回并带 Provider 区分标识，同时返回脱敏的异常 Provider 提示

#### Scenario: 固定模型暂时不可枚举时允许保存其他设置
- **WHEN** 用户已固定某个模型但该 Provider 暂时不可枚举，用户修改麦克风设备或关闭 `allowTranscriptUpload`
- **THEN** 设置 SHALL 成功保存且不静默篡改原固定模型

### Requirement: Token 预算估算与自适应推理调用
`generateMinutes` SHALL 基于中英文字符权重估算 Token 占用（MUST NOT 直接使用 `Buffer.byteLength` 比较 Token 窗口），并根据模型能力自适应降低 `reasoningEffort`、省略空 `tools` 参数、安全聚合 `llm.stream` 文本块、设置分阶段超时与有界重试，并将授权/额度/限流/截断映射为可区分的中文错误码。

#### Scenario: 16K 窗口处理 2000 字中文转写
- **WHEN** 模型 `contextWindow` 为 16384（或缺失回退 16384）且中文转写约 2,000 字
- **THEN** 预检 SHALL 通过并正常进入 `llm.stream` 调用，MUST NOT 误报上下文不足

#### Scenario: 兼容无 block 载荷与多文本块流
- **WHEN** 模型流发出 `text-delta` 后发出不含 `block` 的 `block-end`，或拆分多个 `text` 块
- **THEN** 聚合结果 SHALL 完整拼接原文（不插入破坏 JSON 的换行）且不抛出 `TypeError`

#### Scenario: 单次流挂起不阻塞队列
- **WHEN** 某场会议总结请求超过阶段超时无响应
- **THEN** 该任务 SHALL 有界失败并释放队列，后续排队会议 SHALL 继续推进

### Requirement: 结构化输出安全容错与断点续跑
`buildWorkflow` SHALL 安全剥离 `<think>` 块与外围文本并提取唯一合法 JSON；对 `[MM:SS]`、区间内时间点及标点空白差异提供只读定位容错；对单条无法定位的决策/待办降级至待核区而不毁掉整场纪要；按分段均衡汇总长会摘要并注入模板提示词与关键人名单；普通重试 SHALL 复用输入签名一致的分段 checkpoint。

#### Scenario: JSON 前后附带解释或推理块
- **WHEN** 模型输出包含 `<think>` 或前导说明后跟唯一合法 JSON 对象
- **THEN** `parseModel` SHALL 成功解析该 JSON 并完成结构校验

#### Scenario: 单条决策证据不可定位
- **WHEN** 纪要中 1 条决策引用无法定位，其余摘要与待办均合法
- **THEN** 该条决策 MUST NOT 进入已确认 `decisions`，而应降级为待核项保留提示，整场纪要 SHALL 正常产出

#### Scenario: 长会断点续跑与均衡摘要
- **WHEN** 4 段长会在第 3 段失败后用户点击普通重试（转写、手记、模型未变）
- **THEN** 重试 SHALL 从第 3 段继续复用前 2 段 checkpoint，且最终 `executive_summary` SHALL 覆盖各段核心结论

### Requirement: 未配置总结模型不标红失败
当转写已完成但用户尚未选择固定纪要模型或未开启 `allowTranscriptUpload` 时，系统 SHALL 将会议落为可阅读转写的正常完成态并在纪要区给出轻引导，MUST NOT 标记为 `failed`（「处理失败」）。

#### Scenario: 默认配置下完成录音转写
- **WHEN** 新用户使用默认设置完成录音且转写成功
- **THEN** 会议状态 SHALL 为非失败的完成态，转写正文可直接阅读，且不触发红牌报错或错误球
