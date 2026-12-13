# settings-page — 规格增量（simplify-meeting-ui）

## ADDED Requirements

### Requirement: 设置页信息密度
设置页每页 SHALL 只保留标题与可操作项，MUST NOT 在标题下显示解释性副标题；
左侧导航 SHALL 为轻量列表（选中项浅底色 + 加粗），MUST NOT 把每一项渲染成独立卡片。

#### Scenario: 打开设置页
- **WHEN** 用户进入任意一个设置页
- **THEN** 页面顶部 SHALL 只有该页标题与「保存设置」，下方直接是可操作内容

### Requirement: 本机转写模型卡片
「转写与模型」页的本机转写部分 SHALL 按状态最小化呈现：

| 状态 | 呈现 |
|---|---|
| 未准备 | 一个主按钮「下载模型（约 N MB）」，N 取自 `status.totalBytes` |
| 下载 / 解压中 | 进度条 + 一行文字 + 「取消」 |
| 已就绪 | 一行「本机转写已就绪」，无按钮 |
| 失败 / 取消 | 「重试下载」+ 失败原因 |

「重新下载」「自定义模型镜像 URL」「本地模型路径导入」SHALL 收进「更多」折叠区，默认收起。

#### Scenario: 已就绪时不打扰
- **WHEN** 本机转写模型已就绪
- **THEN** 卡片 SHALL 只显示一行就绪状态与「更多」，MUST NOT 显示下载或重新下载按钮

#### Scenario: 未准备时显示真实大小
- **WHEN** 模型未下载且 `totalBytes` 为 255,748,391
- **THEN** 按钮 SHALL 显示「下载模型（约 244 MB）」，MUST NOT 显示估值「~230 MB」

#### Scenario: 下载中
- **WHEN** 下载进行到 37%
- **THEN** 卡片 SHALL 显示进度条与「正在下载 37%」，并提供「取消」
