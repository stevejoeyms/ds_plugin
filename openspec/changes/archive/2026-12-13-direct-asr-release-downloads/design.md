# Design — direct-asr-release-downloads

## 资产清单（唯一真相）

`asr-assets.js` 导出冻结的 `TRUSTED_ASR_ASSETS`：每个文件 `{ size, sha256, url }`。校验只信这份清单——
下载来源可以换，字节的 SHA-256 不能变。

| 文件 | 字节数 | 来源 |
|---|---|---|
| `model.int8.onnx` | 239,233,841 | Release / ModelScope / HF |
| `tokens.txt` | 315,894 | Release / ModelScope / HF |
| `sherpa-onnx-offline.exe` | 16,198,656 | Release 直链（旧：tar.bz2 归档内成员） |
| 合计 | 255,748,391（≈ 243.9 MiB） | |

## 决策

| 决策 | 选择 | 理由 |
|---|---|---|
| 托管形态 | GitHub Release（预发布） | 仓库已有 Release 承载 `install.ps1` 依赖的 `/releases/latest`；预发布不会改变 latest 指向 |
| CLI 分发 | 直接上传 exe | 省掉约 180 MB 归档开销与解压步骤；`asset.exe.url` 存在时走直链，否则回到归档 + 解压（兼容旧清单） |
| 来源顺序 | 镜像 → Release → ModelScope → HF | 用户自建镜像优先；Release 是本环境的可达源；两个模型站兜底 |
| 镜像对 CLI 的处理 | ModelScope 镜像不提供 exe，跳过 | 该镜像只托管模型文件 |
| 完整性 | 大小 + SHA-256，落位前校验 | 防止半截文件 / 被替换的文件被标记为就绪 |
| 进度口径 | 总量 = 模型 + 词表 + CLI（或归档） | 下载条与按钮上的大小一致，不再写「~230 MB」的估值 |
| 凭据 | 子进程 `git credential fill`（stdin 协议/主机），内存持有 | 不进命令行参数、日志、环境快照或任何文件 |

## 发布流程（`scripts/publish-asr-assets.mjs`）

1. 读取 `--src` 目录下的三个文件，逐一比对清单的大小与 SHA-256，不一致立即退出。
2. `git credential fill` 取 token；列出生成中的草稿 Release（按 tag 找不到草稿，必须走列表接口）。
3. 逐个上传（流式，`duplex: 'half'`），每个资产上传后按 API 返回的 size / digest 复核。
4. 全部通过后 `PATCH draft:false, prerelease:true`。任何一步失败都停留在草稿，**不会出现半公开的 Release**。

## 兼容性

- `systemCapturePolicy` 等设置不受影响；已就绪的安装不重新下载。
- 旧的归档形态清单（`archive` + `member`）仍被 `local-asr.js` 支持，并有单测。
