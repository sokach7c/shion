#!/bin/sh
set -eu

json_esc() {
  printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g; s/	/\\t/g' | tr '\n' ' '
}

UTC_NOW="$(date -u '+%Y-%m-%d %H:%M:%S UTC')"
LOCAL_NOW="$(date '+%Y-%m-%d %H:%M:%S %Z')"
TZ_NAME="未知"
NTP_SYNCED="未知"
OFFSET="—"

if command -v timedatectl >/dev/null 2>&1; then
  TZ_NAME="$(timedatectl show -p Timezone --value 2>/dev/null || true)"
  SYNC_VAL="$(timedatectl show -p NTPSynchronized --value 2>/dev/null || true)"
  if [ "$SYNC_VAL" = "yes" ]; then
    NTP_SYNCED="已同步"
  elif [ "$SYNC_VAL" = "no" ]; then
    NTP_SYNCED="未同步"
  fi
fi

if [ -z "$TZ_NAME" ] || [ "$TZ_NAME" = "未知" ]; then
  if [ -f /etc/timezone ]; then
    TZ_NAME="$(cat /etc/timezone 2>/dev/null | head -n 1 || echo '未知')"
  else
    TZ_NAME="$(date '+%Z')"
  fi
fi

if command -v chronyc >/dev/null 2>&1; then
  CHRONY_OFF="$(chronyc tracking 2>/dev/null | awk -F: '/System time/ {gsub(/^ +/, "", $2); print $2}' | head -n 1 || true)"
  if [ -n "$CHRONY_OFF" ]; then
    OFFSET="$CHRONY_OFF"
    NTP_SYNCED="chrony 已同步"
  fi
fi

TONE="ok"
SUMMARY="$NTP_SYNCED"
if [ "$NTP_SYNCED" = "未同步" ]; then
  TONE="warn"
elif [ "$NTP_SYNCED" = "未知" ]; then
  TONE="muted"
  SUMMARY="未检测到 NTP 服务"
fi

echo "Local: $LOCAL_NOW | UTC: $UTC_NOW | TZ: $TZ_NAME | NTP: $NTP_SYNCED | Offset: $OFFSET"

if [ -n "${SHION_RESULT_FILE:-}" ]; then
  cat > "$SHION_RESULT_FILE" <<EOF
{
  "summary": "$(json_esc "$SUMMARY")",
  "tone": "$TONE",
  "facts": [
    {"label": "当前 UTC 时间", "value": "$(json_esc "$UTC_NOW")"},
    {"label": "系统时区", "value": "$(json_esc "$TZ_NAME")"},
    {"label": "NTP 状态", "value": "$(json_esc "$NTP_SYNCED")"},
    {"label": "时钟偏差", "value": "$(json_esc "$OFFSET")"}
  ],
  "notes": []
}
EOF
fi
