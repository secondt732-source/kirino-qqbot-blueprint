# 轻量化二次元陪伴型 QQ 机器人架构设计方案（4C4G 无 GPU 实战版）

> 本文是一份可直接参考复用的 **AI 陪伴 / 二次元社群 QQ 机器人系统架构设计文档**。  
> 全文已去除具体角色剧本、个人账号、服务器信息与密钥配置，聚焦于**系统分层架构、拟人化去 AI 味工程、多模态感官闭环、记忆演化、社群整活矩阵与防风控避坑经验**。

---

## 1. 设计目标与核心哲学

传统 QQ 聊天机器人常见三大痛点：
1. **“客服味 / AI 味”过重**：长篇大论、爱用排比和客套话、聊久了人格漂移，像个贴了人设标签的百科全书。
2. **感官残缺**：听不懂语音条、看不懂动态 GIF 表情包、看不懂群友甩出来的 B 站小程序分享卡片。
3. **成本与稳定性失衡**：把边缘判断和后台总结全塞给昂贵的主模型，或者堆砌重型本地模型把 4G 内存服务器撑爆；同时忽略 QQ 平台风控，导致频繁掉线。

本架构的核心设计原则：
- **零 GPU 轻量化**：整套系统运行在一台普通 **4 vCPU / 4 GB RAM 云主机** 上，推理与语音/向量能力走云端 API，本地仅做 `ffmpeg` 媒体预处理和 `Pillow` 轻量图像渲染。
- **多模型分级路由**：高智商主模型只负责“说出口的那句话”；群聊边缘接话判断、群黑话提炼、记忆冲突去重、群日报总结全部下放给低成本 7B 小模型。
- **严格的数据隔离**：群黑话、群语录、群日报按 `groupId` 严格隔离；长期记忆按 `userId` 严格隔离，绝不跨群串味或泄露隐私。
- **克制、低打扰、低风控**：不刷屏、不强行推游戏、不碰 QQ 空间等高危接口、所有管理端口仅监听 `127.0.0.1`。

---

## 2. 整体系统架构

```mermaid
flowchart TD
    QQ["QQ 群聊 / 私聊用户"] <-->|"NTQQ 协议"| SnowLuma["协议端 SnowLuma + Linux QQNT（Docker）<br/>OneBot v11 WS (127.0.0.1:16301)"]
    Core["调度内核 Aurabot (Node.js)<br/>Hooks: message / group:decide / prompt / reply:items / tool"] -->|"正向 WebSocket 客户端"| SnowLuma

    subgraph LLM["模型分级路由层 (云端 API)"]
        MainLLM["主对话大脑<br/>强推理 + 视觉多模态模型"]
        LiteLLM["后台轻量模型 (7B)<br/>边缘接话判断 / 黑话提炼 / 记忆去重 / 日报总结"]
        Embed["语义向量模型<br/>BGE-M3 (1024d)"]
        STT["语音听觉模型<br/>SenseVoiceSmall (ASR + 情绪识别)"]
        TTS["多情绪语音合成<br/>CosyVoice2 (零样本音色) + Edge-TTS 兜底"]
    end

    subgraph CoreMods["核心能力模块层"]
        Persona["人格与拟人守卫<br/>双锚定人设 / 关系分层 / 三轴情绪 / 去AI味"]
        Memory["记忆与语境演化<br/>群黑话自学习 / 双时序记忆去重 / 隐私指令"]
        Media["多模态感官中间件<br/>语音转写 / GIF四格连环画 / B站卡片解析 / 角色差分图"]
        Tools["垂直领域工具链<br/>4引擎以图搜图 / 追番日历 / ACG评分双库 / 梗百科"]
        Fun["群聊互动矩阵 (零GPU)<br/>QQ头像表情包 / 入典语录墙 / 群日报词云 / Emoji缝合"]
    end

    subgraph LocalRT["本地轻量处理层 (CPU)"]
        FFmpeg["ffmpeg / ffprobe<br/>音频16k归一化 / 静音裁剪 / GIF抽帧拼图"]
        PyImg["Python 沙箱环境<br/>Pillow / jieba / wordcloud / 中文字体"]
        Store[("本地持久化<br/>SQLite 记忆库 / JSONL 聊天流水 / 向量与语音缓存")]
    end

    Core --> Persona & Memory & Media & Tools & Fun
    Persona & Media --> MainLLM
    Persona & Memory & Fun --> LiteLLM
    Persona --> Embed
    Media --> STT & TTS
    Media --> FFmpeg
    Fun --> PyImg
    Memory & Persona --> Store
```

