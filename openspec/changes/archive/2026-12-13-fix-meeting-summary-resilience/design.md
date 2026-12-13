# Design: 纪要总结兼容性与断点韧性

## 模块边界与权威归属
1. **Token 估算与上下文预算（`package/host-engine.js`）**
   - 统一辅助函数 `estimateTokens(text)`：按 ASCII（~0.35 token/char）与非 ASCII（~1.3 token/char）加安全余量估算，替代 `Buffer.byteLength`。
   - `generateMinutes` 按 `info.context?.contextWindow ?? 16384` 与 `outputBudget = Math.min(info.defaultMaxTokens ?? 16384, 16384, Math.floor(window * 0.45))` 计算可用输入上限；若超限则抛带 `code: 'ERR_CONTEXT_OVERFLOW'` 的结构化错误，供 `workflow.js` 自动缩窄分段后重试。
2. **推理档位与 `llm.stream` 协议兼容（`package/host-engine.js`）**
   - 根据 `info.reasoning?.efforts` 自适应选择最低推理档位（优先 `'off'` → `'minimal'` → `'low'` → 不传），避免推理消耗光 `maxTokens`。
   - 调用 `llm.stream` 时省略 `tools` 字段（不传 `tools: []`），同时保留对 `tool-call-delta` / `tool-call` 块的显式拒绝。
   - 安全聚合文本块：仅在 `chunk.block?.type === 'text' && typeof chunk.block.text === 'string' && chunk.block.text.length > 0` 时覆盖，多块以 `''` 拼接。
   - 分阶段超时（`resolveModelInfo` / 首包 / 流空闲 / 总时长）与有界瞬态重试（仅对 `rate-limit` / `timeout` / `transport` / 空响应且未收到有效文本前重试最多 1 次），并将 DSH `failure.code`（授权、额度、限流、模型不可用、长度截断）映射为稳定中文错误与 `code`。
3. **Provider 枚举隔离（`package/host-engine.js`、`package/service.js`）**
   - `listEngineOptions` 使用 `Promise.allSettled` + 单 Provider 4s 超时，返回 `{ asrProviders, models, providerErrors }`；`label` 附带 Provider 标识以区分同名模型。
   - `service.js` 保存设置时若仅修改非总结字段，或已保存模型因对应 Provider 暂时失败而不在枚举中，保留原配置并允许撤销 `allowTranscriptUpload`。
4. **结构化解析、证据定位与分段续跑（`package/workflow.js`、`package/service.js`）**
   - `parseModel` 先剥离 `<think>...</think>` 与外围说明，提取唯一平衡 JSON 对象；多候选或无合法对象仍 `ERR_SCHEMA_VIOLATION`。
   - `evidenceFor` 支持 `[MM:SS]`、起止空格/短横线归一化，区间定位放宽到 `[first.offset, nextAfterEnd.offset]`，引用匹配在原文精确匹配失败时回退到标点/空白归一化匹配；`user_note` 须同一条手记同时满足时间戳与引用。
   - `buildArtifact`：单条坏证据的 `decisions`/`action_items` 降级进 `open_questions`（附未核实说明）而不炸毁整场；`open_questions` 坏证据只丢弃其引用；非数组字段记录诊断而不静默吞掉；注入模板 `prompt` 与 `keyPeople`；长会分段按字符预算自适应切分、保留重叠、按段均衡抽取摘要，且 `[...splitTranscript(...)]` 兼容所有 Node 版本。
   - `service.js`：checkpoint 绑定输入签名（转写哈希 + 手记哈希 + 路由 + 模板），普通重试复用一致 checkpoint，显式重新生成才清空；未配置模型或未允许上传转写时，会议落为可读状态（`status: 'ready'` / `summaryStatus: 'unconfigured'`），不标红 `failed`。
