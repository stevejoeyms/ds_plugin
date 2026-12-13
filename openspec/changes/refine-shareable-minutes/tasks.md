- [x] 1. 完成提示与输入格式兼容，保留证据门槛。
- [x] 2. 分离待核、业务未决问题和复制结果，更新使用说明。
- [x] 3. 补充真实场景样本、格式变体与反例，运行自动化和 OpenSpec 严格校验。
- [x] 4. 核对真实模型输出中的明确认领和相对期限，复测相邻、猜测和否定。
- [x] 5. Mac 打包态实测，详见 verification.md。
- [ ] 6. Windows 桌面实机复核后归档。

## 验证记录

- macOS / Node 26.14.0，`node --check package/client.js`、`node --check package/workflow.js` 和 `openspec validate --all --strict --no-interactive` 通过（9 项）。
- `node run-tests.mjs` 的 TAP 统计 55 通过、0 失败、1 跳过（Windows 录音设备）。可通过 `node --test package/native/meeting-minutes.test.js package/native/meeting-summary.test.js` 单独运行纪要套件。
- 使用门店试点周会模拟转写和固定响应，验证先建议再拍板、漏字引文、否定指派、相邻任务信息隔离、业务时间、中英文字段、Markdown 列表、嵌套证据、HTML 转义、历史记录只读处理和两种复制格式。UI 复制函数在 Node VM 中执行。测试不代表真实模型或 Windows GUI 已验证。
- 兼容范围限定为可辨识的唯一 JSON 对象。纯 Markdown 文档与多个相互竞争的结果不会直接变成决策。机器检查能定位引文，无法证明每处转述的语义均准确。分享前仍需核对。
