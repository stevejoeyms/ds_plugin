# Change: 修复纪要总结在三方与订阅模型下的兼容性与断点韧性

## Why
当前纪要总结链路存在多个在请求前或解析期即可触发的失败点：
1. `host-engine.js` 用 UTF-8 字节数（中文每字 3 字节）与模型 Token 窗口比较，导致仅 ~2,000 字的中文会议在 16K 窗口或无元数据模型上直接被误杀。
2. 未自适应设置 `reasoningEffort`、固定 `maxTokens <= 8192` 且显式发送 `tools: []`，在推理/订阅/三方网关模型上极易耗尽预算或被 400 拒绝。
3. `llm.stream` 消费未兼容无 `block` 载荷的 `block-end`、多块 `\n` 拼接、错误码丢失与流挂起阻塞整条队列。
4. `listEngineOptions` 无单 Provider 隔离，任一三方/订阅模型枚举异常即拖垮整个设置页。
5. `workflow.js` 对 JSON 外围文本、`<think>` 块、时间戳范围写法与标点空白微调零容错，单条坏证据毁掉整场纪要；且手动重试无条件删除分段 checkpoint、模板/关键人未注入、长会摘要仅保留首段前 5 条。
6. 未配置总结模型或未允许上传转写时，转写完成被标记为红色 `failed`（「处理失败」），误导用户。

## What Changes
- **新增能力 `meeting-summary`**：覆盖 Token 估算与动态分段、自适应 `reasoningEffort` 与输出预算、`llm.stream` 协议兼容与有界超时重试、单 Provider 枚举隔离、结构化输出与证据安全容错（不放行无证据事实）、断点续跑与输入签名校验、模板提示词与关键人注入、跨段摘要均衡合并，以及「已转写待配置模型」非报错状态。
- **不改变 R-FACT-01~05 防幻觉底线**：无法定位的决策/行动项不进入已确认事实，改入待核/未决区并附诊断提示。

## Impact
- 受影响文件：`package/host-engine.js`、`package/workflow.js`、`package/service.js`、`package/client.js`、`package/native/meeting-summary.test.js`（新增）。
