#!/usr/bin/env bash
# Kirino QQ Bot (Aurabot + DeepSeek + Kimi + MiniMax + Typst) 一键重构安装脚本
# 适用系统：Ubuntu 24.04 / 26.04 LTS (无 GPU 轻量云 2C2G / 4C4G 即可流畅运行)
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DSH_HOME="${DSH_HOME:-$HOME/.dsh}"
AURA_DATA="$DSH_HOME/plugins-data/aurabot"
PYENV_DIR="${PYENV_DIR:-$HOME/Aurabot/pyenv}"

echo "=== 1. 安装系统基础依赖 (ffmpeg / CJK 字体 / Python3 venv) ==="
sudo apt-get update
sudo apt-get install -y ffmpeg fonts-wqy-microhei python3-venv python3-pip curl jq

echo "=== 2. 创建 Python 虚拟环境并安装 Typst / WordCloud / Pillow / Jieba ==="
mkdir -p "$(dirname "$PYENV_DIR")"
if [ ! -d "$PYENV_DIR" ]; then
  python3 -m venv "$PYENV_DIR"
fi
"$PYENV_DIR/bin/pip" install --upgrade pip
"$PYENV_DIR/bin/pip" install -r "$REPO_DIR/requirements.txt"

echo "=== 3. 部署全部 10 个 Aurabot 模块、本地 TTS 引擎与桐乃人设 ==="
mkdir -p "$AURA_DATA"/{modules,local,personas} "$DSH_HOME/profiles/web"
cp -a "$REPO_DIR/modules/"* "$AURA_DATA/modules/"
cp -a "$REPO_DIR/local/tts.mjs" "$AURA_DATA/local/tts.mjs"
cp -a "$REPO_DIR/personas/kirino-user.md" "$AURA_DATA/personas/kirino-user.md"
chmod +x "$AURA_DATA/modules/group-daily/render_daily_v2.py" \
         "$AURA_DATA/modules/kirino-chat/render_bond_card.py" \
         "$AURA_DATA/modules/meme-maker/render_meme.py" \
         "$AURA_DATA/modules/quote-wall/render_quote.py" 2>/dev/null || true

echo "=== 4. 首次初始化配置模板（不覆盖已有密钥）==="
[ -f "$AURA_DATA/config.json" ] || cp "$REPO_DIR/config/config.example.json" "$AURA_DATA/config.json"
[ -f "$AURA_DATA/local/minimax-tts.json" ] || cp "$REPO_DIR/local/minimax-tts.example.json" "$AURA_DATA/local/minimax-tts.json"
[ -f "$AURA_DATA/local/siliconflow-tts.json" ] || cp "$REPO_DIR/local/siliconflow-tts.example.json" "$AURA_DATA/local/siliconflow-tts.json"
[ -f "$DSH_HOME/profiles/web/cordis.patch.yml" ] || cp "$REPO_DIR/config/cordis.patch.example.yml" "$DSH_HOME/profiles/web/cordis.patch.yml"
[ -f "$DSH_HOME/.env" ] || cp "$REPO_DIR/config/env.example" "$DSH_HOME/.env"

chmod 600 "$DSH_HOME/.env" "$AURA_DATA/local/minimax-tts.json" "$AURA_DATA/local/siliconflow-tts.json" 2>/dev/null || true

echo ""
echo "✅ 文件与依赖部署完成！接下来只需完成 4 步即可开机："
echo "  1. 填写密钥：$DSH_HOME/.env、$AURA_DATA/local/minimax-tts.json、$AURA_DATA/local/siliconflow-tts.json"
echo "  2. 替换 $AURA_DATA/config.json 与 $AURA_DATA/personas/kirino-user.md 中的 <YOUR_BOT_QQ> / <YOUR_OWNER_QQ> / <GROUP_ID_*>"
echo "  3. 按 README 用 config/docker-compose.snowluma.example.yml 启动 SnowLuma，扫码登录并配置 OneBot 令牌"
echo "  4. 创建 Aurabot 工作目录，安装 config/dsh-aurabot.service.example，再执行 sudo systemctl enable --now dsh-aurabot"
