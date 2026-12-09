#!/usr/bin/env bash
# Kirino Cloud Daily Disk Maintenance (run via systemd timer)
set -euo pipefail
DSH_ROOT="${DSH_HOME:-$HOME/.dsh}"
AURA="${AURABOT_DATA_DIR:-$DSH_ROOT/plugins-data/aurabot}"
find "$AURA/logs" -type f -mtime +7 -delete 2>/dev/null || true
find "$AURA/imagegen" -type f -mtime +14 -delete 2>/dev/null || true
find /tmp -maxdepth 2 -name "kirino-*" -type f -mtime +3 -delete 2>/dev/null || true
# Keep only the 7 newest kirino-* backup directories under $DSH_ROOT/backups
if [[ -d "$DSH_ROOT/backups" ]]; then
  ls -1dt "$DSH_ROOT/backups"/kirino-* 2>/dev/null | tail -n +8 | xargs -r rm -rf 2>/dev/null || true
fi
logger -t kirino-maintenance "Daily disk cleanup complete (logs/imagegen/tmp/backups pruned)"
