# Tasks — direct-asr-release-downloads

## 1. 资产清单
- [x] `asr-assets.js`：`DEFAULT_RELEASE_BASE` 指向 Release `asr-sensevoice-int8-v1`；v1.12.23 条目带 exe 直链与摘要
- [x] 总量口径：模型 + 词表 + CLI = 255,748,391 字节

## 2. 下载器（local-asr.js）
- [x] 模型 / 词表候选源：自定义镜像 → Release → ModelScope → HF
- [x] CLI 直链下载；无直链时保留归档 + 解压路径
- [x] `status` 在「未准备」阶段返回 `totalBytes`

## 3. 发布
- [x] `scripts/publish-asr-assets.mjs`：清单校验 → 草稿 → 流式上传 → 大小/摘要复核 → 发布为预发布
- [x] Release `asr-sensevoice-int8-v1` 已发布，三个资产的大小与 SHA-256 经 API digest 复核
- [x] `/releases/latest` 仍指向安装包版本，未被预发布影响

## 4. 测试
- [x] `native/local-asr.test.js`（5 项）：总量预算、旧归档形态、清单联机准备（固定 PE 夹具，断言请求顺序与无 tar.bz2）、自定义镜像优先、校验冒烟
- [x] `run-tests.mjs`：按自身位置解析 package 目录，自动发现 `native/*.test.js`
- [x] `node run-tests.mjs` → passed=36 failed=0

## 5. 真实闭环
- [x] 临时数据目录真实全量下载（走 GitHub Release）：33.6 s，255,748,391 字节，三个文件大小逐一吻合，SHA-256 校验通过，状态 ready
- [x] 转写冒烟（SAPI 合成的中文语音，16 kHz）：输出「大家好，我们开始开会，先过一下项目进度，数据平台的接口，本周完成联调权限矩阵，下周一给出草稿。」
- [x] 经插件服务的完整闭环再次下载并转写成功（`e2e-service.mjs`，27.6 s）

## 6. 收尾
- [x] 规格增量 `specs/asr-assets/spec.md`
- [x] 归档
