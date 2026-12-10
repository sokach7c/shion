#!/bin/sh
set -eu

TZ_TARGET="${SHION_PARAM_TIMEZONE:-keep}"

json_esc() {
  printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g; s/	/\\t/g' | tr '\n' ' '
}

if [ "$(id -u)" -ne 0 ]; then
  echo "错误：校准系统时钟或时区需要 root 权限。" >&2
  exit 1
fi

case "$TZ_TARGET" in
  keep|UTC|Asia/Shanghai|Asia/Tokyo|America/Los_Angeles|Europe/London) ;;
  *) echo "错误：不支持的时区参数 $TZ_TARGET" >&2; exit 1 ;;
esac

if [ "$TZ_TARGET" != "keep" ]; then
  echo "正在设置系统时区为 $TZ_TARGET ..."
  if command -v timedatectl >/dev/null 2>&1; then
    timedatectl set-timezone "$TZ_TARGET"
  elif [ -f "/usr/share/zoneinfo/$TZ_TARGET" ]; then
    ln -sf "/usr/share/zoneinfo/$TZ_TARGET" /etc/localtime
    printf '%s\n' "$TZ_TARGET" > /etc/timezone
  else
    echo "警告：系统缺少 zoneinfo/$TZ_TARGET，跳过时区切换。"
  fi
fi

METHOD="none"
if command -v chronyc >/dev/null 2>&1; then
  echo "检测到 chronyc，执行立即步进校准（makestep）..."
  chronyc -a makestep 2>&1 || true
  chronyc tracking 2>&1 || true
  METHOD="chronyc makestep"
elif command -v timedatectl >/dev/null 2>&1; then
  echo "启用 systemd-timesyncd NTP 同步..."
  timedatectl set-ntp true 2>&1 || true
  if command -v systemctl >/dev/null 2>&1; then
    systemctl restart systemd-timesyncd 2>/dev/null || true
  fi
  sleep 1
  timedatectl status 2>&1 || true
  METHOD="timedatectl / timesyncd"
elif command -v ntpd >/dev/null 2>&1; then
  echo "执行 ntpd 一次性校准..."
  ntpd -q -n -p pool.ntp.org 2>&1 || true
  METHOD="ntpd -q"
else
  echo "错误：系统未安装 chrony、timedatectl 或 ntpd，无法执行自动 NTP 校准。" >&2
  exit 1
fi

UTC_NOW="$(date -u '+%Y-%m-%d %H:%M:%S UTC')"
LOCAL_NOW="$(date '+%Y-%m-%d %H:%M:%S %Z')"
echo "校准完成：本地时间 $LOCAL_NOW（$UTC_NOW）"

if [ -n "${SHION_RESULT_FILE:-}" ]; then
  cat > "$SHION_RESULT_FILE" <<EOF
{
  "summary": "时钟校准完成",
  "tone": "ok",
  "facts": [
    {"label": "当前 UTC 时间", "value": "$(json_esc "$UTC_NOW")"},
    {"label": "本地时间", "value": "$(json_esc "$LOCAL_NOW")"},
    {"label": "同步方式", "value": "$(json_esc "$METHOD")"},
    {"label": "目标时区", "value": "$(json_esc "$TZ_TARGET")"}
  ],
  "notes": []
}
EOF
fi