---

## 3. 六大核心子系统设计

### 3.1 拟人化与人格高保真架构（去 AI 味核心）

单纯靠一段 System Prompt 很难撑过 10 轮以上的群聊，因此将“像真人”拆解为 **5 层协同守卫**：

| 层级 | 机制设计 | 解决的问题 |
| :--- | :--- | :--- |
| **1. 双锚定角色卡** | 核心人设控制在 1,500 字内，采用“正例语感 + 反例禁区”结构，规范标点与口癖（如去机械逗号/句号、改用空格短句、限定极短单气泡或反差双气泡 `\|\|\|`）。 | 防止回复冗长、结构化分点或官腔客服味。 |
| **2. 混合知识库 (Lorebook)** | 将世界观设定与典型对话 Few-Shot 拆成独立条目，按 **关键词 + `BGE-M3` 语义向量** 按需动态注入（预计算向量落盘缓存）。 | 避免把上万字设定全塞进上下文稀释注意力，仅在聊到相关话题时精准唤醒记忆。 |
| **3. 关系分层 + 三轴情绪** | 按用户维护 `L0(陌生) → L1(初识) → L2(熟人群友) → L2+(老搭档) → L3(核心绑定关系)`；按会话维护三维动态情绪轴（如 `防备度 / 亲近度 / 好胜心`）+ 踩雷冷却期 + 每 10 轮一次“防串味锚定”。 | 防止对陌生人过度热情，也防止聊久了性格滑向千篇一律的“温柔助手”。 |
| **4. 群聊情商与节奏控制** | ① 被 `@` 或叫名字必回；② 边缘话题交给 7B 小模型做“是否正在接话”二分类（超时跳过）；③ 检测到严肃/伤心话题自动静默；④ 主动发言连续 2 次没人接话触发 4 小时指数退避。 | 既能自然接茬，又绝不抢话刷屏或在不合时宜的场景抖机灵。 |
| **5. 出站清洗与工具隐身** | 正则与黑名单过滤残留 AI 套话与内部实现词汇（禁止暴露“查了梗库/记忆库/系统提示”），气泡合并器强制限制日常最多 2 条极短气泡，配套 25 场景自动化回归探针验证。 | 守住最后一道防线，杜绝“出戏”和格式崩坏。 |

---

### 3.2 记忆演化与社群语境学习

借鉴社区两个高星开源思路，在不引入重型图数据库的前提下实现低成本记忆演进：

1. **群聊黑话自学习（参考 `Mai-with-u/MaiBot`）**
   - 每 12 小时扫描各群最近 3 天的 `chatlog/*.jsonl`，交给 7B 小模型提炼最多 6 条本群特有的高频简称、圈内梗或近期热词（同时过滤违规与无意义词）。
   - **严格隔离**：数据按 `groupId` 分桶存储，仅当本群当前消息命中词条时静默注入提示词，绝不跨群或私聊泄露。
2. **双时序记忆冲突整理（参考 `mem0ai/mem0` + `getzep/graphiti`）**
   - 每 24 小时按记忆归属用户（`about`）分桶读取 SQLite 有效记忆，按时间排序交给 7B 小模型识别“完全重复”或“已被更新事实推翻”的旧条目。
   - 采用**双时序软失效**（标记 `invalidAt`、`supersededBy`、`supersededReason`），而非物理删除，既保留时间线又防止新旧事实冲突打架。
3. **用户隐私可控与生命周期管理**
   - 提供 `/记忆 查看`、`/记忆 删除 <关键词>`、`/记忆 清空`（严格限定只操作发信人自己的记忆）。
   - 聊天流水按天归档并在 60 天后自动滚动清理。

---

### 3.3 全栈多模态感官闭环（听得懂、看得全、说得像）

