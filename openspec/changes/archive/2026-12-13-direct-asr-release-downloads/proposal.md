# Proposal — direct-asr-release-downloads

## Why

本机转写模型（SenseVoice int8 + sherpa-onnx CLI，约 244 MiB）此前只能从 ModelScope / HuggingFace 拉取。
用户的内网环境**能连 GitHub（git 协议与 HTTPS 均可）但访问不了部分模型站**，导致设置页「下载本机转写模型」失败，
本机转写一直停在「未准备」。

用户已确认把资产放到自己的 GitHub 仓库 `stevejoeyms/dsh_package`，并选择 **GitHub Release** 方式。

## What Changes

- **资产清单内置于插件**（`asr-assets.js`）：模型、词表、CLI 三件套的大小与 SHA-256，默认下载基址指向
  Release `asr-sensevoice-int8-v1`。
- **CLI 改为直链下载**：旧链路下载 tar.bz2 再解压出 `sherpa-onnx-offline.exe`，现在直接下载 exe，
  总下载量从约 437 MB 降到 **255.7 MB（约 244 MiB）**。旧归档路径在清单没有 exe 直链时仍然可用。
- **下载源顺序**：自定义镜像 → GitHub Release → ModelScope → HuggingFace；任一文件每个来源逐一尝试。
- **下载前就知道大小**：`status` 在「未准备」阶段即返回 `totalBytes`，设置页按钮显示「下载模型（约 244 MB）」。
- **发布脚本**（`scripts/publish-asr-assets.mjs`）：按内置清单校验本地文件后上传，逐个核对大小与摘要后才把草稿发布为
  **预发布**（不影响仓库 `/releases/latest` 指向的安装包版本）。凭据经 `git credential fill` 子进程取得，不打印、不落盘。

## Impact

- 代码：`package/asr-assets.js`、`package/local-asr.js`、`package/native/local-asr.test.js`（新增）、
  `scripts/publish-asr-assets.mjs`（新增）、`run-tests.mjs`（路径可移植 + 自动发现测试）。
- 外部：GitHub Release `stevejoeyms/dsh_package@asr-sensevoice-int8-v1`（预发布，已发布并核对摘要）。
- 兼容：镜像 URL / 本地路径导入两种离线方式保留；旧版归档形态的清单仍可工作（有单测覆盖）。
- 规格：新增能力 `asr-assets`。
