# asr-assets — 本机转写资产分发与校验

## Purpose
定义本机语音转写资产（模型文件、词表与推理 CLI）的受信清单、下载分发、大小与 SHA-256 校验及就绪状态管理契约。

## Requirements

### Requirement: 受信资产清单
插件 SHALL 内置本机转写所需资产（模型、词表、推理 CLI）的大小与 SHA-256 清单，清单 MUST 在模块加载后不可变。
任何来源下载的文件 MUST 先通过清单的大小与 SHA-256 校验才可落位为可用版本；校验失败的文件 MUST NOT 被标记为就绪。

#### Scenario: 文件被篡改
- **WHEN** 下载得到的 `model.int8.onnx` 大小与清单一致但 SHA-256 不符
- **THEN** 该文件 SHALL 被判为完整性错误（`integrity`），状态为准备失败，MUST NOT 进入 ready

#### Scenario: 下载中断留下半截文件
- **WHEN** 上一次下载中断，暂存目录里留有大小不足的文件
- **THEN** 下一次准备 SHALL 重新下载该文件，MUST NOT 复用未通过校验的残留

### Requirement: 下载来源顺序
在未指定自定义镜像时，每个资产 SHALL 依次尝试 GitHub Release、ModelScope、HuggingFace；指定自定义镜像时 SHALL 最先尝试镜像。
某一来源失败 SHALL 继续尝试下一来源，全部失败后才报告失败原因。

#### Scenario: 内网只能访问 GitHub
- **WHEN** 用户所在网络可以访问 github.com，但无法访问 modelscope.cn 与 huggingface.co
- **THEN** 下载 SHALL 全部经 GitHub Release 完成，状态最终为 ready

#### Scenario: 自定义镜像优先
- **WHEN** 用户填写了自定义模型镜像 URL
- **THEN** 模型与词表 SHALL 首先从该镜像下载，镜像失败时才回退到内置来源

### Requirement: 推理 CLI 直链下载
资产清单提供 CLI 直链时，插件 SHALL 直接下载该可执行文件，MUST NOT 下载归档再解压；
清单未提供直链（旧归档形态）时 SHALL 继续支持归档下载与成员解压。

#### Scenario: 直链形态
- **WHEN** 清单条目带 `exe.url`
- **THEN** 下载请求 SHALL 只包含模型、词表与 CLI 三个文件，总字节数等于清单合计，MUST NOT 请求任何 tar.bz2

#### Scenario: 旧归档形态
- **WHEN** 清单条目只有 `archive`（归档 + 成员名）
- **THEN** 插件 SHALL 下载归档、校验、解压出指定成员并校验其大小与摘要

### Requirement: 下载前可知大小
`status` SHALL 在「未准备」「下载中」阶段都返回 `totalBytes`；设置页 SHALL 显示由该值换算的下载大小（四舍五入到 MB），
下载中 SHALL 同时显示已下载字节数、总字节数与百分比。

#### Scenario: 未下载时的按钮文案
- **WHEN** 本机转写状态为 unprepared 且 `totalBytes` 为 255,748,391
- **THEN** 设置页下载按钮 SHALL 显示「下载模型（约 244 MB）」

#### Scenario: 下载中的进度
- **WHEN** 下载进行到 37%
- **THEN** 设置页 SHALL 显示进度条与「正在下载 37% · 已下载 / 总量 MB」

### Requirement: 发布不破坏既有 Release
发布资产的脚本 SHALL 先以草稿形态创建 Release，全部资产上传并逐一核对大小与摘要后才发布，且 SHALL 发布为预发布，
MUST NOT 改变仓库 `/releases/latest` 的指向。脚本 SHALL NOT 把访问凭据写入命令行参数、日志或任何文件。

#### Scenario: 上传中途失败
- **WHEN** 某个资产上传失败或上传后摘要不符
- **THEN** 脚本 SHALL 以非零状态退出，Release 保持草稿，MUST NOT 出现可见的半成品 Release

#### Scenario: 发布成功
- **WHEN** 三个资产全部通过校验
- **THEN** Release SHALL 以预发布形态可见，三个资产的下载 URL 与清单中的直链一致
