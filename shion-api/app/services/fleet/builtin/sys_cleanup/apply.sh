#!/bin/sh
set -eu

DAYS="${SHION_PARAM_JOURNAL_DAYS:-7}"
CLEAN_PKG="${SHION_PARAM_CLEAN_PKG_CACHE:-true}"

json_esc() {
  printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g; s/	/\\t/g' | tr '\n' ' '
}

case "$DAYS" in
  3|7|14|30) ;;
  *) echo "错误：不支持的保留天数 $DAYS" >&2; exit 1 ;;
esac

if [ "$(id -u)" -ne 0 ]; then
  echo "错误：系统日志与缓存清理需要 root 权限。" >&2
  exit 1
fi

BEFORE_KB="$(df -Pk / | awk 'NR==2 {print $4}')"
echo "清理前根分区可用空间：$(df -Ph / | awk 'NR==2 {print $4}')"

if command -v journalctl >/dev/null 2>&1; then
  echo "正在清理 ${DAYS} 天前的 systemd 日志..."
  journalctl --vacuum-time="${DAYS}d" 2>&1 || true
else
  echo "未检测到 journalctl，跳过 systemd 日志清理。"
fi

if [ "$CLEAN_PKG" = "true" ]; then
  if command -v apt-get >/dev/null 2>&1; then
    echo "正在清理 apt 缓存..."
    apt-get clean 2>&1 || true
  elif command -v dnf >/dev/null 2>&1; then
    echo "正在清理 dnf 缓存..."
    dnf clean all 2>&1 || true
  elif command -v yum >/dev/null 2>&1; then
    echo "正在清理 yum 缓存..."
    yum clean all 2>&1 || true
  elif command -v apk >/dev/null 2>&1; then
    echo "正在清理 apk 缓存..."
    rm -rf /var/cache/apk/* 2>&1 || true
  else
    echo "未检测到常见包管理器，跳过缓存清理。"
  fi
fi

AFTER_KB="$(df -Pk / | awk 'NR==2 {print $4}')"
FREED_KB=$((AFTER_KB - BEFORE_KB))
if [ "$FREED_KB" -lt 0 ]; then
  FREED_KB=0
fi
FREED_MB=$((FREED_KB / 1024))
ROOT_USED="$(df -Ph / | awk 'NR==2 {print $3 " / " $2 " (" $5 ")"}')"
ROOT_AVAIL="$(df -Ph / | awk 'NR==2 {print $4}')"

echo "清理完成：约释放 ${FREED_MB} MiB，当前可用空间 ${ROOT_AVAIL}。"

if [ -n "${SHION_RESULT_FILE:-}" ]; then
  cat > "$SHION_RESULT_FILE" <<EOF
{
  "summary": "清理完成（释放约 ${FREED_MB} MiB）",
  "tone": "ok",
  "facts": [
    {"label": "释放空间", "value": "约 ${FREED_MB} MiB"},
    {"label": "根分区使用", "value": "$(json_esc "$ROOT_USED")"},
    {"label": "根分区可用", "value": "$(json_esc "$ROOT_AVAIL")"},
    {"label": "日志保留策略", "value": "最近 ${DAYS} 天"}
  ],
  "notes": []
}
EOF
fi