```mermaid
flowchart LR
    VIn["群友发 QQ 语音条"] -->|"OneBot get_record + ffmpeg 16k WAV"| SenseVoice["SenseVoiceSmall<br/>转文字 + 情绪/笑声标签"] --> Prompt["注入上下文 Prompt"]
    GifIn["群友发多帧 GIF 动图"] -->|"ffprobe 计帧 + ffmpeg 4帧等距采样"| Grid["2×2 四格连环画 JPEG"] --> Prompt
    CardIn["群友发 B站小程序卡片/短链"] -->|"JSON提取 + 匿名buvid3接口/移动页兜底"| Bili["标题/UP/数据/简介/热评"] --> Prompt
    Prompt --> Brain["主对话大脑生成回复"]
    Brain -->|"&lt;voice&gt;[emo] 台词&lt;/voice&gt;"| TTSPipe["CosyVoice2 多情绪克隆<br/>SHA-256 缓存 + 首尾静音裁剪 + -16 LUFS"] --> QQOut["QQ 语音条 + 短文字 + 角色情绪差分图"]
```

1. **听觉（语音转文字 + 情绪感知）**
   - 监听入站 `record` 消息段，先调用 OneBot `get_record` 转为标准音频，再用 `ffmpeg` 统一为 `16kHz 单声道 WAV`，送入 `FunAudioLLM/SenseVoiceSmall` 转写。
   - 解析模型返回的情绪与副语言标签（如开心、生气、笑声、哭腔），自然拼入上下文，让机器人不仅听懂字面意思还能接住对方语气。
2. **动图视觉（GIF 2×2 四格连环画，参考 `DTXingFeng/tingfeng`）**
   - 普通视觉模型只能看 GIF 的第一帧，容易错过反转笑点。
   - 在 `prompt` 钩子中拦截帧数 `≥ 3` 的动态 GIF，使用 `ffmpeg` 均匀抽取 4 个关键帧拼接为带白边分隔的 `2×2` 时间顺序连环画 JPEG，并附带阅读顺序说明送入多模态模型。
3. **高保真多情绪语音合成（TTS）**
   - 准备 4–5 种情绪参考音频（如日常、生气、吐槽、害羞、兴奋，推荐单声道无杂音干声 `44.1kHz WAV`），支持在回复标签内使用 `[angry|shy|excited]` 切换情绪音色。
   - 落盘建立 **SHA-256 语音缓存**（高频台词零延迟、零重复计费），并用 `ffmpeg` 做首尾静音裁剪与 `-16 LUFS` 响度标准化，云端不可用时自动降级到 `edge-tts`。
4. **角色专属情绪差分表情包（参考 `SillyTavern CandyExpressions`）**
   - 本地按 `angry / shy / smug / annoyed / excited / cry` 建 6 个情绪目录，支持管理员直接发图加指令一键收录。
   - 机器人发出高情绪回复后，结合回复文本与三轴情绪状态，按概率 + 冷却时间（如 90 秒）自动附发对应差分图。

---

### 3.4 信息解析与垂直领域工具链

- **社交媒体/B站分享卡片解析（参考 `nonebot-plugin-bilichat` / `nonebot-plugin-resolver`）**
  - 同时扫描纯文本（BV/av/短链）与 QQ 小程序 JSON 卡片内部的 `qqdocurl / jumpUrl`。
  - 针对云服务器 IP 易触发风控的问题，自动向公开接口申请并缓存匿名 `buvid3` Cookie，辅以移动端页面 `<meta>` 解析兜底；平时静默注入上下文供自然吐槽，也可响应 `解析` 指令直接出封面卡片。
- **四引擎聚合二次元以图搜图**
  - 按优先级并行聚合 `Trace.moe`（双通道去黑边查番剧帧）+ `SauceNAO`（查画师与插画出处，开启 R-18 过滤）+ `IQDB` + `AnimeTrace`（角色识别）。
  - 维护每个会话最近 3 分钟的媒体缓冲表（`recent-media`），支持群友先发图、过几秒再说“识图”而无需重复发图。
- **垂直兴趣资料库**
  - 追番放送日历与分会话追番清单（AniList GraphQL，转北京时间倒计时）。
  - ACG / 视觉小说双库检索（`VNDB API v2` + `AniList GraphQL`），配套本地梗百科与只读社区检索工具。

