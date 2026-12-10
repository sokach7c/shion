#!/bin/sh
set -eu

json_esc() {
  printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g; s/	/\\t/g' | tr '\n' ' '
}

dir_size() {
  if [ -d "$1" ]; then
    du -sh "$1" 2>/dev/null | awk '{print $1}'
  else
    printf '0B'
  fi
}

ROOT_USED="$(df -Ph / 2>/dev/null | awk 'NR==2 {print $3 " / " $2 " (" $5 ")"}' || echo '未知')"
ROOT_AVAIL="$(df -Ph / 2>/dev/null | awk 'NR==2 {print $4}' || echo '未知')"
ROOT_PCT="$(df -P / 2>/dev/null | awk 'NR==2 {gsub(/%/,"",$5); print $5}' || echo 0)"

JOURNAL_SIZE="无 systemd"
if command -v journalctl >/dev/null 2>&1; then
  JOURNAL_SIZE="$(journalctl --disk-usage 2>/dev/null | sed -n 's/.*take up \([^.]*\).*/\1/p' | head -n 1 || true)"
  [ -n "$JOURNAL_SIZE" ] || JOURNAL_SIZE="$(dir_size /var/log/journal)"
fi

PKG_CACHE="0B"
for d in /var/cache/apt/archives /var/cache/dnf /var/cache/yum /var/cache/apk; do
  if [ -d "$d" ]; then
    PKG_CACHE="$(dir_size "$d") ($d)"
    break
  fi
done

TONE="ok"
SUMMARY="磁盘充裕"
if [ "${ROOT_PCT:-0}" -ge 90 ]; then
  TONE="error"
  SUMMARY="磁盘紧张 (${ROOT_PCT}%)"
elif [ "${ROOT_PCT:-0}" -ge 80 ]; then
  TONE="warn"
  SUMMARY="建议清理 (${ROOT_PCT}%)"
fi

echo "Root: $ROOT_USED (Free: $ROOT_AVAIL) | Journal: $JOURNAL_SIZE | PkgCache: $PKG_CACHE"

if [ -n "${SHION_RESULT_FILE:-}" ]; then
  cat > "$SHION_RESULT_FILE" <<EOF
{
  "summary": "$(json_esc "$SUMMARY")",
  "tone": "$TONE",
  "facts": [
    {"label": "根分区使用", "value": "$(json_esc "$ROOT_USED")"},
    {"label": "根分区可用", "value": "$(json_esc "$ROOT_AVAIL")"},
    {"label": "Systemd 日志", "value": "$(json_esc "$JOURNAL_SIZE")"},
    {"label": "包管理器缓存", "value": "$(json_esc "$PKG_CACHE")"}
  ],
  "notes": []
}
EOF
fi
