#!/bin/sh
set -eu

SWAPFILE="/swapfile.shion"

json_esc() {
  printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g; s/	/\\t/g' | tr '\n' ' '
}

if [ "$(uname -s)" != "Linux" ]; then
  echo "当前节点不是 Linux 系统，不支持 Swap 管理。"
  if [ -n "${SHION_RESULT_FILE:-}" ]; then
    cat > "$SHION_RESULT_FILE" <<'EOF'
{"summary":"当前系统不支持","tone":"muted","facts":[{"label":"操作系统","value":"非 Linux"}],"notes":["Swap 管理仅支持 Linux 节点。"]}
EOF
  fi
  exit 0
fi

MEM_TOTAL_KB="$(awk '/^MemTotal:/ {print $2}' /proc/meminfo 2>/dev/null || echo 0)"
SWAP_TOTAL_KB="$(awk '/^SwapTotal:/ {print $2}' /proc/meminfo 2>/dev/null || echo 0)"
SWAP_FREE_KB="$(awk '/^SwapFree:/ {print $2}' /proc/meminfo 2>/dev/null || echo 0)"
SWAP_USED_KB=$((SWAP_TOTAL_KB - SWAP_FREE_KB))
SWAPPINESS="$(cat /proc/sys/vm/swappiness 2>/dev/null || echo '—')"

MEM_MB=$((MEM_TOTAL_KB / 1024))
SWAP_TOTAL_MB=$((SWAP_TOTAL_KB / 1024))
SWAP_USED_MB=$((SWAP_USED_KB / 1024))

MANAGED=false
if grep -q "^$SWAPFILE " /proc/swaps 2>/dev/null; then
  MANAGED=true
fi

if [ "$SWAP_TOTAL_KB" -gt 0 ]; then
  if [ "$MANAGED" = true ]; then
    SUMMARY="已启用（Shion 托管）"
  else
    SUMMARY="已启用（系统自带）"
  fi
  TONE="ok"
else
  SUMMARY="未启用"
  TONE="warn"
fi

ROOT_AVAIL_MB="$(df -Pm / 2>/dev/null | awk 'NR==2 {print $4}' || echo 0)"
echo "MemTotal: ${MEM_MB} MiB | Swap: ${SWAP_USED_MB}/${SWAP_TOTAL_MB} MiB | Swappiness: ${SWAPPINESS} | Root Free: ${ROOT_AVAIL_MB} MiB"

if [ -n "${SHION_RESULT_FILE:-}" ]; then
  cat > "$SHION_RESULT_FILE" <<EOF
{
  "summary": "$(json_esc "$SUMMARY")",
  "tone": "$TONE",
  "facts": [
    {"label": "Swap 容量", "value": "${SWAP_USED_MB} / ${SWAP_TOTAL_MB} MiB"},
    {"label": "物理内存", "value": "${MEM_MB} MiB"},
    {"label": "Swappiness", "value": "$(json_esc "$SWAPPINESS")"},
    {"label": "根分区可用空间", "value": "${ROOT_AVAIL_MB} MiB"}
  ],
  "notes": [
    "Shion 独立文件：$SWAPFILE（$( [ "$MANAGED" = true ] && echo '活跃中' || echo '未创建' )）"
  ]
}
EOF
fi