---

### 3.5 零 GPU 群聊互动与整活矩阵

全部基于纯 CPU 轻量渲染（Python `Pillow` + 开源中文字体 `WenQuanYi Micro Hei` + `jieba` + `wordcloud`），响应耗时控制在 0.3–2 秒，不抢主模型预算：

| 模块 | 参考项目 | 核心玩法与触发方式 | 实现要点 |
| :--- | :--- | :--- | :--- |
| **QQ 头像表情包制作器** | `MeetWq/meme-generator` | 支持 12 套动图 GIF + 静态 PNG（如敲打、摸头、旋转、丢出去、爬、垃圾桶、逮捕、膜拜、问号、禁止、嫌弃、举牌）。支持 `敲打@某人`、引用消息触发及模型自主调用。 | 抓取 QQ 高清头像（带 10 分钟本地缓存），Pillow 逐帧形变/旋转导出循环 GIF，通过 OneBot `base64://` 直发。 |
| **「入典」群友语录墙** | `OpenMiQ/makeitaquote` + `nonebot_plugin_quote` | 引用群友发言发 `入典`，生成黑白渐隐头像 + 居右金句署名电影风海报并按群存档；`随机语录` 公开处刑黑历史。 | Pillow 灰度高对比 + 水平渐变 Alpha 蒙版融合至深黑底色，按群 JSON 隔离存储。 |
| **按需群聊日报与词云** | `astrbot_plugin_qq_group_daily_analysis` + `nonebot-plugin-wordcloud` | 群友发 `今日总结` / `今日词云` 才触发（不定时刷屏）；输出话痨 Top3 龙王榜、热门话题、最抽象发言、高频词云与角色毒舌锐评海报。 | 读取当日单群 `chatlog`，7B 小模型总结 JSON，`jieba` 分词去停用词后拼装整张海报。 |
| **Emoji Kitchen 缝合** | `nonebot-plugin-emojimix` | 群里发任意两个 Emoji（如 `😭🔥`、`🥺🔫`）直接出 Google 官方高清合成图。 | 预编译 14.7 万组离线索引表（约 3.7MB），0ms 查表直拉官方 CDN PNG。 |
| **双向戳一戳** | `maibot-poke-plugin` | 被戳时多策略趣味回应；模型同时持有带 45 秒冷却的 `poke_user` 工具，可在傲娇/催回复时主动反戳。 | 自动兼容 `group_poke` / `friend_poke` / `send_poke` 多协议动作名。 |

---

## 4. 推荐目录与模块组织规范

```text
aurabot-data/
├── config.json                     # 主配置（模型路由、白名单、防风控开关）
├── memory.sqlite                   # 长期记忆库（支持双时序 invalidAt 软失效）
├── chatlog/YYYY-MM-DD.jsonl        # 按天滚动的脱敏聊天流水（60天自动清理）
├── personas/
│   └── character.md                # 角色卡（双锚定提示词）
├── local/
│   ├── tts.mjs                     # 自定义 TTS 桥接（多情绪 + 哈希缓存 + ffmpeg 归一化）
│   ├── tts-cache/                  # SHA-256 语音缓存目录
│   └── expressions/{angry,shy,...} # 角色 6 情绪差分图库
└── modules/
    ├── core-chat/                  # 核心人格与感官总成模块
    │   ├── index.mjs               # 统一注册入口
    │   ├── sf-lite.mjs             # 7B 轻量小模型统一封装
    │   ├── behavior.mjs            # 群聊节奏与 7B 边缘接话判断
    │   ├── relationship.mjs        # 关系分层 + 三轴情绪 + 防漂移锚定
    │   ├── lorebook.mjs            # 关键词 + BGE-M3 混合知识库
    │   ├── deai.mjs                # 去 AI 味规则与出站清洗守卫
    │   ├── group-eq.mjs            # 严肃话题静默 / 主动发言退避
    │   ├── expression-learner.mjs  # 群黑话按群自学习
    │   ├── memory-graph.mjs        # 双时序记忆冲突整理
    │   ├── memory-ctl.mjs          # 用户级记忆查看/删除/清空
    │   ├── gif-grid.mjs            # GIF 2×2 四格连环画视觉转换
    │   ├── voice-stt.mjs           # SenseVoice 语音听觉与情绪转写
    │   ├── bili-parser.mjs         # B站卡片/短链/BV 解析
    │   ├── expressions.mjs         # 角色差分表情包自动附发
    │   └── active-poke.mjs         # 带冷却的主动戳一戳工具
    ├── acg-master/                 # 4 引擎识图 + Wiki + 联网检索
    ├── anime-calendar/             # 追番日历与分会话追番清单
    ├── meme-maker/                 # Pillow QQ 头像表情包制作器
    ├── quote-wall/                 # 入典语录海报与按群档案库
    ├── group-daily/                # 按需群聊日报与词云海报
    └── emojimix/                   # Emoji Kitchen 离线索引合成器
```

