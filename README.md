# Kirino QQ Bot — 高保真二次元拟人陪伴型 QQ 机器人重构蓝图

> **部署技术栈** · SnowLuma + Linux QQNT · DSH + Aurabot · DeepSeek · SiliconFlow · MiniMax Speech-2.8-HD · Typst 0.15
>
> 本仓库为**可直接从零一键重构**的完整脱敏工程蓝图：保留全部生产级模块源码、Typst 杂志排版模板、人设 Prompt、混合模型路由配置与安装脚本；所有服务器 IP、QQ 号、群号、API Key、Cookie、Token 均已脱敏为显式 `<PLACEHOLDER>`。

---

## 1. 系统全景架构

```mermaid
flowchart TB
  QQ["QQ 客户端（群聊 / 私聊）"] <--> SnowLuma["SnowLuma + Linux QQNT (OneBot v11 · 127.0.0.1:16301)"]
  Aurabot["DSH + Aurabot 核心中枢 (127.0.0.1:16190)"] -->|"正向 WebSocket 客户端"| SnowLuma

  subgraph Models["混合模型路由（按场景精细降本增效）"]
    Kimi["SiliconFlow · Kimi-K2.6 (私聊多模态主力)"]
    DS["DeepSeek Official · deepseek-flash (群聊多模态主力)"]
    QwenLite["SiliconFlow · Qwen3-30B-A3B (追问裁判/黑话/日报分析/日程/记忆)"]
    QwenVL["SiliconFlow · Qwen3-VL-30B (表情包识图打标)"]
    BGE["SiliconFlow · BAAI/bge-m3 (记忆向量检索)"]
    ZImg["SiliconFlow · Z-Image-Turbo (AI 生图)"]
    STT["SiliconFlow · SenseVoiceSmall (QQ 语音转文字+情绪)"]
  end

  subgraph Voice["三层高保真语音引擎 (local/tts.mjs v5.1)"]
    MM["主引擎：MiniMax speech-2.8-hd (48kHz 原生干声克隆 + mood联动)"]
    CV["备用1：SiliconFlow CosyVoice2-0.5B (6 情绪零样本)"]
    Edge["备用2：Aurabot 内置 edge-tts"]
    FF["ffmpeg SoXR 24kHz 电平校准 + 微淡入淡出 + SHA-256 缓存"]
    MM --> FF
    CV --> FF
  end

  subgraph Core["15 个精简模块 · 13 个清晰 LLM 工具"]
    KC["kirino-chat v5.4.11 (核心拟人/生活线/好感/防护/重连补漏/体检)"]
    KP["kirino-perception v1.0.0 (图文/链接/GIF/B站/转发/语音转写)"]
    KA["kirino-ambient v1.0.0 (复读/社交雷达/主动戳/BGM)"]
    MEM["memory v1.1.5 (四层作用域存储 + 健康/真人感总览)"]
    GD["group-daily v2.1.0 (SXP-Simon 4分析器 + Typst 杂志日报)"]
    RM["kirino-remind v1.0.0 (自然语言傲娇闹钟 + 哥哥语音提醒)"]
    ACG["acg-master / kirino-play / tieba-reader / meme-wiki"]
    FUN["poke-pro / meme-maker / quote-wall / api-wallet / community-contrib"]
  end

  Aurabot <--> Models
  Aurabot <--> Voice
  Aurabot <--> Core
```

---

## 2. 仓库目录结构

