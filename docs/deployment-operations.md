# 部署与恢复

## 测试和启动

使用 Node.js 22.13 或更新版本。在仓库根目录运行全仓测试和版本校验。需要校验宿主面板时，将 `AURABOT_PLUGIN_DIR` 指向 Aurabot 1.2.1 插件目录，其中应包含 `client/client.js`。

```bash
AURABOT_PLUGIN_DIR=/path/to/aurabot node --test
node scripts/check-versions.mjs
```

由模块的 `module.json` 提供版本。更新版本时同步更新 README 的版本标注。

Python 解释器可在 `ext.kirino-chat.pythonBin` 和 `ext.group-daily.pythonBin` 分别配置，也可通过服务环境的 `AURABOT_PYTHON` 设置共同默认值。留空时依次探测当前用户的 `~/Aurabot/pyenv/bin/python`、`python3` 和 `python`。用自定义 `PYENV_DIR` 安装时，在配置或服务环境中填虚拟环境的解释器路径。配置了明确路径时，启动探测以该解释器为准。

安装依赖见 `requirements.txt`。日报、印象卡和媒体防护各自检测所需依赖。启动失败会记到日志和健康总览。印象卡保留文字回退，媒体防护仍可处理无需 Python 的本地图像编码。部分子系统注册失败时，可从总览的 `systems` 看到出错的模块与信息。

新装示例的群聊推理强度为 `off`，用于缩短日常群聊响应时间并节约开销。私聊为 `high`。模型供应方按支持的档位处理，已有部署可在面板或私有配置中按群覆盖。

### P0-1 让 Aurabot 1.2.1 接受群聊 `off`

Aurabot 1.2.1 会在 `normalizeChatModels()` 中将 `off` 归一化为空值，群聊随后继承全局档。补丁只扩充按聊天选择模型的档位列表。已核对 DSH DeepSeek 适配器声明 `off`，该档在请求里对应 `thinking.type=disabled`。其他供应方仍按宿主能力检测处理。

预计生产配置差异如下，`chatModels.privateDefault.reasoningEffort` 验收值为 `high`。

```diff
 chatModels.groupDefault
-  "reasoningEffort": "high"
+  "reasoningEffort": "off"
```

在生产主机的蓝图检出目录操作。先准备并核验当前数据备份，再备份宿主目标文件。应用和撤回命令可以重复执行。只有操作人员在维护窗口执行以下命令时才会切换生产。

```bash
umask 077
aurabot_host=~/vendor/dsh-aurabot-qq
backup_dir=$(mktemp -d ~/.dsh/backups/kirino-chat-effort.XXXXXXXX)
cp -p "$aurabot_host/src/chat/chat-model.js" "$backup_dir/chat-model.js"
cp ~/.dsh/plugins-data/aurabot/config.json "$backup_dir/config.json"
(cd "$backup_dir" && sha256sum chat-model.js config.json > SHA256SUMS && sha256sum -c SHA256SUMS)
node scripts/patch-aurabot-chat-effort.mjs "$aurabot_host"
node --check "$aurabot_host/src/chat/chat-model.js"
sudo systemctl restart dsh-aurabot

aurabot_api=http://127.0.0.1:16190/aurabot/api
curl -fsS "$aurabot_api/state" | jq -e '.ok and (.config.chatModels.privateDefault.reasoningEffort == "high")'
curl -fsS "$aurabot_api/save" -H 'Content-Type: application/json' \
  --data '{"chatModels":{"groupDefault":{"reasoningEffort":"off"}}}' | jq -e '.ok'
curl -fsS "$aurabot_api/state" | jq -e '.ok and (.config.chatModels.groupDefault.reasoningEffort == "off") and (.config.chatModels.privateDefault.reasoningEffort == "high")'
```

回滚时先通过回环接口恢复群默认 `high`，再撤回宿主补丁并重启。最后用 `/state` 核对群聊和私聊都为 `high`。

```bash
aurabot_host=~/vendor/dsh-aurabot-qq
aurabot_api=http://127.0.0.1:16190/aurabot/api
curl -fsS "$aurabot_api/save" -H 'Content-Type: application/json' \
  --data '{"chatModels":{"groupDefault":{"reasoningEffort":"high"}}}' | jq -e '.ok'
node scripts/patch-aurabot-chat-effort.mjs --revert "$aurabot_host"
sudo systemctl restart dsh-aurabot
curl -fsS "$aurabot_api/state" | jq -e '.ok and (.config.chatModels.groupDefault.reasoningEffort == "high") and (.config.chatModels.privateDefault.reasoningEffort == "high")'
```

## 私聊单次输入状态

`kirino-chat` 5.2 起，插件只发已读回执。Aurabot 1.2.1 的首个输入状态由宿主发送。部署时停写并同时备份宿主的 `src/chat/hub.js`，然后运行 `node scripts/patch-aurabot-typing.mjs <Aurabot插件目录>`。脚本只接受匹配的 1.2.1 代码，保留宿主按字数计算的气泡间隔。回退时恢复同一批备份里的宿主文件和模块，再重启。更新 Aurabot 后重新验证宿主是否单次发送。