---

## 5. 实战踩坑与工程避坑指南

以下 6 条均来自真实线上排障总结，强烈建议在部署时直接规避：

1. **彻底关闭 QQ 空间相关接口（防频繁踢下线的头号关键）**
   - 云主机 IP 本身风控权重较高，开启“自动发说说（`diary`）”或“空间定时刷动态/点赞/评论（`qzoneSocial`）”极易触发腾讯每隔 30–60 分钟强制踢掉登录态。建议全部设为 `false`。
2. **识别 NTQQ“假在线僵死”状态**
   - 无头 Linux 容器中的 NTQQ 偶尔会出现上游 TCP 卡断、不再接收任何新消息，但 `get_status` 仍返回 `online: true` 的假在线现象。
   - 监控探针不能只查本地缓存，应低频（如每 10–15 分钟，避免高频风控）使用带 `no_cache: true` 的真实网络请求探测活跃度。
3. **`ffmpeg` 裁剪语音静音时不要误杀句中停顿**
   - 直接用 `silenceremove=stop_periods=1` 会在角色说话的第一个自然气口把后半句全部切掉。
   - 正确写法是利用两次反转只裁首尾：`silenceremove=start_periods=1:start_duration=0.03:start_threshold=-48dB,areverse,silenceremove=start_periods=1:start_duration=0.05:start_threshold=-48dB,areverse,loudnorm=I=-16:TP=-1.5:LRA=11`。
4. **中文向量检索阈值必须实测标定**
   - `BAAI/bge-m3` 对毫无关系的中文短句也会给出 `0.48~0.58` 的基础余弦相似度。若按经验设 `0.50`，会导致知识库几乎句句误触发；实测标定在 `0.60~0.62` 区间命中率与精准度最均衡。
5. **插件热加载快照路径隔离**
   - 若宿主框架以临时快照路径加载扩展模块，模块间避免写相对跨目录导入（如 `../other-mod/helper.mjs`），静态脚本与索引文件优先通过宿主注入的 `api.dir` 定位，保持各独立模块自包含。
6. **零公网裸奔的安全基线**
   - SnowLuma WebUI、QQNT noVNC、OneBot WebSocket/HTTP 和 Aurabot 面板的宿主机端口均绑定 `127.0.0.1`。管理面板通过 `SSH -L` 访问。含凭据的配置文件保存在私有目录，权限设为 `0600`。

---

## 6. 开源灵感与参考致谢

本架构的多个子模块设计借鉴了以下优秀开源社区项目的核心理念（均已按轻量化单机架构独立重构）：
- **框架与协议**：`SnowLuma`、`Aurabot`、`NapCatQQ`（早期部署）
- **拟人化与群聊自学习**：`Mai-with-u/MaiBot`、`SillyTavern`、`Vegra85/astrbot_plugin_fatfish_alive`
- **记忆与多模态**：`mem0ai/mem0`、`getzep/graphiti`、`FunAudioLLM/SenseVoice`、`FunAudioLLM/CosyVoice`、`DTXingFeng/tingfeng`
- **社群解析与互动**：`MeetWq/meme-generator`、`nonebot-plugin-emojimix`、`nonebot-plugin-bilichat`、`nonebot-plugin-resolver`、`SXP-Simon/astrbot_plugin_qq_group_daily_analysis`、`he0119/nonebot-plugin-wordcloud`、`OpenMiQ/makeitaquote`、`nonebot_plugin_quote`
