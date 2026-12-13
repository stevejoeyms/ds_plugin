# 会议助手

在 Windows 上录制会议或导入已有录音，在本机转成文字。会后可按模板整理决定、待办与原文依据。

1. 先征得参会人同意。录音会采集麦克风和电脑播放的声音，注意其他应用的音频。
2. 从悬浮窗开始录音，随时暂停或记下重点。结束后查看转写，核对人名和数字。
3. 如需纪要，在会议设置中选择模型和模板并允许发送转写。只想本地转写可保持关闭，之后再生成纪要。

<details><summary>开发与测试</summary>

```bash
# 语法检查（示例）
node --check package/service.js

# 运行全量测试套件（自动发现 package/native/*.test.js）
node run-tests.mjs
```

- 在 macOS 上会跳过或平台受限于 Windows 原生采集与本地模型路径用例；完整实机验证请参考 [Windows 实机验证清单](docs/review/2026-12-13-windows-verification.md)。

---

</details>

## 目录与文档

| 内容 | 路径 |
| --- | --- |
| 插件核心逻辑与前端 | [package/](package/) |
| Windows 原生录音与置顶悬浮窗（C#） | [package/native/](package/native/) |
| OpenSpec 规范与归档记录 | [openspec/](openspec/) |
| Windows 实机验证清单 | [docs/review/2026-12-13-windows-verification.md](docs/review/2026-12-13-windows-verification.md) |