```text
kirino-qqbot-blueprint/
├── README.md                              # 本文档（架构 + 从零重构指南）
├── requirements.txt                       # Python 渲染依赖 (typst 0.15.2 / Pillow / jieba / wordcloud)
├── .gitignore                             # 强防误提交密钥与运行时数据
├── scripts/
│   └── install.sh                         # Ubuntu 一键安装依赖与部署全部模块脚本
├── config/
│   ├── config.example.json                # 完整脱敏 Aurabot 主配置（含分群 overrides、模型路由、防风控开关）
│   ├── cordis.patch.example.yml           # DSH SiliconFlow 提供商与多模态模型注册补丁
│   ├── env.example                        # API Key 环境变量模板
│   ├── dsh-aurabot.service.example        # systemd 守护进程配置
│   ├── docker-compose.snowluma.example.yml # SnowLuma + Linux QQNT（宿主机仅绑定 127.0.0.1）
│   └── docker-compose.napcat.example.yml  # NapCat 网关回退示例
├── local/
│   ├── tts.mjs                            # TTS v5.1（MiniMax 2.8 HD + mood.json 联动 + CosyVoice2 兜底）
│   ├── minimax-tts.example.json           # MiniMax 密钥与音色模板
│   └── siliconflow-tts.example.json       # SiliconFlow 密钥与 CosyVoice2 模板
├── personas/
│   └── kirino-user.md                     # 高坂桐乃高保真人设主 Prompt（脱敏版）
├── tools/
│   └── kirino-panel-launcher.example.sh   # macOS 一键拉起 SSH 隧道 + 真假掉线探测 + 重启脚本模板
└── modules/                               # 全部 15 个生产运行模块完整源码
    ├── kirino-chat/                       # 核心大脑 v5.4.11（48 个子文件 + Typst 印象卡 + 315 颜文字库）
    ├── kirino-perception/                 # 多模态感知桥 v1.0.0（图文/链接/GIF/B站/合并转发/语音转写）
    ├── kirino-ambient/                    # 群聊氛围与整活 v1.0.0（复读/社交雷达/主动戳/BGM）
    ├── memory/                            # 四层作用域记忆替换扩展 v1.1.5（含健康总览与真人感接口）
    ├── group-daily/                       # 杂志级群聊深度日报 v2.1.0（Typst 0.15 + 4 并行 AI 分析器）
    ├── kirino-remind/                     # 傲娇自然语言闹钟 v1.0.0（哥哥私聊附带 MiniMax 日语语音）
    ├── acg-master/                        # BD2/二游 Wiki、萌娘百科、搜图识番、联网搜索
    ├── kirino-play/                       # AniList 追番放送日历与追番清单
    ├── meme-maker/                        # 12 款 QQ 头像表情包生成器
    ├── quote-wall/                        # 「入典」群友语录墙（严格按群隔离）
    ├── poke-pro/                          # 双向戳一戳（已关禁言与原始标签防泄露）
    ├── meme-wiki/                         # 本地 SQLite 梗百科
    ├── tieba-reader/                      # 贴吧只读巡逻与查帖
    ├── api-wallet/                        # API 余额与账单可视化面板（DeepSeek 实时余额 + 硅基/MiniMax 记账）
    └── community-contrib/                 # 桐乃灵魂共创与进化包（方案 A 每次先问后传 + 方案 C 社区进化包同步）
community/
└── community-pack.json                    # 官方审核发布的社区进化包（语感范例 / 防套路 / 人生咨询剧场）
.github/
└── ISSUE_TEMPLATE/community-contrib.yml   # 0 隐私脱敏共创投稿表单
```

---

## 🌸 桐乃灵魂共创计划（方案 A + 方案 C · 默认关闭 · 零隐私）

使用本仓库搭建的每位开发者，都可以在 Web 面板的 **「桐乃共创与进化包」** 标签页中自主决定是否参与共创：

1. **首次询问 + 每次上传前必再询问（绝不偷偷上传）**
   * 首次安装后默认**关闭上传**，系统会在面板顶部及主人私聊礼貌询问一次是否愿意加入共创。
   * 即使选择 **「同意共创（每次上传前先问我）」**，系统也**绝不自动发包上传**：每周仅在本地用轻量模型把群聊片段蒸馏为 3–5 条抽象样本，并通过内置 PII 清洗器强制剔除一切 QQ 号、群号、手机号、邮箱、IP、网址、`@` 昵称与 API Key（**绝不读取私聊正文、哥哥专属记忆或私密手账**）。
   * 每批次整理好后会私聊询问你，你可在 Web 面板**逐条预览、删掉任意一条**，确认无误后再点 **「一键打开 GitHub 投稿」** 提交至本仓库 Issue 审核。
