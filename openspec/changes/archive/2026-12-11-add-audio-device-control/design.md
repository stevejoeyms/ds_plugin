# Design — add-audio-device-control

## Context
真机取证表明"系统声音收不到"是端点选择问题而非采集故障：两场失败录音 system 轨 packetsObserved=0 且 commEndpointDiffers=true。机器上同时存在 Realtek、ToDesk 虚拟声卡、Jabra 耳机、AMD 显示器音频等多个渲染端点。

## Goals / Non-Goals
- Goals: 用户可在插件内选设备、测电平；错误端点可被自动策略纠正；静音可被主动发现；手记可直接改（含时间戳）
- Non-Goals: 不做按进程隔离采集（WASAPI loopback 是端点级）；不改 ASR/纪要链路；不做 Mac/Linux 采集

## Decisions
1. **设备选择走环境变量而非 argv**：端点 ID 含花括号/点号，argv 转义脆弱；sidecar 契约保持"一个目录一条控制管道"。
2. **解析顺序 pin > auto-comm > console**：显式意图最高；auto-comm 解决最常见的蓝牙耳机场景；console 兜底保证永远能录。
3. **回退而非失败**：指定设备失效时回退默认 + RECORDER_DEVICE_FALLBACK 警告——会议不能因设置过期而录不上。
4. **看门狗以"包计数"而非 RMS 判定**：安静房间的正常端点也交付静音包；只有 0 包才证明端点选错。避免误报。
5. **Probe 复用 Track 打开路径**：测试绿 = 真实录音能听到同一设备；探测不写文件不占锁，宿主层面与录音互斥。
6. **手记时间戳复用 note RPC 的 ts 字段**：服务端已有校验/持久化，客户端只补编辑入口，零协议变更。

## Risks / Trade-offs
- auto-comm 在"通信默认本身就是错误设备"的机器上仍可能录不到 → 手动指定 + 电平测试兜底，UI 明示差异
- 探测打开设备可能与独占模式应用冲突 → 共享模式初始化失败即结构化报错，不影响后续录音
- 20 s 看门狗窗口内的静音无法追回 → 文案明确建议"先结束本场，改好设备后重录"

## Migration Plan
settings 新字段均有默认值，旧文件无需迁移；checkpoint usedFallback 为附加字段；stdout 协议只增不改。发布 0.2.9 tgz，profile pnpm 更新 file: 依赖后重启 DSH 生效。

## Open Questions
- 是否需要"录音中热切换设备"？本期不做（需暂停-重开轨道，风险高），以"结束重录"指引替代。
