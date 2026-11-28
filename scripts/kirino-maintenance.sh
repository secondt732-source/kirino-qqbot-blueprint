#!/usr/bin/env bash
# Kirino Cloud Daily Disk Maintenance (run via systemd timer)
set -euo pipefail
AURA="/home/ubuntu/.dsh/plugins-data/aurabot"
find "$AURA/logs" -type f -mtime +7 -delete 2>/dev/null || true
find "$AURA/imagegen" -type f -mtime +14 -delete 2>/dev/null || true
find /tmp -maxdepth 2 -name "kirino-*" -type f -mtime +3 -delete 2>/dev/null || true
logger -t kirino-maintenance "Daily disk cleanup complete (aurabot logs/imagegen/tmp pruned)"