2. **共享什么数据能帮桐乃更像桐乃？**
   * **防占便宜 / 谐音新攻击模式**（一人踩坑，全网免疫）
   * **高保真桐乃神回复语感范例**（剥离人物私事，仅留抽象场景与台词）
   * **OOC / AI 味翻车病例单**（持续迭代防 OOC 护栏）
   * **原著风日常 / 人生咨询新剧本** + **纯数值匿名遥测**
3. **社区进化包自动同步（方案 C）**
   * 无论是否参与投稿，均可免费自动拉取本仓库审核更新的 [`community/community-pack.json`](community/community-pack.json)，让所有人的桐乃持续吸收最新的防套路经验与人生咨询剧场。

---

## 3. 核心能力与模块清单

四层作用域记忆的配置、迁移和验收见[四层作用域记忆](docs/memory-scopes.md)。

### 3.1 `kirino-chat v5.4.11` 核心子系统

| 类别 | 文件 | 核心能力 |
| :--- | :--- | :--- |
| **海马体情景记忆** | `hippocampus.mjs`, `kirino-episodes.json` | 仿 **HippoRAG（2-Hop PPR 实体联想扩散）+ Stanford Generative Agents（重要度/2h 防复读冷却）**：将正作 1–12 卷蒸馏为 **131 段高坂桐乃第一人称自传回忆 + 189 个实体联想图谱**，毫秒级双路联想召回 Top 1–2 段亲身往事；L0/L2/L3 严格隐私隔离 |
| **人格保真与去 AI 味** | `deai.mjs`, `lorebook.mjs`, `kirino-canon-lines.json`, `kirino-expressions.mjs`, `kaomoji-bank.json` | 正作 12 卷原著蒸馏 **21 条精准世界书 + 按来源标注的 A/B/C 语感样本 `bge-m3` 动态 Style RAG**（每轮按需召回 ≤2 条、仅占 ~100 字）；黑名单/Markdown/客服腔/原始标签过滤；真人打字节奏；315 条二次元颜文字 + LRU 防复读；语音自动补发同步情绪中文 |
| **关系与隐性好感** | `relationship.mjs`, `bond.mjs`, `bond_card.typ`, `render_bond_card.py` | L0/L1/L2/L2+/L3 关系分层，三轴情绪分人记录，主人私聊额外保留随时间衰减的兄妹拌嘴情绪；群友熟络度日变化上限 ±8，独立印象分调节回复策略；`我的印象` Typst 印象卡 |
| **动态生活线与天气** | `circadian.mjs`, `weather-chiba.mjs`, `life-memory.mjs` | 每日结合千叶天气与节日生成穿搭及八时段日程。被窝、深睡、上课、训练和拍摄分别调整回复语气。主人私聊的现有主动搭话偶尔续接还没聊完的事。支持 `北京天气` / `千叶天气` 直查 |
| **群聊高拟人互动** | `behavior.mjs`, `group-eq.mjs`, `emoji-react.mjs`, `social-radar.mjs`, `herd-echo.mjs`, `cold-war.mjs`, `typo-humanizer.mjs`, `typing-presence.mjs`, `essence-like.mjs`, `reconnect-catchup.mjs`, `active-poke.mjs` | 5 分钟多轮追问轻量裁判；2 次无人理冷场自动退避 +4h；严肃静默 + 晒卡围观；私聊单次温和「对方正在输入…」+ 自动已读；重连后 12 秒自动检索离线期间漏回的私聊与群内 `@桐乃` 消息并合并补回（支持 `补漏` 手动触发）；QQ 原生贴表情回应；撤回抓包/新人 L0 欢迎/改名察觉；复读机打断施法与 +1；连续低俗骚扰触发 5 分钟单人冷战；3.8% 手滑打错字补改；群精华消息记忆 + `赞我` 资料卡 10 连赞 |
| **多模态与记忆闭环** | `img-bridge.mjs`, `link-reader.mjs`, `forward-reader.mjs`, `gif-grid.mjs`, `voice-stt.mjs`, `bili-parser.mjs`, `media-guard.mjs`, `memory-graph.mjs`, `group-lore.mjs`, `expression-learner.mjs`, `gal-bgm.mjs` | 25 秒“先发图后补文字”视觉桥接；通用网页/GitHub/音乐卡片静默读懂；合并转发完整展开；GIF 四格连环画；QQ 语音转写；B 站卡片匿名解析；全局 PNG base64 防错网关；Mem0+Graphiti 双时间线记忆去重；群聊日报 23:30 自动沉淀 7 天老梗纪事闭环；MaiBot 分群黑话自学习 |

