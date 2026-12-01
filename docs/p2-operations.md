# P2 验收与上线

## 角色日程与措辞

`ext.kirino-chat.sceneClockEnabled` 默认关闭。开启后，角色的八个时段、千叶天气、假日和场景过渡按东京时间计算。群静默、深睡回复等待、手账、语音计数和运维统计按北京时间。东京日期先进入次日时，读取角色当日计划或使用当天的备用场景。兼容同日且符合学校日历的旧计划。

假日数据来自日本内阁府 2026-12-01 版国民祝日表，收录 2026–2027 年。学校原型无确定校历，长假附近和超过数据范围的工作日使用中性日程。角色日程明确包含上课、训练或回家时，用 `sceneTransitionMinutes` 控制切换前后的提示窗口，默认 20 分钟。[日本内阁府祝日数据](https://www8.cao.go.jp/chosei/shukujitsu/syukujitsu.csv)

`ext.kirino-chat.microBehaviorEnabled` 默认关闭。开启后只在熟人或核验主人私聊中对命中情景加入短提示。按群、成员和行为分别冷却，`microBehaviorCooldownMinutes` 默认为 30，提示统计只有行为编号。关系存量规则继续按 30 天降一档。降档投影在读时计算，重新互动后用新日期和轮数积累。定时搭话和其他成员的消息不会续期，踩雷形成的短轮次限制单独计算。

`ext.kirino-chat.canonQuoteLimitsEnabled` 默认关闭。启用前先在宿主运行 `node scripts/patch-aurabot-canon-delivery.mjs "$aurabot_host"`，用 `--revert` 撤回。开启后，7 天内已引用的 A/B 级原句改为转述，3 次后本群全部改为转述，可通过 `canonQuoteLimits.dedupeDays` 和 `canonQuoteLimits.weeklyMax` 调整。只在 QQ 确认实际文字送达后计数，覆盖只送达部分气泡的情况。记录仅含原句编号、作用域和时间。

既有 `/aurabot/api/ext/kirino-chat/expr/status` 的每群 `ttl` 提供活跃、降权、已到期未清理和有效待审计数。默认满 30 天降权，满 60 天停止召回。整理后已清除的词条不计入到期存量。

## 私聊自拍验收

新版仅接受核验主人私聊，`ext.kirino-chat.selfieEnabled` 设为 `false` 可关停生成。固定生成尺寸为 896×1152，继续向私有适配器传 `forceKirinoSelfie`。配置 `ext.kirino-chat.selfieReferenceVersion` 后，在本机核对该标签和对应参考图，预览记录留有适配器摘要、输出摘要和构图规格。现有生产适配器未暴露 seed 调节。

生产验收使用经授权的正脸、侧脸及不同光线样本，分别检查脸型、发色和双发夹。当前只完成模拟网关及合成缓冲区回归。QQ 通过后在主人私聊查看含 AI 生成标识的预览，需要收录时发送 `/自拍 收录 <编号>`。暂存和收录均在私有模块数据目录，无公开链接。

## 健康、真人感和人工复核

以下接口沿用 Aurabot 管理端的回环限制。健康和真人感可分别读取，原总览调用继续兼容。

```sh
curl -fsS http://127.0.0.1:16190/aurabot/api/memory/runtime
curl -fsS http://127.0.0.1:16190/aurabot/api/memory/fidelity
```

真人感从最近七天的自动报告读取采样期、群活跃度、复读及清洗指标。用 `scripts/review-fidelity.mjs sample` 从授权样本的简表按日常和严肃分层抽取最多 20 条。输入为 `{day, samples: [{id, mode, flagged}]}`。编号使用本机生成的匿名十六进制标识，`mode` 取 `daily` 或 `serious`，`flagged` 是自动规则对该条的标记。在本机核对语义是否被清洗改变、语气是否贴合角色，追加布尔字段 `damaged` 和 `inCharacter`。用 `report` 子命令生成仅含计数的汇总，经复核后保存为生产模块数据目录下的 `memory/fidelity-manual.json`。真实样本原文保留在经授权的审阅环境。

## 发布漂移自检

上线前从已审批的私有候选配置、模块和补丁文件捕获基线。将清单留在生产私有备份目录。上线后从回环状态接口读实际加载版本与有效配置，并对照已应用的宿主文件。

```sh
node scripts/check-release-drift.mjs capture \
  --data-dir "$candidate" --host-dir "$patched_host" --manifest "$private_manifest" \
  --files src/chat/hub.js --files src/host.js \
  --fields chatModels.groupDefault.reasoningEffort --fields group.overrides
node scripts/check-release-drift.mjs check \
  --data-dir "$aurabot_data" --host-dir "$aurabot_host" --manifest "$private_manifest"
```

正式发布把实际改动的宿主路径及需验收的配置键全部加入清单。已批准的群覆写算入基线。检查只报告模块名、相对路径、配置键和状态。上线前停写、备份与恢复流程沿用原部署文档。[生产部署](deployment-operations.md)
