# Kirino QQ Bot · 高坂桐乃 QQ 陪伴机器人 + 3D 桐乃小屋 & 双端桌宠

基于 Aurabot 和 OneBot v11 的中文 QQ 机器人，现已合并 **3D 桐乃小屋（Kirino Space）** 与 **Mac / Windows 双端透明穿透桌宠客户端（Kirino Pet）**，实现 QQ 与小屋/桌宠的双向隔离记忆互通。

> **对话 7.2.0** · QQ、小屋和桌宠共用角色与接话逻辑。只把已确认的前文用于短期续聊，能区分夸作品、转述、改口和明确求助。[对话设计与离线验证](docs/persona-regression.md#720-多轮接话)

> ### 📢 更新公告（2026-12-31 · `v7.1.5` + 桐乃小屋 & 桌宠 `v0.1.0`）
> - **一体化合并**：桐乃小屋网页端（`kirino-space/`）与 Mac / Windows 双端桌宠外壳（`kirino-space/kirino-pet/`）已正式合并入本仓库，完整变更见 [CHANGELOG.md](CHANGELOG.md)。
> - **QQ ↔ 桐乃小屋双向记忆桥**：同机回环（`127.0.0.1`）私有通道同步，严格按 QQ 号/作用域隔离（主人私聊仅主人可见，普通群友仅见本人私聊，绝不串台/不泄露第三方群消息）。
> - **透明穿透桌宠 + 置顶/沉底**：支持无边框透明、空白区鼠标穿透、头顶防遮挡漫画气泡、系统托盘与 **窗口置顶 / 普通 / 沉底** 三档层级切换，一键展开 3D 完整房间 v2。
> - **自带 API（BYOK）与手动「看屏幕吐槽」**：支持 DeepSeek / 硅基流动 / 本机 Ollama / OpenAI 兼容接口（云端零模型扣费，Key 仅存本机）；手动「看看我屏幕」强制仅在自带 API 视觉档可用，截图直发用户自配视觉模型、绝不上传小屋服务器。
> - **成品下载**：通用公开版双端桌宠安装包（macOS arm64 DMG + Windows x64 安装包与免安装版，首次启动手填你自建的小屋网址，不含任何私人地址）请前往本仓库 [GitHub Releases](https://github.com/secondt732-source/kirino-qqbot-blueprint/releases) 下载；角色 VRM 模型因作者许可边界不随公开仓分发，见 [VRM 放置说明](kirino-space/public/vrm/README.md)。

**当前版本** · 对话 7.2.0 · 感知 1.2.6 · 日报 2.1.1 · 人设 1.0.8 · 桐乃小屋 & 桌宠 0.1.0

本仓库提供六个 QQ 机器人模块、3D 桐乃小屋与双端桌宠脱敏源码、脱敏人设、配置示例和部署脚本。生产宿主另有定制，部署前请核对 [运行快照](SNAPSHOT.md) 和 [部署与恢复](docs/deployment-operations.md)。私有配置、定制 VRM 模型、聊天记录和运行数据不随仓库分发。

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

  subgraph Core["6 个用户模块"]
    KC["kirino-chat v7.2.0 · 对话与关系"]
    KP["kirino-perception v1.2.6 · 多模态与作品资料"]
    MEM["memory v1.1.6 · 分域记忆与健康总览"]
    GD["group-daily v2.1.1 · 群日报与话题摘要"]
    POKE["poke-pro · 戳一戳"]
    WALLET["api-wallet · 费用面板"]
  end

  Aurabot <--> Models
  Aurabot <--> Voice
  Aurabot <--> Core
```

---

## 2. 仓库目录结构

```text
kirino-qqbot-blueprint/
├── README.md                              # 本文档（更新公告 + 架构 + 从零重构指南）
├── CHANGELOG.md                           # 版本更新日志
├── requirements.txt                       # Python 渲染依赖 (typst 0.15.2 / Pillow / jieba / wordcloud)
├── .gitignore                             # 强防误提交密钥、私有 VRM 与运行时数据
├── kirino-space/                          # 3D 桐乃小屋（房间 v2 / 桌宠模式 / BYOK / QQ 记忆桥）
│   ├── README.md                          # 小屋与桌宠自部署指南
│   ├── .env.example                       # 小屋环境变量模板（脱敏）
│   ├── public/vrm/README.md               # 自备 VRM 1.0 角色模型放置说明
│   ├── src/                               # Next.js + Three.js + three-vrm 源码与记忆桥 API
│   └── kirino-pet/                        # Mac + Windows 双端透明穿透桌宠外壳（Tauri v2，通用版）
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
└── modules/                               # 全部 6 个生产运行模块完整源码
    ├── kirino-chat/                       # 核心大脑 v7.2.0
    ├── kirino-perception/                 # 多模态与公开作品资料
    ├── memory/                            # SQLite 与健康总览
    ├── group-daily/                       # 杂志级群聊深度日报 v2.1.1
    ├── poke-pro/                          # 戳一戳
    └── api-wallet/                        # 费用面板
```

## 3. 对话与模块

### 3.1 核心对话

7.1.0 将本轮表达、引用归属和送达确认分开处理。详见[对话验证与切换](docs/persona-regression.md#710-对话验证与切换)。重连补漏的手动接口已收紧，见[补漏检查](docs/deployment-operations.md#710-重连补漏)。

- **接话** · [短期上下文](modules/kirino-chat/turn-context.mjs) 按会话和发言人保留最近几轮线索。多人同时发言时，避免把不同人的话拼成一个人的经历。
- **语气** · [自然对话](modules/kirino-chat/natural-dialogue.mjs) 用人设正文指纹识别默认卡，保留自定义正文。日常短句可以省略句末句号，解题和正式解释保留必要格式。
- **出站检查** · [回复守卫](modules/kirino-chat/final-reply-guard.mjs) 清理模型误发的草稿和推理标签，单独保护代码块。
- **私聊连续性** · [主动话题](modules/kirino-chat/owner-speakup.mjs) 依赖主人身份和档案学习开关。示例配置默认关闭 `profileLearningV2Enabled`，启用前请阅读 [记忆作用域](docs/memory-scopes.md)。

### 3.2 其余 5 个独立扩展模块

| 模块 | 版本 | 功能 |
| --- | --- | --- |
| `kirino-perception` | `1.2.6` | 图片、链接、B 站、合并转发、语音转写和公开作品资料。先匹配番名与别名，再按需查证。 |
| `memory` | `1.1.6` | 四层作用域记忆、历史归档、健康总览。 |
| `group-daily` | `2.1.1` | Typst 群日报，缺少当日纪事时可补充话题分类摘要。 |
| `poke-pro` | `1.0.0` | 戳一戳回复去除多余提及，空回复用单个表情回应。 |
| `api-wallet` | `1.0.0` | 查看模型服务余额和费用。 |

[番名索引](modules/kirino-perception/anime-titles.json) 从 [bangumi-data 0.3.240](https://github.com/bangumi-data/bangumi-data) 提取并整理了 8,338 条作品标识、名称、别名、年份和类型，沿用 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。索引不含剧情。示例配置开启 `worldFactsEnabled` 和 `acgGroundingV2Enabled`，可能访问外部公开资料服务。

## 4. 从零到一重构部署指南（Ubuntu 24.04 / 26.04）

### 第一步：准备基础运行环境
1. 在 **x86_64 Linux** 主机上安装 **Node.js 24**、**Docker 和 Compose v2**，以及 **DeepSeek Harness (`dsh`) + Aurabot 插件**。
2. 克隆本仓库并执行一键安装脚本（自动装 `ffmpeg`、`fonts-wqy-microhei`、Python 虚拟环境 + `typst 0.15.2` / `wordcloud` / `jieba` / `Pillow` 并部署全部 6 个模块）：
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
   - `<YOUR_OWNER_QQ>` 与人设中的 `<OWNER_QQ>` → 主人 / 哥哥 QQ 号（唯一 L3 权限）
   - `<GROUP_ID_GAMING>` / `<GROUP_ID_CORE_ACG>` / `<GROUP_ID_MERCH>` / `<GROUP_ID_CASUAL>` / `<GROUP_ID_FRIENDS>` → 你的白名单群号。在私有部署副本中同步替换 `group-eq.mjs`、`circadian.mjs` 和 `group-daily/index.mjs` 中的编号占位符 `<GROUP_ID_1>` 至 `<GROUP_ID_6>`，各文件同编号对应同一群。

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
curl -s http://127.0.0.1:16190/aurabot/api/memory/overview
curl -s http://127.0.0.1:16190/aurabot/api/ext/kirino-chat/expressions/status
curl -s http://127.0.0.1:16190/aurabot/api/ext/kirino-chat/bond/smoke
curl -s http://127.0.0.1:16190/aurabot/api/ext/kirino-perception/world-facts/status
```

---

## 5. 防风控与运维最佳实践
- **全关闭高风险写接口**：QQ 空间发说说/评论/点赞（`diary.enabled = false`、`qzoneSocial.enabled = false`）、B 站写操作（评论/弹幕/点赞全关）。
- 示例配置关闭生图，当前六个模块不含自拍工具。
- SnowLuma WebUI、noVNC、OneBot 和 Aurabot 的宿主机端口均绑定 `127.0.0.1`，管理面板通过 SSH 隧道访问。
- 启动器用 `get_stranger_info(no_cache: true)` 和 `get_friend_list` 探测 QQ。看门狗会启动已停止的 SnowLuma 容器，遇到疑似待扫码或假在线时记录状态。需要恢复登录时，从 noVNC 检查 QQNT，再按需扫码。启动器的 `restart-snowluma` 用于手动重启容器。
- 群聊档案按群和发言人隔离。请勿将私有配置、记忆数据库或对话日志提交到公开仓库。

### 记忆整理与回复质量

- 配置 `ext.memory.prioritizeRecent` 后，定时整理先处理今天和昨天，再轮换到历史断点。示例中 `memory.extractDailyBatches` 为 48，压缩与提炼共用上限。此数值不代表模型调用次数或费用上限。
- 追赶期间 `ext.memory.preserveLogs` 暂停宿主按保留期自动清理原始流水。留意磁盘占用和隐私保留期限，完成追赶后再评估恢复原有保留期。用户主动遗忘不受此设置影响。
- 回环管理接口 `/aurabot/api/memory/overview` 中的 `consolidation` 提供本日预算和处理进度，最新启动日期不表示历史已经处理完。`/aurabot/api/memory/fidelity` 显示按日生成的七天聚合，人工评审单独计数。清洗前命中率不能用于推断已发回复泄露率。