### 3.2 其余 14 个独立扩展模块（总计 13 个清晰 LLM 工具，零重叠）

| 模块 | 版本 | 核心触发 / 工具 | 说明 |
| :--- | :--- | :--- | :--- |
| `kirino-perception` | `1.0.0` | 无工具，纯感知钩子（`/img-bridge/status`, `/link-reader/status`） | 独立多模态感知桥：图文桥接、链接解析、GIF 四格、B 站卡片、合并转发、QQ 语音转写，可独立禁用 |
| `kirino-ambient` | `1.0.0` | 无工具，纯氛围钩子 | 独立群聊氛围模块：复读打断与 +1、撤回/欢迎/改名社交雷达、主动戳、Galgame BGM，可独立禁用 |
| `memory` | `1.1.5` | 四层作用域替换扩展 + `/memory/runtime` / `/memory/fidelity` | 负责四层作用域隔离存储、legacy 归档与运行健康/真人感分离总览 |
| `group-daily` | `2.1.0` | `群聊总结` / `昨日总结` / `今日词云` (`generate_group_daily`) | 仿 `SXP-Simon`：4 个并行 `Qwen3-30B-A3B` 分析器 + `Typst 0.15` 160 PPI 杂志长图，每晚 23:30 自动沉淀至 `chronicle.json` 并推送活跃群 |
| `kirino-remind` | `1.0.0` | 自然语言闹钟 / `我的提醒` (`manage_reminder`) | 支持相对分钟、北京时间绝对时刻与每日循环；哥哥私聊到点附带 MiniMax 2.8 HD 日语语音提醒 |
| `acg-master` | `1.2.0` | `出处` / 搜图 + 3 个高度聚合检索工具 (`search_acg_db`, `web_search`, `search_anime_image_source`) | 5 合 1 聚合 BD2 GameKee、二游 BWiki、萌娘百科、AniList、VNDB + 4 引擎识图 + 联网搜索 |
| `kirino-play` | `1.1.0` | `get_airing_schedule`, `manage_watchlist` | AniList 新番放送日历与分会话追番清单 |
| `tieba-reader` | `1.5.5` | `tieba_search`, `tieba_browse`, `tieba_read` | 贴吧只读巡逻与查帖（无写操作，低风控） |
| `meme-maker` | `1.0.0` | `敲打/摸头/垃圾桶/逮捕 @某人` (`make_avatar_meme`) | 12 款 Pillow QQ 头像表情包模板 |
| `quote-wall` | `1.0.0` | 回复消息发 `入典` / `语录` | Make-it-a-Quote 风格语录海报，严格按群隔离 |
| `poke-pro` | `1.0.0` | 被戳自动反击 | 40% 反戳 / 45% 傲娇短句 / 15% QQ表情（已关禁言与刷屏） |
| `meme-wiki` | `0.2.8` | `search_meme_wiki` + 自动静默上下文注入 | 明确问梗时照常解释。闲聊中以 `unfamiliarMemeChance`（默认 20%）的概率略过陌生梗，遇到 BL 类梗简单带过 |
| `api-wallet` | `1.0.0` | `/余额` / `/余额校准` + 面板账单 | DeepSeek 官方实时余额 + 硅基流动 / MiniMax 本地账本记账与私聊低余额预警 |
| `community-contrib` | `1.0.0` | 面板共创开关 + 24h 社区进化包同步 | 零 PII 本地蒸馏投稿（默认关闭、每次先问）+ 社区进化包自动同步 |

