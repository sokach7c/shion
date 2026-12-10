#!/bin/sh
set -eu

CONFIG_PATH="/etc/sysctl.d/99-shion-bbr.conf"

json_esc() {
  printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g; s/	/\\t/g' | tr '\n' ' '
}

read_proc() {
  p="/proc/sys/$(printf '%s' "$1" | tr '.' '/')"
  if [ -r "$p" ]; then
    tr -s '[:space:]' ' ' < "$p" | sed 's/^ //; s/ $//'
  else
    printf ''
  fi
}

if [ "$(uname -s)" != "Linux" ]; then
  echo "当前节点不是 Linux 系统，不支持 BBR 管理。"
  if [ -n "${SHION_RESULT_FILE:-}" ]; then
    cat > "$SHION_RESULT_FILE" <<'EOF'
{"summary":"当前系统不支持","tone":"muted","facts":[{"label":"操作系统","value":"非 Linux"}],"notes":["BBR 仅支持 Linux 内核节点。"]}
EOF
  fi
  exit 0
fi

KERNEL="$(read_proc kernel.osrelease)"
[ -n "$KERNEL" ] || KERNEL="$(uname -r)"
CC="$(read_proc net.ipv4.tcp_congestion_control)"
QDISC="$(read_proc net.core.default_qdisc)"
AVAIL="$(read_proc net.ipv4.tcp_available_congestion_control)"

ENABLED=false
case "$CC" in
  bbr*) ENABLED=true ;;
esac

SUPPORTED=false
if [ "$ENABLED" = true ]; then
  SUPPORTED=true
elif printf ' %s ' "$AVAIL" | grep -q ' bbr '; then
  SUPPORTED=true
elif ls "/lib/modules/$KERNEL/kernel/net/ipv4"/tcp_bbr.ko* >/dev/null 2>&1; then
  SUPPORTED=true
elif command -v modinfo >/dev/null 2>&1 && modinfo tcp_bbr >/dev/null 2>&1; then
  SUPPORTED=true
fi

MANAGED=false
PROFILE=""
if [ -f "$CONFIG_PATH" ]; then
  MANAGED=true
  PROFILE="$(sed -n 's/^# shion-bbr-profile: *//p' "$CONFIG_PATH" | head -n 1)"
fi

MODE_TEXT="未启用"
if [ "$MANAGED" = true ]; then
  if [ "$PROFILE" = "bbr_only" ]; then
    MODE_TEXT="Shion 托管 · 仅开启 BBR"
  else
    MODE_TEXT="Shion 托管 · BBR + TCP 调优"
  fi
elif [ "$ENABLED" = true ]; then
  MODE_TEXT="系统外部开启"
fi

if [ "$SUPPORTED" = false ]; then
  SUMMARY="内核不支持"
  TONE="muted"
elif [ "$ENABLED" = true ]; then
  SUMMARY="已开启"
  TONE="ok"
else
  SUMMARY="未开启"
  TONE="warn"
fi

echo "Kernel: $KERNEL | CC: ${CC:-unknown} | Qdisc: ${QDISC:-unknown} | Available: ${AVAIL:-unknown}"
echo "Status: $SUMMARY ($MODE_TEXT)"

if [ -n "${SHION_RESULT_FILE:-}" ]; then
  cat > "$SHION_RESULT_FILE" <<EOF
{
  "summary": "$(json_esc "$SUMMARY")",
  "tone": "$TONE",
  "facts": [
    {"label": "拥塞控制", "value": "$(json_esc "${CC:-—}")"},
    {"label": "队列算法", "value": "$(json_esc "${QDISC:-—}")"},
    {"label": "内核版本", "value": "$(json_esc "$KERNEL")"},
    {"label": "当前模式", "value": "$(json_esc "$MODE_TEXT")"}
  ],
  "notes": [
    "可用算法：$(json_esc "${AVAIL:-未知}")"
  ],
  "meta": {
    "supported": $SUPPORTED,
    "enabled": $ENABLED,
    "managed": $MANAGED,
    "profile": "$(json_esc "$PROFILE")"
  }
}
EOF
fi
