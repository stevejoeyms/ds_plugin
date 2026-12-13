# 0.3.2 本机端到端验证

在 macOS arm64 用系统语音 Tingting、Eddy、Meijia 合成三人门店试点会，七段各补静音至 10 秒。WAV 16 kHz 单声道，只有虚构业务信息。将 npm pack 的 tgz 解包，以独立目录调用 createMeetingService.importFile → transcribeTracks → generateMinutes → buildWorkflow → get → 客户端 buildCleanOutputs。

本机用 sherpa-onnx 2.0.4 适配 transcribeWavBytes，加载随包 SenseVoice int8 和词表，7/7 分片完成。关闭外发时只转写。DSH headless 未配 DeepSeek 密钥，开启转写总结后通过测试流适配器把提示和虚构转写传入只读临时 Codex CLI，未传音频。未用固定纪要代替生成。客户端函数在 Node VM 中执行，未验证 Windows GUI、原生录音和桌面模型路由。

首轮发现两名责任人及期限被误降级。第二轮发现具体日期未定会误伤已确定的试点范围。修复后回放两次真实响应并再次跑通完整生成，状态 ready。以下是最终纯文本，富文本也核对了人名、时间、决定与未决项，未夹带审核状态、逐字稿或录音时标。转写仍出现「门电」等同音误差，技术名词建议预填术语表。

门店试点范围与上线准备

会议要点
• 重复退款已出现3次，财务仍在核对，客服仅有2人值班，暂不具备全国上线条件。
• 试点范围已确定，具体上线日期尚未敲定。

决策
• 仅在上海两家门店试点，暂缓全国上线。

行动项
• 修复重复退款问题并提交测试结果。（负责人：小王；截止：周四下午5点之前）
• 整理常见问题并发给门店。（负责人：小林；截止：周五中午之前）

未决问题
• 全国上线的具体日期如何安排？ — 原先建议的周一全国上线方案未获采纳。
• 周末由谁值班？ — 值班人选尚未确定，留待下次会议讨论。

自动回归：node run-tests.mjs 共 58 项，57 通过，1 个 Windows 设备项跳过。node --test package/native/meeting-minutes.test.js 覆盖上述边界和格式变体。

0.3.3 使用 model-led-minutes 的判定边界。以上 0.3.2 验证仅作基线，语义规则已移除。