---

## 4. 从零到一重构部署指南（Ubuntu 24.04 / 26.04）

### 第一步：准备基础运行环境
1. 在 **x86_64 Linux** 主机上安装 **Node.js 22+**、**Docker 和 Compose v2**，以及 **DeepSeek Harness (`dsh`) + Aurabot 插件**。
2. 克隆本仓库并执行一键安装脚本（自动装 `ffmpeg`、`fonts-wqy-microhei`、Python 虚拟环境 + `typst 0.15.2` / `wordcloud` / `jieba` / `Pillow` 并部署全部 15 个模块）：
   ```bash
   git clone <YOUR_GITHUB_REPO_URL> kirino-qqbot-blueprint
   cd kirino-qqbot-blueprint
   chmod +x scripts/install.sh
   ./scripts/install.sh
   ```

### 第二步：填入你自己的密钥与 QQ 信息
1. **`~/.dsh/.env`**（权限 `chmod 600`）：填入 `SILICONFLOW_API_KEY` 与 `DEEPSEEK_API_KEY`。
2. **`~/.dsh/plugins-data/aurabot/local/minimax-tts.json`**（`chmod 600`）：填入 MiniMax API Key 与你的高保真克隆 `voiceId`（建议使用无 BGM、原生 48kHz 干声 10–15 秒在 MiniMax 控制台克隆 `speech-2.8-hd`）。
3. **`~/.dsh/plugins-data/aurabot/local/siliconflow-tts.json`**（`chmod 600`）：填入 SiliconFlow API Key（同时驱动 `Qwen3-30B-A3B` 后台分析器、SenseVoiceSmall 语音转写与 CosyVoice2 兜底 TTS）。
4. **`~/.dsh/plugins-data/aurabot/config.json`** 与 **`personas/kirino-user.md`**：全局替换以下占位符：
   - `<YOUR_BOT_QQ>` → 机器人 QQ 号
   - `<YOUR_OWNER_QQ>` → 主人 / 哥哥 QQ 号（唯一 L3 权限）
   - `<GROUP_ID_GAMING>` / `<GROUP_ID_CORE_ACG>` / `<GROUP_ID_MERCH>` / `<GROUP_ID_CASUAL>` / `<GROUP_ID_FRIENDS>` → 你的白名单群号（同样按需更新 `modules/kirino-chat/group-eq.mjs` 与 `relationship.mjs` 中的群号映射）。

### 第三步：启动 SnowLuma 与 Aurabot

1. 在服务器上把 Compose 模板复制到私有目录，并在该目录的 `.env` 中填写 `SNOWLUMA_VNC_PASSWORD`。

   ```bash
   mkdir -p "$HOME/snowluma"
   cp config/docker-compose.snowluma.example.yml "$HOME/snowluma/docker-compose.yml"
   (umask 077; touch "$HOME/snowluma/.env")
   chmod 600 "$HOME/snowluma/.env"
   ```

   填好后启动容器。

   ```bash
   docker compose --env-file "$HOME/snowluma/.env" \
     -f "$HOME/snowluma/docker-compose.yml" up -d
   ```

   Compose 命名卷保存 QQNT 登录态和 SnowLuma 配置。迁移已有实例时需复用对应数据卷。

2. 在本地电脑配置 SSH 主机别名后，运行下面的命令建立管理隧道。将 `your-bot-cloud` 改成自己的别名。

   ```bash
   SSH_CONF="$HOME/.ssh/your_bot_cloud.conf" SSH_HOST=your-bot-cloud \
     ./tools/kirino-panel-launcher.example.sh ensure
   ```

   | 宿主机回环端口 | 容器端口 | 用途 |
   | --- | --- | --- |
   | `15099` | `5099` | SnowLuma WebUI，通过 SSH 隧道访问 |
   | `16081` | `6081` | QQNT noVNC，通过 SSH 隧道扫码登录 |
   | `16301` | `3001` | OneBot v11 正向 WebSocket，Aurabot 在服务器上连接 |
   | `16300` | `3000` | OneBot v11 HTTP API，在服务器上访问 |
   | `16190` | — | Aurabot 面板，通过 SSH 隧道访问 |

