# Tasks: fix-meeting-summary-resilience

- [x] 1. 在 `package/host-engine.js` 实现 Token 估算、`reasoningEffort` 自适应、省略 `tools`、安全 `llm.stream` 聚合、分阶段超时/有界重试、DSH 错误码映射与 `listEngineOptions` 单 Provider 隔离。
- [x] 2. 在 `package/workflow.js` 实现 `parseModel` 唯一 JSON 提取、`evidenceFor` 格式与空白标点容错、手记同条校验、单条坏证据降级、模板与关键人注入、Node 兼容分片与跨段均衡摘要。
- [x] 3. 在 `package/service.js` 与 `package/client.js` 实现输入签名校验的 checkpoint 续跑、未配置模型非报错态（`ready`）及 Provider 异常容错保存。
- [x] 4. 新增 `package/native/meeting-summary.test.js` 覆盖所有 AC 场景并跑通 `node run-tests.mjs` 与 `openspec validate fix-meeting-summary-resilience --strict`。
