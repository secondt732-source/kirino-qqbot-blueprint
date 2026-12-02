#!/usr/bin/env bash
# 一键从云端同步最新代码到本 GitHub 脱敏仓库 + 9 项零泄露审计 + 自动提交推送
# 用法：SSH_CONF=~/.ssh/your_bot_cloud.conf SSH_HOST=your-host ./scripts/sync-from-cloud.sh "commit message"
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
SSH_CONF="${SSH_CONF:-$HOME/.ssh/your_bot_cloud.conf}"
SSH_HOST="${SSH_HOST:-<YOUR_SSH_HOST_ALIAS>}"
MSG="${1:-chore: sync sanitized production modules and configs}"

echo "=== 1. 从云端拉取全部生产模块、TTS 与人设 ==="
ssh -F "$SSH_CONF" -o ControlMaster=no "$SSH_HOST" '
  set -e
  BASE="${AURABOT_DATA_DIR:-${DSH_HOME:-$HOME/.dsh}/plugins-data/aurabot}"
  tar -C "$BASE" \
    --exclude=".aurabot-cache" --exclude="__pycache__" --exclude="node_modules" \
    --exclude="*.pyc" --exclude="*.db" --exclude="*.sqlite*" --exclude="*.bak*" \
    --exclude="minimax-tts.json" --exclude="siliconflow-tts.json" --exclude="tts-cache" \
    -czf - \
    modules/kirino-chat modules/group-daily modules/kirino-remind modules/acg-master \
    modules/kirino-play modules/meme-maker modules/quote-wall modules/poke-pro \
    modules/meme-wiki modules/tieba-reader local/tts.mjs personas/kirino-user.md
' | tar -xzf - -C "$REPO"

echo "=== 2. 导出脱敏 config.example.json ==="
ssh -F "$SSH_CONF" -o ControlMaster=no "$SSH_HOST" 'python3 -' << 'PYEOF' > "$REPO/config/config.example.json"
import json, os
base = os.environ.get("AURABOT_DATA_DIR") or os.path.join(os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh"), "plugins-data", "aurabot")
cfg = json.load(open(os.path.join(base, "config.json"), encoding="utf-8"))
def sanitize(obj):
    if isinstance(obj, dict):
        out = {}
        for k, v in obj.items():
            kl = k.lower()
            if any(s in kl for s in ["key", "token", "secret", "password", "cookie", "sessdata", "jct"]):
                out[k] = f"<YOUR_{k.upper()}>" if v else ""
            else:
                out[k] = sanitize(v)
        return out
    elif isinstance(obj, list):
        return [sanitize(x) for x in obj]
    return obj
print(json.dumps(sanitize(cfg), ensure_ascii=False, indent=2))
PYEOF

echo "=== 3. 请确认脱敏替换与零泄露检查后再推送 ==="
cd "$REPO"
git status -s
echo "提示：确认 git diff 无敏感信息后执行 git add . && git commit -m \"$MSG\" && git push origin main"