3. 在本地打开 `http://127.0.0.1:15099`，首次访问按提示同意 EULA。在 `http://127.0.0.1:16081` 打开 QQNT 桌面，用机器人 QQ 扫码登录。在 SnowLuma 的 OneBot 配置中创建 WebSocket 服务端（容器内 `0.0.0.0:3001`，同时提供 API 和事件）及 HTTP 服务端（容器内 `0.0.0.0:3000`），设置访问令牌并关闭 `#sl` 状态指令。

4. 在服务器的 Aurabot `config.json` 里保留 `gateway: "onebot"`。让 `snowluma.wsUrl` 指向 `ws://127.0.0.1:16301`，让 `snowluma.httpUrl` 指向 `http://127.0.0.1:16300`，并填入各自的 `wsToken` 和 `httpToken`。由 Docker 管理 QQNT，Aurabot 的 `autoStart` 和 `autoAttach` 均设为 `false`。将 `config.json` 的权限设为 `0600`。

5. 在服务器上注册并启动 Aurabot。服务模板使用 `ubuntu` 账号，部署时按需调整用户、工作目录与 `dsh` 路径。

   ```bash
   mkdir -p "$HOME/aurabot-work"
   sudo cp config/dsh-aurabot.service.example /etc/systemd/system/dsh-aurabot.service
   sudo systemctl daemon-reload
   sudo systemctl enable --now dsh-aurabot
   ```

### 第四步：上线健康检查

全仓测试、Python 配置、一致性数据快照、NapCat 回退与统一体检参见 [部署与恢复](docs/deployment-operations.md)。

在本地用相同的 SSH 配置执行面板启动器的 `status`，查看隧道、Aurabot 和 QQ 上游状态。服务器可以用部署账号执行 `node scripts/kirino-watchdog.mjs`，查看真实 NTQQ 探针结果，状态写入 `/tmp/kirino-watchdog-state.json`。该账号需要具备 Docker 权限。

通过回环地址检查 Aurabot 模块。

```bash
curl -s http://127.0.0.1:16190/aurabot/api/ext/kirino-chat/circadian/status
curl -s http://127.0.0.1:16190/aurabot/api/ext/kirino-chat/weather/status
curl -s http://127.0.0.1:16190/aurabot/api/ext/kirino-chat/expressions/status
curl -s http://127.0.0.1:16190/aurabot/api/ext/kirino-chat/bond/smoke
curl -s http://127.0.0.1:16190/aurabot/api/ext/group-daily/smoke
```

---

## 5. 防风控与运维最佳实践
- **全关闭高风险写接口**：QQ 空间发说说/评论/点赞（`diary.enabled = false`、`qzoneSocial.enabled = false`）、B 站写操作（评论/弹幕/点赞全关）、贴吧严格只读。
- `imageGen.ownerOnly` 默认开启，生图和自拍仅限主人。
- SnowLuma WebUI、noVNC、OneBot 和 Aurabot 的宿主机端口均绑定 `127.0.0.1`，管理面板通过 SSH 隧道访问。
- 启动器用 `get_stranger_info(no_cache: true)` 和 `get_friend_list` 探测 QQ。看门狗会启动已停止的 SnowLuma 容器，遇到疑似待扫码或假在线时记录状态。需要恢复登录时，从 noVNC 检查 QQNT，再按需扫码。启动器的 `restart-snowluma` 用于手动重启容器。
- **严格按群隔离**：群聊日报、群老梗纪事、群黑话学习、群语录墙、群友印象卡均按 `group:<groupId>` 物理隔离，杜绝跨群串话。