真人感报告从回环健康总览读取。早期版本提供周报，P1-13 起默认按北京时间每日刷新。[日报口径与配置](#p1-13-真人感日报与指标)。

## P0-4 群安静、个人偏好和暂停主动搭话

| 命令 | 生效范围 |
| --- | --- |
| `/安静 1h`、`/取消安静` | 本群。暂停普通插话、免 @ 接话和定时搭话，明确 @、引用或呼叫仍走原有回复判定。时长支持分钟和小时，默认 1 小时。 |
| `/别理我`、`/可以理我` | 本人。暂停收到的主动私聊及群内非明确呼叫的接话。明确请求仍可得到文字回复，语音和表情包在此偏好持续期间抑制。 |
| `/别语音`、`/可以语音` | 本人的对话轮次。语音优先用已有字幕，只有语音时回退为文字。 |
| `/别发表情`、`/可以发表情` | 本人的对话轮次。移除表情包，正文照常。 |
| `/停止主动`、`/恢复主动` | 只接受主人账号。暂停或恢复群聊普通插话和当前线上使用的内置主动搭话调度。 |

前三类个人命令的偏好彼此独立。状态保存于 `modules-data/kirino-chat/quiet.json`，试运行模式拒绝写入。`ext.kirino-chat.quietControlsEnabled` 默认为 `true`，用于群安静和个人偏好。主人暂停主动的授权与状态是独立的代码规则。本方案针对对话出站和内置 `speakup`，群日报、视频或贴吧推送、已设置提醒各走现有入口。

上线需一起发布 `quiet-ctl.mjs`、核心 `index.mjs` 和 `module.json`。按发布流程先备份生产数据根及两个宿主文件，校验备份，并将蓝图变更与生产文件三方合并。以下命令由部署人员在维护窗口执行。

```bash
aurabot_host=~/vendor/dsh-aurabot-qq
node scripts/patch-aurabot-quiet.mjs "$aurabot_host"
node --check "$aurabot_host/src/chat/hub.js"
node --check "$aurabot_host/src/modules/speakup/index.js"
sudo systemctl restart dsh-aurabot
curl -fsS http://127.0.0.1:16190/aurabot/api/memory/overview \
  | jq -e '.ok and (.systems["quiet-ctl"].status == "ok")'
```

回滚时先按发布备份恢复这批核心模块文件，再运行 `node scripts/patch-aurabot-quiet.mjs --revert "$aurabot_host"`，重启并核对健康总览。保留 `quiet.json`，便于重新启用时沿用已有偏好。

## P0-5 主人私聊称呼与出站保护

核验通过的主人私聊里，帮了大忙时极少用的「兄贵」改为「老哥」。群聊和其他私聊会改写明确的直接称呼或认亲句，正常的第三人称提及和作品名可以照常使用。补丁无需新增配置或修改宿主。

在蓝图工作区运行以下离线验证。上线前按发布流程停写、备份和校验，再将 `modules/kirino-chat/deai.mjs`、`relationship.mjs`、`module.json` 以及 `personas/kirino-user.md` 与生产文件三方合并。合并时保留生产私有配置、群档位预设和人设占位值。

```bash
node --test modules/kirino-chat/test/deai.test.mjs modules/kirino-chat/test/fidelity.test.mjs
node scripts/check-versions.mjs
```

安装合并后的文件后启动服务并核对健康总览。回滚时在维护窗口停写，从本批经校验的文件备份恢复上述四个文件，再启动服务并运行同样的检查。

```bash
sudo systemctl start dsh-aurabot
curl -fsS http://127.0.0.1:16190/aurabot/api/memory/overview \
  | jq -e '.ok and (.systems.deai.status == "ok") and (.systems.relationship.status == "ok")'
```

## P0-6 深夜三窗口

`ext.kirino-chat.timeWindows` 使用北京时间和左闭右开区间。跨午夜时将起点写在前面，起止相同表示空窗口。

| 键 | 默认窗口 | 作用 |
| --- | --- | --- |
| `quiet` | 23:00–08:00 | 群聊普通插话和免 @ 续聊静默。单群已有 `group.overrides.<gid>.quietHours` 优先生效。缺少新全局键时沿用 `group.quietHours`。 |
| `noDelay` | 00:00–02:00 | 免首条额外打字等待。 |
| `deepSleep` | 02:00–06:00 | 只对原本会回复的消息抽样。跳过的私聊在进入输入状态和发送已读回执之前结束。剩余回复首条额外等 3–8 秒，后续气泡沿用宿主节奏。主人私聊和明确 @ 桐乃的群聊轮次均豁免。 |

`deepSleepBehaviorEnabled` 需要显式设为 `true` 才启用，未配置时沿用旧的免等待行为。`deepSleepSkipChance` 默认 `0.3`，允许设置为 `0` 到 `1`。醒后在同一会话与同一人继续聊天时，首个合适的文字回复可顺带说一句「昨晚睡着了……」。该状态在内存中保留到翌日同一时间，并在确认回复后清除。

上线前停写并校验数据快照，另行备份 `src/host.js`、`src/chat/hub.js` 和本批模块文件。三方合并 `kirino-chat` 的本批改动及上述配置键，保留当期单群配置。先应用 P0-4 的宿主补丁，再在蓝图工作区执行以下命令。

```bash
aurabot_host=~/vendor/dsh-aurabot-qq
node scripts/patch-aurabot-time-windows.mjs "$aurabot_host"
node --check "$aurabot_host/src/host.js"
node --check "$aurabot_host/src/chat/hub.js"
sudo systemctl start dsh-aurabot
aurabot_api=http://127.0.0.1:16190/aurabot/api
curl -fsS "$aurabot_api/memory/overview" | jq -e '.ok and (.systems["time-windows"].status == "ok")'
curl -fsS "$aurabot_api/ext/kirino-chat/time-windows/status" | jq -e '.ok and .deepSleepBehaviorEnabled and (.deepSleepSkipChance == 0.3)'
```

需要快速恢复旧的夜间回复策略时，将 `deepSleepBehaviorEnabled` 设为 `false`。完整回退时停写，运行 `node scripts/patch-aurabot-time-windows.mjs --revert "$aurabot_host"`，从本批备份恢复模块和三个新增配置键的原状态，再启动并核对健康总览。若同时回退 P0-4，先撤回 P0-6。

## 聊天语音片尾留白

聊天语音合成完成后，在发送前用 FFmpeg 在末尾补入约 400 毫秒静音。支持 WAV、MP3 和 Ogg Opus/Vorbis。字幕、翻唱和直接发送的音频文件走各自原有路径。FFmpeg 不可用、格式不支持或处理失败时发送原音频，`/voice-tail/status` 记录处理与回退次数。

`ext.kirino-chat.voiceTailMs` 默认 `400`，范围 `0` 到 `1000` 毫秒，设为 `0` 即关闭。FFmpeg 路径沿用宿主查找逻辑，配置入口是现有的 `bili.ffmpegPath`，也可由服务的 `PATH` 发现。

在维护窗口停写并校验快照，备份 `src/host.js`、`src/chat/hub.js` 和本批核心模块。将 `voice-tail.mjs`、`index.mjs` 和 `module.json` 按本批提交与生产文件三方合并。使用部署账号确认 FFmpeg 可用，再从蓝图工作区执行以下命令。

```bash
aurabot_host=~/vendor/dsh-aurabot-qq
node scripts/patch-aurabot-voice-tail.mjs "$aurabot_host"
node --check "$aurabot_host/src/host.js"
node --check "$aurabot_host/src/chat/hub.js"
sudo systemctl start dsh-aurabot
aurabot_api=http://127.0.0.1:16190/aurabot/api
curl -fsS "$aurabot_api/memory/overview" | jq -e '.ok and (.systems["voice-tail"].status == "ok")'
curl -fsS "$aurabot_api/ext/kirino-chat/voice-tail/status" | jq -e '.ok and (.voiceTailMs == 400)'
```

完整回退时停写，执行 `node scripts/patch-aurabot-voice-tail.mjs --revert "$aurabot_host"`，从本批备份恢复模块文件和配置，再启动并核对健康总览。旧的宿主补丁可以继续保留。

## P0-7 聊天语音频率与内容

`ext.kirino-chat.voiceReplies` 控制角色主动语音提示，各键均可单独覆盖。冷却在提示命中后生效，`dailyMax` 统计北京时间当天的提示次数。群聊按群独立累计，主人私聊用自己的计数。将对应 `dailyMax` 设为 `0` 可暂停该类主动提示。

| 范围 | `normalChance` | `highEmotionChance` | `cooldownSec` | `dailyMax` |
| --- | --- | --- | --- | --- |
| `private` 主人私聊 | 0.20 | 0.40 | 120 | 10 |
| `group` 单个群聊 | 0.10 | 0.20 | 240 | 5 |

所有对话语音在合成前检查朗读正文，包含明确索要和宿主自动转换的情况。只放行可识别的情绪短句，最多 15 字。数字、链接、专名和无法确认的文本均转文字。有中文字幕时优先保留字幕，字幕独立于朗读字数。称呼诱导仍按原有防护处理。

上线前停写并校验快照及本批文件备份。三方合并 `modules/kirino-chat/` 的 `voice-replies.mjs`、`circadian.mjs`、`deai.mjs`、`index.mjs`、`module.json`，以及 `personas/kirino-user.md` 的语音段。保留生产现有私有音源、账号和群设置。应用本批模块后启动服务并检查状态。

```bash
sudo systemctl start dsh-aurabot
aurabot_api=http://127.0.0.1:16190/aurabot/api
curl -fsS "$aurabot_api/memory/overview" | jq -e '.ok and (.systems["voice-replies"].status == "ok")'
curl -fsS "$aurabot_api/ext/kirino-chat/voice-replies/status" | jq -e '.ok and (.maxSpokenChars == 15) and (.private.dailyMax == 10) and (.group.dailyMax == 5)'
```

回滚时停写，从本批备份恢复模块、人设语音段和 `voiceReplies` 配置，再启动并检查健康总览。需要保留片尾留白时应使用已包含 `voice-tail` 的上一批文件备份。

## P0-8 群黑话学习、保留与审批

学习程序按群读取成员发言。`slang-blocklist.json` 同时过滤来源、候选词及释义。机器人发言与已遗忘的流水会跳过。候选词须在同群的合格发言中出现。配置位于 `ext.kirino-chat`。

| 配置 | 默认值 | 行为 |
| --- | --- | --- |
| `slangTTL.decayDays` | 30 | 最后使用时间达到阈值后，召回排在仍活跃的词之后。 |
| `slangTTL.expireDays` | 60 | 达到阈值后停止召回，每 12 小时整理时从 `group-slang.json` 移除。待审词使用同一时限。 |
| `slangRequireOwnerApproval` | `false` | 开启后，新词须通过主人审批。目前在待审里的词继续等待审批。 |

旧词条的 `lastUsedAt` 在首次加载时写为迁移时间。以后从同群真人聊天记录更新最后使用时间。整理先核对近三份日流水中的用词，再清理到期词条。

| 群内命令 | 权限和行为 |
| --- | --- |
| `/记忆 别学这个` | 引用本人在本群发的文字消息。同群学习会跳过这条来源及其中已匹配的词，拒学状态保存摘要。 |
| `/记忆 黑话待审` | 主人查看当前群待审词，结果私发。 |
| `/记忆 通过黑话 <词>`、`/记忆 拒绝黑话 <词>` | 主人审批当前群待审词。拒绝会阻止该词进入下一批学习。 |

上线前停写并校验快照，确认其中含 `modules-data/kirino-chat/group-slang.json`。将 `expression-learner.mjs`、`slang-blocklist.json`、`memory-ctl.mjs`、`index.mjs` 和 `module.json` 与部署文件三方合并。通过健康总览及语词状态接口核对注册与默认阈值。

```bash
sudo systemctl start dsh-aurabot
aurabot_api=http://127.0.0.1:16190/aurabot/api
curl -fsS "$aurabot_api/memory/overview" | jq -e '.ok and (.systems["expression-learner"].status == "ok")'
curl -fsS "$aurabot_api/ext/kirino-chat/expr/status" | jq -e '.ok and (.decayDays == 30) and (.expireDays == 60)'
```

完整回退时停写并另存当前黑话状态，再从本批快照恢复 `group-slang.json`、模块与本批配置。保留当前副本供核对升级后收到的拒学和审批记录，再启动服务并复查总览。

## P1-1 单条消息的处罚归口

按原始会话、发言人和消息编号识别事件，五分钟内重复投递只处理一次。群聊合并回复时读取原始发言人的事件。任何一条消息只执行其最高优先级的动作。

| 优先级 | 事件 | 写入方 |
| --- | --- | --- |
| 1 | 骚扰 | 冷战。印象分状态只读取骚扰次数。 |
| 2 | 冷战期间向桐乃定向道歉 | 冷战，提前解除。 |
| 3 | 逼二选一、当众羞辱作品 | 长期边界。 |
| 4 | 普通踩雷 | 当前会话发言人的三轴情绪。 |
| 5 | 刷屏、深夜连扰、重复问题、催回复、实质帮助、认真道歉、夸到点上 | 印象分。语气可读取修复结果。 |

`ext.kirino-chat.interactionRoutingEnabled` 默认为 `true`。设为 `false` 后重新加载模块或重启，可恢复旧判定。`/interaction-events/status` 返回当次运行的事件计数。

上线前停写并校验快照。将 `interaction-events.mjs`、`bond.mjs`、`cold-war.mjs`、`emotion.mjs`、`impression.mjs`、`relationship.mjs`、`index.mjs` 和 `module.json` 与生产模块三方合并。应用后启动服务并检查。

```bash
sudo systemctl start dsh-aurabot
aurabot_api=http://127.0.0.1:16190/aurabot/api
curl -fsS "$aurabot_api/memory/overview" | jq -e '.ok and (.systems["interaction-events"].status == "ok") and (.systems["interaction-observer"].status == "ok")'
curl -fsS "$aurabot_api/ext/kirino-chat/interaction-events/status" | jq -e '.ok and (.handled | type == "object")'
```

完整回退时停写，从本批备份恢复模块文件和本批配置，再启动并核对总览。新写入的情绪时间和修复时间使用兼容字段，回退时保留备份以便复核。

## P1-2 跨群冷战阶梯

同一账号在任意已允许的群内，十分钟内两次命中骚扰才触发冷战。当天第一档 5 分钟，第二档 30 分钟，第三档到北京时间零点。每次进入时只在触发群发一条说明。到期或接受定向道歉后解除，再次达到触发条件才升档。已触发的档位保留到次日。普通私聊继续按已有回复规则处理。

主人的两分钟例外要求这次触发所用的两次命中都明确指向桐乃。直接 @ 或核验为桐乃在同一群发出的引用消息可以命中例外，带有他人 @、引用核验失败和目标不明按普通阶梯。例外照常累计当日档位。

配置位于 `ext.kirino-chat`，默认 `coldWarLadderEnabled: true`。`coldWar` 下的 `strikeWindowSec`、`firstSec`、`secondSec`、`ownerSec` 默认分别为 `600`、`300`、`1800`、`120`。关闭 `coldWarLadderEnabled` 后按原单群冷战判定。

沿用 `modules-data/kirino-chat/cold-war-flags.json`，原有标记继续可读。首次命中后增加持久化的阶梯状态，重启可恢复。状态接口对账号和有记录的群使用摘要标识。`/impression/status` 只读取各档数量和近期触发摘要。

上线前停写，校验含 `cold-war-flags.json` 的数据快照。三方合并 `cold-war.mjs`、`impression.mjs`、`index.mjs`、`module.json` 与本批配置。应用后启动服务，核对回环状态。

```bash
sudo systemctl start dsh-aurabot
aurabot_api=http://127.0.0.1:16190/aurabot/api
curl -fsS "$aurabot_api/ext/kirino-chat/cold-war/status" | jq -e '.ok and .shared and (.settings.firstSec == 300) and (.settings.secondSec == 1800)'
curl -fsS "$aurabot_api/ext/kirino-chat/impression/status" | jq -e '.ok and (.coldWarEscalations.levels | type == "object")'
```

完整回退时停写，从本批备份恢复模块文件和本批配置，再启动并验证状态。原标记之外的阶梯字段随数据备份保留。

## P1-3 印象分与变动审计

每天按北京时间计算。低于 35 的分数每天回升 3 分，最多到 35。35 至 55 保持原分，高于 55 每天下降 3 分，最低到 55。同一人在同一会话、同一天的 30 分钟内第三次问同一个问题才扣分。刷屏需要短时密集发言，并以重复内容或无意义字符为主。低分时，熟络度达到 50 的里世界熟人可以得到简短的嫌弃回应，表世界、拍摄时段和不熟的群友使用礼貌短答。

`ext.kirino-chat.impressionTuningEnabled` 默认为 `true`。将它设为 `false` 后重载配置可恢复旧回归速度、问题窗口、刷屏判定和语气规则。可用同一开关重新启用。已产生的印象分与审计记录继续保留。

`bonds.json` 增加审计字段，旧记录无需迁移。每次实际写入的分数变动各生成一条记录，后台懒计算出的每日回归在下一次写入时记一条。文件最多保存 100 条。`/impression/status` 只读返回最新 30 条，包含时间戳 `at`、事件码 `reason`、前后分数 `before` 和 `after`，以及脱敏的 `scopeRef` 和 `messageRef`。自动回归的 `messageRef` 为 `null`。操作员可在生产本机将 `bonds.json` 内的 `impressionAuditKey` 从十六进制解码为密钥，对 JSON 数组 `["message", scope, String(messageId)]` 计算 HMAC-SHA256，取前 24 个十六进制字符，和原聊天日志在本机比对。缺少消息 ID 时，引用取自 `["text", scope, at, text]`，其中 `text` 为该轮计分使用的文本。审计字段只保存摘要。

上线前按一致性备份步骤停写，校验快照包含现有 `bonds.json`。三方合并 `bond.mjs`、`impression.mjs`、`interaction-events.mjs`、`module.json` 和本批配置。应用后启动并检查回环状态。

```bash
sudo systemctl start dsh-aurabot
aurabot_api=http://127.0.0.1:16190/aurabot/api
curl -fsS "$aurabot_api/memory/overview" | jq -e '.ok and (.systems.impression.status == "ok")'
curl -fsS "$aurabot_api/ext/kirino-chat/impression/status" | jq -e '.ok and (.recentChanges | type == "array") and (.distribution | type == "object")'
```

完整回退时停写，从本批备份恢复三个模块文件、`module.json` 和本批配置，启动后检查健康总览和印象分分布。回滚代码和配置时可沿用现有 `bonds.json`。如需恢复旧分数，另存当前 `bonds.json`，再从同批快照恢复，恢复点后的计分也会一并回退。

## P1-4 关系档位与名单

普通群从 L0 开始，累计 3 次有效互动后进入 L1。熟人群普通成员从 L1 起，获准的老成员从 L2 起。按群成员分别累计有效互动。L1 升 L2 要跨至少 3 个北京时间日期，并有一次用户主动开题。在满足这两项后，当前聊到宅话题或已满 8 次有效互动即可升档。开题以用户发来的独立消息为准，群里需明确喊到桐乃。引用回复、机器人主动搭话、同一对象收到确认回复后 6 分钟内的接话不算开题。

每满 30 天无有效互动降一档。重新互动时从降到的档位续算天数、开题和轮数。表世界群优先，最高 L1。L3 只来自核验后的主人私聊。已有 `relations.json` 保留旧字段。未列为老成员的旧档案按累计轮数从 L0 或 L1 接入，三日期和主动开题从上线后累积。已有踩雷情绪仍由原模块处理。

停写并校验 `relations.json` 快照后，用 `config/relationship-roster.example.json` 在生产数据目录 `modules-data/kirino-chat/` 准备私有名单。从现行生产配置或旧版 `relationship.mjs` 的预设抄入已使用的群分类。`oldMembers` 按群填入经确认的老成员。仅配置了熟人群时，该群成员从 L1 起。名单由模块加载时读取，启动日志打印本次启动的脱敏群和老成员标识。

`ext.kirino-chat.relationshipRosterFile` 默认 `relationship-roster.json`，填写模块数据目录中的 JSON 文件名。文件中的 `familiarGroups` 优先于配置，省略时沿用 `ext.kirino-chat.familiarGroups`。`surfaceGroups` 合并文件与现有配置，任一处标为表世界都生效。名单和 `ownerQQ` 使用现行私有数据和配置维护。

将 `relationship.mjs`、`module.json` 和本批配置与生产三方合并。启动后核对健康总览和脱敏名单，确认两种群分类符合预期。

```bash
sudo systemctl start dsh-aurabot
aurabot_api=http://127.0.0.1:16190/aurabot/api
curl -fsS "$aurabot_api/memory/overview" | jq -e '.ok and (.systems.relationship.status == "ok")'
curl -fsS "$aurabot_api/ext/kirino-chat/relations" | jq -e '.ok and (.trackedUsers | type == "number")'
```

`ext.kirino-chat.relationshipProgressionEnabled` 默认为 `true`。设为 `false` 并重载可恢复旧的升档和熟人群起步规则。完整回退时停写，恢复本批模块文件、配置和原私有群预设，启动后复查两项接口。代码回退可保留升级后的 `relations.json`。

## P1-5 边界与情绪

明确羞辱和强迫二选一属于长期边界。普通作品口味冲突按同一会话和成员保留 14 天，新的冲突从本次重新计时。符合条件的认真道歉会把剩余时间缩短到至多 1 天。旧版长期边界沿用原作用域和记录 ID。过期或解除的边界停止召回，历史条目继续留存。

在核验后的主人私聊使用 `/边界 解除 本私聊 羞辱` 解除本私聊的羞辱边界。目标也支持 `group:<群号>:user:<成员号>` 和 `private:<对方号>`，类型可填 `羞辱`、`二选一` 或 `偏好`。命令结果只在核验后的主人私聊回复。同一作用域出现新的同型事件时，可重新建立边界。

情绪偏离基线的幅度在超过 8 小时没有真实互动后额外减半一次。喜好冲突与羞辱仍遵循单条消息归口。吃醋轴仅在核验后的主人私聊遇到明确比较或冷落时增加，半衰期 6 小时，北京时间每天累计最多加 5 分。一般角色提及和攻略提问不会加分。

`ext.kirino-chat.boundaryEmotionEnabled` 默认 `true`。`ext.kirino-chat.boundaryEmotion` 下可配置 `idleHalfHours`（8）、`preferenceDays`（14）、`apologyDays`（1）、`jealousyHalfHours`（6）、`jealousyDailyGain`（5）。时长参数按整数读取，旧记录使用已经写入的到期时间。

停写后校验含 `relations.json` 和 `memory.sqlite` 的快照。三方合并 `emotion.mjs`、`relationship.mjs`、`interaction-events.mjs`、`module.json` 和本批配置。启动后核对关系和事件归口模块。

```bash
sudo systemctl start dsh-aurabot
aurabot_api=http://127.0.0.1:16190/aurabot/api
curl -fsS "$aurabot_api/memory/overview" | jq -e '.ok and (.systems.relationship.status == "ok")'
curl -fsS "$aurabot_api/ext/kirino-chat/interaction-events/status" | jq -e '.ok and (.handled | type == "object")'
```

将 `boundaryEmotionEnabled` 设为 `false` 并重载可恢复之前的分类与衰减算法。已经写入的到期时间和解除标记仍有效。完整代码回退时停写并恢复本批模块文件和配置，再启动检查。只有需要恢复旧数据状态时才另存当前数据后按快照流程恢复。

## P1-6 体验参数热更新与回滚

管理接口只接受本机回环。变更通过 Aurabot 的配置写入接口保存到 `config.json`，常驻进程即可读取。宿主面板保存也会触发审计。手工编辑磁盘文件的内容在宿主下次加载配置时生效。三个参数组均在 `ext.kirino-chat` 下。

| 配置 | 默认值与适用范围 |
| --- | --- |
| `voiceReplies` | 主人私聊普通 20%、高情绪 40%、冷却 120 秒、每天 10 次。群聊普通 10%、高情绪 20%、冷却 240 秒、每群每天 5 次。计数用于主动语音提示。 |
| `stickerReplies` | 自动附加表情包普通 22%、高情绪 38%、冷却 45 秒，沿用宿主表情总开关。 |
| `impressionDeltas` | `spam` −8、`night` −10、`repeat` −6、`doublesDown` −12、`hurry` −5、`help` +10、`praise` +4、`apology` +8、`normal` +2。原有每日上限、新人折扣和权限限制继续作用。 |

有效值变更写入 `modules-data/kirino-chat/experience-audit.json`，保留最近 100 条，含时间戳、来源、改前值和改后值。应用以审计写入成功为准。审计写失败时继续用上次有效值，状态中的 `pending` 表示宿主配置和生效值不同。审计文件无法读取时，模块使用代码默认值并保留该文件以便恢复。

先用状态接口确认模块路由。标准 Aurabot 1.2.1 在 `/ext/kirino-chat` 下注册，沿用全局短路径的部署用第二个地址。

```bash
aurabot_api=http://127.0.0.1:16190/aurabot/api
aurabot_experience="$aurabot_api/ext/kirino-chat/experience"
if ! curl -fsS "$aurabot_experience/status" | jq -e 'has("current") and has("recentChanges")' >/dev/null; then
  aurabot_experience="$aurabot_api/experience"
fi
curl -fsS "$aurabot_experience/status" | jq -e '.ok and (.pending == false)'
```

按需更新字段。概率为 `0–1`，印象分扣分为 `-20–0`、加分为 `0–20`。`dailyMax` 填非负整数。回滚命令恢复最近一次有效变更的改前值，同时追加审计记录。再次回滚要等下一次有效变更。

```bash
curl -fsS -H 'Content-Type: application/json' -d '{"patch":{"stickerReplies":{"normalChance":0.18}}}' "$aurabot_experience/config" | jq -e '.ok and (.current.stickerReplies.normalChance == 0.18)'
curl -fsS -H 'Content-Type: application/json' -d '{"rollback":true}' "$aurabot_experience/config" | jq -e '.ok and (.recentChanges[0].source == "rollback")'
```

上线前停写并校验快照，备份现有 `config.json` 已登记的体验参数。将本批 `experience-settings.mjs`、`index.mjs`、`bond.mjs`、`impression.mjs`、`circadian.mjs`、`voice-replies.mjs`、`kirino-expressions.mjs` 和 `module.json` 与生产三方合并。启动后确认体验参数状态与预期相符。`experienceSettingsEnabled` 默认 `true`，设为 `false` 并加载后采用原表情包概率和印象分增减值，已有 `voiceReplies` 配置仍生效。完整回退时停写并恢复本批代码与配置，保留审计文件供核对。

## P1-7 装饰总闸与手滑更正

对话出站先校验语音内容，再对语音、表情包和颜文字做一次联合抽签。三个候选的总概率最多 25%，每轮选中一项时只发这一项。`voiceReplies`、`stickerReplies` 和原颜文字配置继续决定各自的候选条件或权重。字幕保留为纯文字。明确索要语音后，宿主在聊天回复中产生的语音也参加总闸，未中签时保留文字或字幕。直接发图和专用工具发送仍走原入口。

`ext.kirino-chat.decorationGateEnabled` 默认开启，设为 `false` 可恢复原装饰选择方式，原语音内容检查仍在。`decorationMaxChance` 默认 `0.25`，可向下调整。`ext.kirino-chat.typoHumanizerEnabled` 默认开启，设为 `false` 可关闭手滑。手滑沿用 3.8% 和单会话 30 分钟冷却，仅考虑单条文字回复和 L1 以上关系。攻略、查数据、严肃内容、已核对 A/B 台词、链接、数字、金额、已识别专名以及群里明确 @ 的轮次均跳过。专名用字符、称呼和预设词规则保守识别。

更正窗口从确认原消息送达后开始。在 3 秒内收到原发言人在同一会话的新消息会取消补发。其他群成员或其他会话的消息不会取消。状态接口 `/typo/status` 返回触发、取消和更正计数。群聊需有可信的发言人与 @ 元数据才允许手滑。阶段 B 的安静和深夜补丁已提供所需元数据，本批沿用它们。

上线前停写并校验快照。三方合并 `outbound-mode.mjs`、`typo-humanizer.mjs`、`kirino-expressions.mjs`、`voice-replies.mjs`、`index.mjs`、`module.json` 和本批配置。启动后确认关系模块、装饰和手滑模块都已注册。使用测试会话验收语音中签和回落文字，以及更正取消。完整回退时停写并恢复本批代码与配置，再启动复核。

## P1-8 出站模式和文字气泡

回复清洗、文字气泡和手滑共用模式判定。日常 `daily` 沿用去 AI 味和短句规则。表世界保留自然标点，里世界和主人私聊可用空格断句。日常陌生和 L0–L1 合并为一条文字，已核验熟人最多两条短文字，两条之间随机等待 0.8–2 秒。攻略和查数据 `guide`、严肃 `serious` 走完整文字，保留 Markdown 标记、表格、代码和自然标点。QQ 收到的是原格式文字，是否渲染 Markdown 取决于客户端。

`ext.kirino-chat.outboundModesEnabled` 默认开启。`dailyBubbleDelayMs` 默认 `[800, 2000]`，可在这个范围内收窄。宿主补丁替换两条日常文字之间的原等待，第一条依然遵循已有时段策略。启用攻略和严肃模式后，宿主以完整文字发送内容，引用信息和原有出站安全过滤继续生效。

停写并校验快照，另备份 `src/chat/hub.js`、`src/chat/reply.js` 和生产私有人设。将 `outbound-mode.mjs`、`index.mjs`、`deai.mjs`、`kirino-expressions.mjs`、`typo-humanizer.mjs`、`module.json`、人设及本批配置三方合并。在 Aurabot 1.2.1 完成阶段 B 宿主补丁后应用本批补丁。

```bash
node scripts/patch-aurabot-outbound-mode.mjs "$aurabot_host"
node --check "$aurabot_host/src/chat/hub.js"
node --check "$aurabot_host/src/chat/reply.js"
sudo systemctl start dsh-aurabot
```

在测试会话验证 L0–L1 一条、熟人两条及实际间隔，并发送包含表格、加粗、列表和代码的攻略请求。将 `outboundModesEnabled` 设为 `false` 并重载可回退运行时模式。完整回退时先停写，执行 `node scripts/patch-aurabot-outbound-mode.mjs --revert "$aurabot_host"`，恢复模块、人设和本批配置，再启动复核。撤回本批补丁后可按原顺序逆向撤回阶段 B 补丁。

## P1-9 群节奏与自适应合并

免 @ 续聊窗口改为 3 分钟，识别到明显换题即可结束旧续聊，尚未发出的旧续聊也会取消。群内正常对话只在最新一段里有多人发言时允许 QQ 引用。自动引用只在有唯一可确认的发言人时启用。`ext.kirino-chat.groupQuoteWindowSec` 默认 30 秒，用于判断是否多人同时聊天。原有单人续聊上限和普通插话限额仍按生产配置执行。

群消息默认合并 2 秒。同一发言人连续两条相隔不超过 1.5 秒时才延长，整批最多等待 5 秒。合并期间已经通过白名单的同人短句可补入上下文，即使该条消息本身没有触发回复。其他发言人可以进入上下文，原等待期限照常到点。若上一轮仍在生成，宿主按原排队逻辑等待。

每群定时搭话最多 2 次，较低配置继续生效。群活跃时间由白名单内收到的用户群消息更新。定时搭话也不会开启免 @ 续聊窗口。生产阶段 A 记录的配置是 `merge.groupWaitSec: 3`、`merge.groupMaxSec: 8`、`speakUp.groupMaxPerDay: 3`，本批上线时同步为 `2`、`5`、`2`。原有开关、私聊设置及各群覆盖继续按生产配置合并。

停写并校验快照，备份宿主 `src/chat/hub.js`、`src/chat/group-policy.js`、`src/features/companion.js` 和本批配置。三方合并 `behavior.mjs`、`module.json` 与私有配置，从蓝图根目录应用宿主补丁。

```bash
node scripts/patch-aurabot-group-rhythm.mjs "$aurabot_host"
node --check "$aurabot_host/src/chat/hub.js"
node --check "$aurabot_host/src/chat/group-policy.js"
node --check "$aurabot_host/src/features/companion.js"
sudo systemctl start dsh-aurabot
```

用 `/behavior/status` 检查 `followupWindowMs` 为 `180000`，并在获准测试群确认单人不引用、多人引用、换题收住和拆条等待。生产端到端延迟须待上线后采样。`ext.kirino-chat.groupRhythmEnabled` 默认开启。将其设为 `false` 并重载会恢复旧行为，并继续读取当时的宿主配置。完整回退时停写，用 `node scripts/patch-aurabot-group-rhythm.mjs --revert "$aurabot_host"` 撤回补丁，恢复本批模块与原配置，再启动复核。

## P1-10 私聊推理档路由

启用后，私聊日常请求 `medium`，人生咨询、情绪冲突、攻略和严肃求助请求 `high`。意图由本地规则判断，使用当轮合并的来信和已有语音转写。系统提示、引文与历史正文不参与判断。同一私聊的短追问默认在 10 分钟内最多延续 3 轮，高档话题可重新开启窗口。换题、超时和新会话会重新判断。

在 `ext.kirino-chat` 合并 `privateReasoningEnabled: true`。省略开关或设为 `false` 时沿用 Aurabot 原有选档。`privateReasoningFollowupMinutes` 默认 10，可设为 1–30。`privateReasoningFollowupTurns` 默认 3，可设为 0–5，设为 0 会关闭短追问续用。已明确给某个私聊指定推理档的配置优先，模型和提供方仍由现有配置选择。生成中的私聊插话保留当前档位，主动搭话和群聊仍按宿主配置选档。

停写并校验快照，备份宿主的 `src/chat/hub.js`、`src/host.js`、模块与生产配置，再三方合并本批改动。阶段 B 和 P1-8、P1-9 的补丁应用后，从蓝图根目录执行：

```bash
node scripts/patch-aurabot-private-reasoning.mjs "$aurabot_host"
node --check "$aurabot_host/src/chat/hub.js"
node --check "$aurabot_host/src/host.js"
sudo systemctl start dsh-aurabot
```

在健康总览核对 `private-reasoning` 注册成功，用获准测试会话核对日常闲聊、复杂话题、短追问和换题的实际模型请求。宿主使用模型能力元数据解析请求档位。模型未列出所请求的档位时使用其支持的默认档，模型没有推理能力元数据且宿主支持查询时省略推理档参数。生产模型的实际生效档位以部署后检查为准。

将开关设为 `false` 并重载配置可关闭路由。完整回退时停写，执行 `node scripts/patch-aurabot-private-reasoning.mjs --revert "$aurabot_host"`，恢复本批模块与配置，再启动复核。

## P1-11 主人群内节奏对齐

启用 `ext.kirino-chat.groupPacingEnabled` 后，宿主群聊提示统一引用本群公开关系档位。低印象分的短答策略对群成员统一适用。群聊首条打字等待使用同一套字数、时段和群活跃规则，语音及表情继续走每群共同的配置和冷却。私聊身份、工具权限和明确 @ 的深睡豁免沿用现有规则。

停写并校验快照，备份 Aurabot 的 `src/chat/hub.js`、`kirino-chat` 与 `memory` 模块、生产人设和配置。合并本批改动并保留生产的人设占位值，再将 `groupPacingEnabled` 设为 `true`。在前序宿主补丁之后执行：

```bash
node scripts/patch-aurabot-group-pacing.mjs "$aurabot_host"
node --check "$aurabot_host/src/chat/hub.js"
sudo systemctl start dsh-aurabot
curl -fsS "$aurabot_api/memory/overview" | jq '{system: .systems["group-pacing"], groupPacing}'
```

总览中的 `groupPacing` 只统计归属明确、经 QQ 确认送达的单人群聊回复。首响从合并轮次的第一条触发消息起算，到第一条正式回复收到网关确认为止。字数按实际发送的文字段计数，去掉空白。表情按实际发送的表情包、QQ 表情和识别到的 Emoji、颜文字及网聊符号计一次，语音按实际送达的语音段计一次。未确认、试运行、主动搭话和归属不明的轮次排除。持久化只保存最近七个北京时间自然日的聚合计数。

每组满 30 轮后才对比。四项差异分别以普通群友均值或发生率为基准，目标均为 ≤20%。两组均为零视为相同，只有主人侧发生时标为超出目标，百分比留空。离线回归可验证规则和统计口径。生产端到端差异需待上线后收集样本，回复主题和群活跃度会影响观测结果。

省略开关或设为 `false` 时关闭群聊节奏对齐逻辑和采样。完整回退时先停写，再执行 `node scripts/patch-aurabot-group-pacing.mjs --revert "$aurabot_host"`，恢复本批模块、人设与配置，随后启动复核。

## P1-12 群成员建档、隐私和续话止损

`profileLearningV2Enabled` 省略或设为 `false` 时保持旧路径。上线前停写并校验数据快照。备份 `kirino-chat`、`memory`、Aurabot 的 `src/chat/hub.js`、`src/modules/memory/index.js`、`src/features/memory.js` 及生产配置。按生产配置三方合并，从蓝图根目录运行：

```bash
node scripts/patch-aurabot-profile-memory.mjs "$aurabot_host"
node --check "$aurabot_host/src/chat/hub.js"
node --check "$aurabot_host/src/modules/memory/index.js"
node --check "$aurabot_host/src/features/memory.js"
node scripts/migrate-profile-facts.mjs "$profiles_file"
node scripts/migrate-profile-facts.mjs --write "$profiles_file"
```

`profiles_file` 指向现有 `modules-data/kirino-chat/profiles.json`。新安装尚未产生该文件时跳过迁移。补丁与迁移均可重复执行。保存配置中的 `ext.kirino-chat.profileLearningV2Enabled: true`，启动服务后在回环 `/memory/scopes` 验证 `profiles.nativePrivacyReady`。就绪后，夜间任务自动处理白名单群，建档期间保持静默。用已授权测试群核对入档和本人退出结果。

完整回退时先停写，再运行 `node scripts/patch-aurabot-profile-memory.mjs --revert "$aurabot_host"`，恢复本批模块和配置。保留现有退出记录。旧宿主无法执行新的退出闸门，若已有成员退出，回退期间应暂停自动记忆整理，直至恢复新版过滤。

## P1-13 真人感日报与指标

启用 `ext.kirino-chat.fidelityDailyEnabled` 后，真人感报告按北京时间每天生成一次，默认开启。群活跃度和复读等聊天统计回看最近七天。出站清洗计数按北京时间分日保存，接口汇总最近七个自然日。印象分每分钟对比昨日最后一次快照，今昨两天各至少 20 份本群成员档案、厌烦与回避合计增加至少 5 份且占比上升至少 15 个百分点时，写一条运维告警。同一北京时间日期最多告警一次。`fidelityImpressionDrift` 可调整这三个阈值。

| 总览字段 | 口径 |
| --- | --- |
| `fidelity.instantLongByMode` | 日常与严肃分开，攻略排除。工作日 08:00–12:00 及配置的深睡窗内，两秒内收到首条 QQ 确认且实际发送的文字超过 40 字。群聊主体不明确时排除。新流水记录实际模式和时间，历史流水按文本分类和原流水时间估算。 |
| `fidelity.groupActivity` | 每群挑选互不重叠的样本，比较 QQ 确认发言前后各 5 分钟的群友发言数。未收齐前后窗口的样本留待下一次报告。 |
| `fidelity.repetition` | 实际完整送达的群聊回复按群计数。重复率为首次之后的出现次数除以总出现次数。同一回复里重复出现的同一句或同一梗只计一次。梗匹配使用本群可用的黑话词库。 |
| `fidelity.outboundCleaning` | 去 AI 味文本清洗的触发轮次占比，以及清洗后疑似丢失数字、否定、链接、代码或大幅缩短的占比。后者分母为发生清洗的轮次，用规则估计。身份和安全守卫的处理及语音字幕改写不计入这组口径。 |
| `fidelity.groupPacing` 和 `fidelity.vectorFallback` | 沿用群内主人和群友节奏差及记忆召回指标。向量降级率使用原有失败和超时的词面降级次数及可用检索轮次，阈值仍为 0.60。 |

日报和指标文件只有汇总数据。宿主补丁在现有流水中追加 QQ 确认时间、发送字数和回复模式等元数据。告警记录在服务日志。

上线前停写并校验快照，备份两个模块、配置和宿主 `src/chat/hub.js`。合并本批文件后应用补丁，再启动服务。在回环健康总览读取 `fidelity`，用测试群验证送达和模拟回复的采样区别。

```bash
node scripts/patch-aurabot-fidelity-audit.mjs "$aurabot_host"
node --check "$aurabot_host/src/chat/hub.js"
curl -fsS "$aurabot_api/memory/overview" | jq '.fidelity'
```

将 `fidelityDailyEnabled` 设为 `false` 可切回周报。完整回退时停写，再运行 `node scripts/patch-aurabot-fidelity-audit.mjs --revert "$aurabot_host"`，恢复本批模块与配置后重启。

## 一致性备份

在维护窗口用有权操作 systemd 服务的部署账号运行。先准备一个数据目录之外、仅运维人员可访问的目标目录。脚本短暂停止写入服务，复制同一时点的数据库与模块数据，在复制完成后恢复原先运行的服务，再验证 SQLite 和生成压缩包。

```bash
mkdir -p -m 700 "$HOME/aurabot-backups"
node scripts/snapshot-data.mjs --service dsh-aurabot \
  --output "$HOME/aurabot-backups/aurabot-$(date +%Y%m%d-%H%M%S).tar.gz"
```

脚本默认读取 `AURABOT_DATA_DIR` 或 `${DSH_HOME:-$HOME/.dsh}/plugins-data/aurabot`，也可用 `--data-dir` 指定。已暂停所有写入进程的副本用 `--offline`。同一数据目录若还有其他写入进程，备份窗口内一并停写。快照覆盖整个 `modules-data/`、`memory.sqlite`、存在的 WAL/SHM 与宿主的 JSON 回退文件。正常退出可能已经完成 WAL 检查点。快照存有私密数据，文件权限为 `0600`。

先在临时目录解包并核对 `SHA256SUMS`。在解包目录运行 `sha256sum -c SHA256SUMS`，macOS 也可用 `shasum -a 256 -c SHA256SUMS`。有 SQLite 文件时再跑 `sqlite3 memory.sqlite 'PRAGMA integrity_check;'`，期望得到 `ok`。正式恢复前停写并备份目标目录，移走原有的 `memory.sqlite`、`memory.sqlite-wal`、`memory.sqlite-shm`、`memories.json`、`memory-json-fallback.json` 与 `modules-data/`，再从快照恢复同名文件和目录。按部署账号恢复所有权，启动后检查健康总览。

## NapCat 回退

1. 在独立目录放置 `config/docker-compose.napcat.example.yml`。准备 `napcat/config` 和 `napcat/qq`，使部署账号与镜像的 `NAPCAT_UID`、`NAPCAT_GID` 对应。生产部署可通过 `NAPCAT_IMAGE` 指定已验证的镜像标签或摘要。
2. 先执行 `docker compose -f docker-compose.napcat.example.yml config --quiet`。维护窗口内用同一 Compose 文件执行 `up -d`，并通过 SSH 隧道打开回环 `6099` 上的 `/webui`。正式用同一 QQ 登录前，先暂停 Aurabot 的出站和看门狗定时器，并停止原 SnowLuma 容器。保留其会话卷和配置副本。
3. 扫码登录测试账号或待切换的 QQ。在 WebUI 创建 OneBot v11 正向 WebSocket 服务端 `0.0.0.0:3001`（API 和事件），以及 HTTP 服务端 `0.0.0.0:3000`，为两者设置访问令牌。Compose 将它们发布到宿主回环的 `26301` 和 `26300`。
4. 在私有 Aurabot 配置中保留 `gateway: "onebot"` 与 `snowluma.autoStart: false`、`snowluma.autoAttach: false`。Aurabot 1.2.1 沿用 `snowluma` 配置对象作为通用 OneBot 连接参数，将其中的 `wsUrl`、`httpUrl` 和各自令牌更新为 NapCat 的值。把 `ext.kirino-chat.gatewayContainer` 设为 `kirino-napcat`（或 Compose 配置的容器名），并设 `onebotStandardOnly: true`。
5. 先运行 `node scripts/kirino-watchdog.mjs --probe-only`，确认 `upstreamOk: true`，然后启动或重启 Aurabot，在测试私聊和白名单测试群各验证一来一回，核对 320 字记忆打包和群隔离。标准模式暂停贴表情、输入状态、历史补漏、历史表情包导入、精华和主动戳一戳等扩展动作。基础收发、引用和已有群记忆继续走 OneBot 标准动作。确认后恢复看门狗定时器。
6. 回切时暂停 Aurabot 和看门狗定时器，关闭 NapCat 容器，恢复 SnowLuma 配置副本及容器，核对 `gatewayContainer: "kirino-snowluma"` 和原先的扩展开关，再重复探活和测试收发。

## 回环健康总览

```bash
curl -fsS http://127.0.0.1:16190/aurabot/api/memory/overview
curl -fsS http://127.0.0.1:16190/aurabot/api/memory/scopes
```

端点接受本机直连或 SSH 隧道，要求回环主机名，拒绝转发头。总览只返回聚合值和注册诊断。原作用域路由继续返回单个作用域计数。

下面是隔离宿主注入天气模块导入错误后的实际字段节选。

```json
{
  "ok": false,
  "systems": {
    "weather-chiba": { "status": "failed", "error": "fixture optional import failure" },
    "memory-pack": { "status": "ok" },
    "deai": { "status": "ok" }
  },
  "facts": {},
  "legacy": { "inMain": 0, "ok": true, "archived": 0, "lastArchivedAt": null },
  "nightly": { "successfulGroups": null, "failedGroups": null, "pendingPriority": 0 },
  "recall": { "vectorHitRate": 0, "lexicalFallbackRate": 0, "averageInjectedCharacters": 0 }
}
```

- 向量命中率按存在可用向量检索路径的轮次计算，命中要求至少一条相似度达 0.60 的事实实际入包。超时和失败后采用词面匹配，计入降级率。忙碌与跳过单独计数。平均字数仅统计实际注入的记忆块，含标题和换行。召回统计随模块重载重置。
- 夜间提炼按北京时间统计有合格成员的群。任一成员提炼失败，则该群该次为失败，重试会更新结果。旁路日志 `profile-pii-audit.jsonl` 计数并保留规则类别、所在字段和长度档位。候选正文、引用、群号和账号均不写入旁路。
- `legacy.inMain` 统计主库的 legacy 事实，包含已失效和拒记的记录。保留足够年龄证据的旧记录在满 90 天后归档至 `modules-data/memory/legacy-memory-archive.json`。日记、事件及已明确归属的群和私聊记录保持原有生命周期。归档写入成功后才从主库移除，归档同一记录 ID 可重试。
- 日报将分析得到的群氛围放在原群档案的 `vibeDraft`，同时记录来源日期。原有的 `vibe`、`rules` 和群成员档案仍按现有方式读写。

## 7.1.0 重连补漏

通过回环管理端访问 `/aurabot/api/ext/kirino-chat/catchup/run`。只读预览用 GET 加 `?dry=1`，查看 candidateChats 和 candidateMsgs。执行需要 POST 且会产生真实回复，须获得发消息授权。旧的无参数 GET 不再触发执行。请求需本机地址与本地 Host，拒绝转发头和跨源请求。聊天内手动命令仅接受核验主人私聊。

补漏按会话和消息去重，群间错峰。发送明确失败可在下轮重试，未知回执保留至回溯窗结束，避免反复发送。检查 `/aurabot/api/ext/kirino-chat/catchup/status` 中的 pendingCount。先在隔离副本验证宿主的发送返回值。辅助模型余额不足时暂停 30 分钟，恢复期单请求探测。
