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
NOTE=""

if command -v timedatectl >/dev/null 2>&1; then
  TZ_NAME="$(timedatectl show -p Timezone --value 2>/dev/null || true)"
  CAN_NTP="$(timedatectl show -p CanNTP --value 2>/dev/null || true)"
  NTP_ENABLED="$(timedatectl show -p NTP --value 2>/dev/null || true)"
  SYNC_VAL="$(timedatectl show -p NTPSynchronized --value 2>/dev/null || true)"

  if [ -z "$TZ_NAME" ] || [ -z "$CAN_NTP" ] || [ -z "$NTP_ENABLED" ] || [ -z "$SYNC_VAL" ]; then
    TD_STATUS="$(timedatectl status 2>/dev/null || true)"
    if [ -z "$TZ_NAME" ]; then
      TZ_NAME="$(printf '%s\n' "$TD_STATUS" | awk '/Time zone:/ {print $3; exit}')"
    fi
    if [ -z "$SYNC_VAL" ]; then
      if printf '%s\n' "$TD_STATUS" | grep -Eq '(System clock|NTP) synchronized:[[:space:]]*yes'; then
        SYNC_VAL="yes"
      elif printf '%s\n' "$TD_STATUS" | grep -Eq '(System clock|NTP) synchronized:[[:space:]]*no'; then
        SYNC_VAL="no"
      fi
    fi
    if [ -z "$CAN_NTP" ]; then
      if printf '%s\n' "$TD_STATUS" | grep -Eq 'NTP (service|enabled):[[:space:]]*n/a'; then
        CAN_NTP="no"
      elif printf '%s\n' "$TD_STATUS" | grep -Eq 'NTP (service|enabled):'; then
        CAN_NTP="yes"
      fi
    fi
    if [ -z "$NTP_ENABLED" ]; then
      if printf '%s\n' "$TD_STATUS" | grep -Eq 'NTP service:[[:space:]]*active|NTP enabled:[[:space:]]*yes'; then
        NTP_ENABLED="yes"
      elif printf '%s\n' "$TD_STATUS" | grep -Eq 'NTP service:[[:space:]]*inactive|NTP enabled:[[:space:]]*no'; then
        NTP_ENABLED="no"
      fi
    fi
  fi

  if [ "$SYNC_VAL" = "yes" ]; then
    NTP_SYNCED="已同步"
  elif [ "$CAN_NTP" = "no" ]; then
    NTP_SYNCED="未安装 NTP 服务"
  elif [ "$NTP_ENABLED" = "no" ]; then
    NTP_SYNCED="未启用"
  elif [ "$SYNC_VAL" = "no" ]; then
    NTP_SYNCED="未同步"
  fi
fi

if [ -z "$TZ_NAME" ] || [ "$TZ_NAME" = "未知" ]; then
  if [ -f /etc/timezone ]; then
    TZ_NAME="$(head -n 1 /etc/timezone 2>/dev/null || echo '未知')"
  else
    TZ_NAME="$(date '+%Z')"
  fi
fi

if command -v chronyc >/dev/null 2>&1; then
  TRACKING="$(chronyc tracking 2>/dev/null || true)"
  if [ -n "$TRACKING" ]; then
    CHRONY_OFF="$(printf '%s\n' "$TRACKING" | awk -F: '/System time/ {gsub(/^[[:space:]]+|[[:space:]]+$/, "", $2); print $2; exit}')"
    REF_ID="$(printf '%s\n' "$TRACKING" | awk -F: '/Reference ID/ {gsub(/^[[:space:]]+|[[:space:]]+$/, "", $2); print $2; exit}')"
    LEAP="$(printf '%s\n' "$TRACKING" | awk -F: '/Leap status/ {gsub(/^[[:space:]]+|[[:space:]]+$/, "", $2); print $2; exit}')"
    if [ -n "$CHRONY_OFF" ]; then
      OFFSET="$CHRONY_OFF"
    fi
    CHRONY_SYNCED=true
    if [ -z "$REF_ID" ]; then
      CHRONY_SYNCED=false
    else
      case "$REF_ID" in
        00000000*) CHRONY_SYNCED=false ;;
      esac
    fi
    case "$LEAP" in
      *"Not synchronised"*|*"Not synchronized"*) CHRONY_SYNCED=false ;;
    esac
    if [ "$CHRONY_SYNCED" = true ]; then
      NTP_SYNCED="chrony 已同步"
    else
      NTP_SYNCED="chrony 未同步"
    fi
  elif [ "$NTP_SYNCED" = "未安装 NTP 服务" ] || [ "$NTP_SYNCED" = "未知" ]; then
    NTP_SYNCED="chrony 未运行"
  fi
fi

TONE="ok"
SUMMARY="$NTP_SYNCED"
case "$NTP_SYNCED" in
  "已同步"|"chrony 已同步")
    TONE="ok"
    ;;
  "未安装 NTP 服务")
    TONE="warn"
    NOTE="系统未安装 NTP 服务（NTP service: n/a），可执行「立即校准时钟」自动安装 chrony 并同步。"
    ;;
  "未启用"|"未同步"|"chrony 未同步"|"chrony 未运行")
    TONE="warn"
    ;;
  *)
    TONE="muted"
    SUMMARY="未检测到 NTP 服务"
    ;;
esac

echo "Local: $LOCAL_NOW | UTC: $UTC_NOW | TZ: $TZ_NAME | NTP: $NTP_SYNCED | Offset: $OFFSET"

if [ -n "${SHION_RESULT_FILE:-}" ]; then
  if [ -n "$NOTE" ]; then
    NOTES_JSON="[\"$(json_esc "$NOTE")\"]"
  else
    NOTES_JSON="[]"
  fi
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
  "notes": $NOTES_JSON
}
EOF
fi
