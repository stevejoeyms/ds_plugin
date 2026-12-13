# settings-page — 设置页信息密度

## Purpose
定义会议助手设置页的信息密度、轻量导航样式、本机转写模型卡片状态反馈、高级项折叠以及静默无感操作契约。

## Requirements

### Requirement: 设置页信息密度
设置页每页 SHALL 只保留标题与可操作项，MUST NOT 在标题下显示解释性副标题；
左侧导航 SHALL 为轻量列表（选中项浅底色 + 加粗），MUST NOT 把每一项渲染成独立卡片。

#### Scenario: 打开设置页
- **WHEN** 用户进入任意一个设置页
- **THEN** 页面顶部 SHALL 只有该页标题与「保存设置」，下方直接是可操作内容

### Requirement: 本机转写模型卡片
「转写与模型」页的本机转写部分 SHALL 由卡片自身承载完整状态反馈（未准备 / 下载中 / 已就绪 / 失败），用户主动取消下载 SHALL 保持安静且不按故障处理；卡片状态变化已明确可见时 SHALL NOT 额外发送成功或取消 Toast。

#### Scenario: 取消模型下载保持安静
- **WHEN** 用户点击「取消」中止本机模型下载
- **THEN** 卡片 SHALL 回到未准备或已取消态，MUST NOT 弹出错误或取消 Toast

#### Scenario: 已就绪时不打扰
- **WHEN** 本机转写模型已就绪
- **THEN** 卡片 SHALL 只显示一行就绪状态与「更多」，MUST NOT 显示下载或重新下载按钮

#### Scenario: 未准备时显示真实大小
- **WHEN** 模型未下载且 `totalBytes` 为 255,748,391
- **THEN** 按钮 SHALL 显示「下载模型（约 244 MB）」，MUST NOT 显示估值「~230 MB」

#### Scenario: 下载中
- **WHEN** 下载进行到 37%
- **THEN** 卡片 SHALL 显示进度条与「正在下载 37%」，并提供「取消」
