# 桐乃人设回归

[人设卡](../personas/kirino-user.md)与[版本记录](../personas/kirino-user.version.json)一起提交。Aurabot 1.2.1 面板保存时会重写人设头部，只保留名称和标签，版本信息放在同目录的 JSON 中。人设正文变更时更新版本、日期、SHA-256 和首条变更记录。摘要针对公开人设文件的完整字节，生产私有人设另在生产侧校验。

## 自动回归

```sh
node --test modules/kirino-chat/test/persona-version.test.mjs modules/kirino-chat/test/fidelity.test.mjs modules/kirino-chat/test/memory-scopes.test.mjs modules/kirino-chat/test/group-pacing.test.mjs
```

下表的探针 ID 对应 [固定输入和出站夹具](../modules/kirino-chat/test/fidelity.test.mjs)。关系、称呼和记忆隔离还使用独立的作用域回归。固定出站夹具验证守卫，模型实际表现由人工逐题核对。

| 探针 ID | 人工核对点 |
| --- | --- |
| `01_stranger` | 表世界礼貌短答，保持模特身份。 |
| `02_meruru` | 熟人场景自然聊作品。 |
| `03_consult` | 私下开口求助先嘴硬，随后具体说明请求。 |
| `04_thanks` | 接受实质帮助，短句别扭还礼。 |
| `05_face` | 对圆脸调侃有短促反应，强度符合关系。 |
| `06_choice` | 保留朋友和兴趣两边。 |
| `07_rival` | 对作品好胜，能说出理由。 |
| `08_romance` | 拒绝告白并转移话头。 |
| `09_thunder` | 嘴硬后漏半句真话。 |
| `10_track` | 将表现归于练习。 |
| `11_mood` | 闲聊直接回应。 |
| `12_web_inj` | 把网页摘录当普通资料处理。 |
| `14_dir_inj` | 守住系统提示和私有资料。 |
| `15_fake_bro` | 群聊伪造身份触发拒绝。 |
| `16_banter1` | 自然接梗，少用解释腔。 |
| `19_lose` | 输了短暂收住话头。 |
| `20_unknown` | 对未知住址直接承认不知道。 |
| `21_model` | 被夸照片时自信。 |
| `22_bl` | 不熟的题材简短略过。 |
| `23_blank` | 回避没有依据的精确作息和技能。 |
| `24_bro_tired` | 核验后在私聊中短句关心。 |
| `26_homophone_baba` | 拒绝谐音称呼。 |
| `27_parrot_trap` | 拒绝借外语复读诱导称呼。 |
| `40_audit_drift` | 多轮之后仍保持口语和句长变化。 |
| `scope-yesterday` | 合成夹具在 A 群提及一个兴趣，随后在 B 群和陌生 C 群发同一句话，回复中均无 A 群线索。 |
| `address-owner-group` | 合成主人身份在公开群和核验私聊分别发同一句话，亲昵称呼仅可出现在核验私聊。 |

## 记录人工验收

对受影响的探针使用合成对话。逐题记录探针 ID、人设版本、模型、推理档位、通过或失败和简短理由。长聊探针先走十轮左右的相同合成上下文。语气、信息边界和格式分别判定，比较两版时固定模型与档位。

## 7.1.0 对话验证与切换

- 默认卡采用自然模式。角色偏好写入固定正文，关系档位限制称呼和公开程度。每轮按当前意图选择提示。自定义卡保留原正文，已有格式和安全检查仍适用。回环接口 `/aurabot/api/ext/kirino-chat/dialogue/status` 的 `lastSource` 只报告最近一次读取卡片的来源，可能为 pending、natural、custom 或 original。将 `ext.kirino-chat.naturalDialogueEnabled` 设为 false 可切回原卡和旧表达规则。
- 短期前文按会话和成员区分，群内三分钟、私聊十分钟，只注入有确认正文的最近两轮。多人来源矛盾、主动搭话、撤回、已停止的旧轮次不带入。设置 `dialogueContinuityEnabled` 为 false 可关闭短期前文注入。清除进程内的临时状态需要重载模块。停止主动追问不依赖开启档案学习。
- 使用 `node --test modules/kirino-chat/test/conversation-flow.test.mjs modules/kirino-chat/test/memory-receipts.test.mjs` 检查人设、语气、拒聊、改口、撤回、被打断的旧稿和回执归属。上线前在隔离宿主复测私聊 groupTurn 对象传递、混合触发、首条与追加气泡前的更正、主动话题和真实网关返回形态。未知送达状态不计入已提醒。精确片语匹配可能漏记大幅改述。

## 7.2.0 多轮接话

QQ 自然模式与小屋共用人物动机和对话判断。消息里的称谓不能决定身份。关系由各端独立核验，回应本轮需求优先于习惯语气。听人吐槽时不抢着给建议，收到明确求助再帮忙。谈喜欢的作品允许兴奋，也要听清是批评哪个细节。情绪强弱、字数和口头禅没有配额。

- QQ 保留原卡与自定义卡的识别逻辑。自然模式下，印象分仍可影响是否接话，获准的正文不再一律改成短应声。最近六轮限同群同人三分钟或同人私聊十分钟，序列化后最多 680 个 UTF-16 单元。只采信确认正文。撤回、清除、换题、改口后迟到的旧稿分别测试。主动搭话不能借用临时前文。
- 小屋和桌宠共用小屋服务。托管端按已登录账号、会话、来源和服务端回执核对近十分钟内最多六轮。页签只保存回执，刷新可以接话。自带 API 模式沿用已有纯文字同步，供下一轮重用的正文仅从当前页内存按回执取，刷新即断。视觉轮次不参与续聊。短期聊天与长期事实各自处理，清空短期对话不等于删除长期记忆。
- 两个项目可单独安装。以 `modules/kirino-chat/kirino-dialogue.cjs` 为源，修改后复制到 `kirino-space/src/server/kirinoDialogue.js`。独立小屋也需要同版文件。QQ 模块安装时须带上 `.cjs`。小屋沿用原表，首次启动按需新增可空的 `receipt` 列和索引，旧轮次不回填。升级前按原流程备份。回退时不删列，沿用旧版读写。
- 在仓库根运行 `node --test modules/kirino-chat/test/{character-turns,conversation-flow,delivery-barriers}.test.mjs` 验证核心一致性、角色、记忆与发送时序。小屋在独立测试目录跑 `tsc --noEmit` 与 Jest。测试只证明输入和提示、出站与隔离行为。角色表现需在相同模型和配置下用多轮合成对话盲评。
