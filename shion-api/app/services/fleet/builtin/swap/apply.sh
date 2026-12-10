#!/bin/sh
set -eu

SWAPFILE="/swapfile.shion"
SYSCTL_CONF="/etc/sysctl.d/98-shion-swap.conf"
FSTAB_TAG="# shion-swap"
ACTION="${SHION_ACTION:-create}"
SIZE_MB="${SHION_PARAM_SIZE_MB:-1024}"
SWAPPINESS="${SHION_PARAM_SWAPPINESS:-10}"

json_esc() {
  printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g; s/	/\\t/g' | tr '\n' ' '
}

if [ "$(uname -s)" != "Linux" ]; then
  echo "错误：当前节点不是 Linux 系统。" >&2
  exit 1
fi
if [ "$(id -u)" -ne 0 ]; then
  echo "错误：Swap 管理需要 root 权限。" >&2
  exit 1
fi

strip_fstab() {
  [ -f /etc/fstab ] || return 0
  tmp="/etc/fstab.shion.tmp.$$"
  grep -v "$FSTAB_TAG" /etc/fstab > "$tmp" || true
  mv -f "$tmp" /etc/fstab
}

emit_result() {
  note="$1"
  SWAP_TOTAL_KB="$(awk '/^SwapTotal:/ {print $2}' /proc/meminfo 2>/dev/null || echo 0)"
  SWAP_FREE_KB="$(awk '/^SwapFree:/ {print $2}' /proc/meminfo 2>/dev/null || echo 0)"
  MEM_TOTAL_KB="$(awk '/^MemTotal:/ {print $2}' /proc/meminfo 2>/dev/null || echo 0)"
  SWP_CUR="$(cat /proc/sys/vm/swappiness 2>/dev/null || echo '—')"
  SWAP_TOTAL_MB=$((SWAP_TOTAL_KB / 1024))
  SWAP_USED_MB=$(((SWAP_TOTAL_KB - SWAP_FREE_KB) / 1024))
  MEM_MB=$((MEM_TOTAL_KB / 1024))
  ROOT_AVAIL_MB="$(df -Pm / 2>/dev/null | awk 'NR==2 {print $4}' || echo 0)"
  SUMMARY="未启用"
  TONE="warn"
  if [ "$SWAP_TOTAL_KB" -gt 0 ]; then
    SUMMARY="已启用"
    TONE="ok"
  fi
  if [ -n "${SHION_RESULT_FILE:-}" ]; then
    cat > "$SHION_RESULT_FILE" <<EOF
{
  "summary": "$(json_esc "$SUMMARY")",
  "tone": "$TONE",
  "facts": [
    {"label": "Swap 容量", "value": "${SWAP_USED_MB} / ${SWAP_TOTAL_MB} MiB"},
    {"label": "物理内存", "value": "${MEM_MB} MiB"},
    {"label": "Swappiness", "value": "$(json_esc "$SWP_CUR")"},
    {"label": "根分区可用空间", "value": "${ROOT_AVAIL_MB} MiB"}
  ],
  "notes": ["$(json_esc "$note")"]
}
EOF
  fi
}

if [ "$ACTION" = "remove" ]; then
  echo "正在移除 Shion 托管的 Swap 文件..."
  if grep -q "^$SWAPFILE " /proc/swaps 2>/dev/null; then
    swapoff "$SWAPFILE"
    echo "已执行 swapoff $SWAPFILE"
  fi
  rm -f "$SWAPFILE" "$SYSCTL_CONF"
  strip_fstab
  echo "已清理 $SWAPFILE 与 /etc/fstab 标记条目。"
  emit_result "已停用并删除 Shion Swap 文件。"
  exit 0
fi

case "$SIZE_MB" in
  512|1024|2048|4096) ;;
  *) echo "错误：不支持的容量参数 $SIZE_MB" >&2; exit 1 ;;
esac
case "$SWAPPINESS" in
  10|30|60) ;;
  *) echo "错误：不支持的 swappiness 参数 $SWAPPINESS" >&2; exit 1 ;;
esac

# Deactivate existing Shion swapfile first so free space calculation is accurate.
if grep -q "^$SWAPFILE " /proc/swaps 2>/dev/null; then
  echo "先停用旧的 $SWAPFILE..."
  swapoff "$SWAPFILE"
fi
rm -f "$SWAPFILE"

AVAIL_MB="$(df -Pm / | awk 'NR==2 {print $4}')"
NEED_MB=$((SIZE_MB + 256))
if [ "${AVAIL_MB:-0}" -lt "$NEED_MB" ]; then
  echo "错误：根分区剩余空间不足（可用 ${AVAIL_MB} MiB，需至少 ${NEED_MB} MiB）" >&2
  exit 1
fi

echo "正在分配 ${SIZE_MB} MiB Swap 文件：$SWAPFILE ..."
if command -v fallocate >/dev/null 2>&1 && fallocate -l "${SIZE_MB}M" "$SWAPFILE" 2>/dev/null; then
  echo "使用 fallocate 分配完成。"
else
  echo "fallocate 不可用，回退使用 dd 写入..."
  dd if=/dev/zero of="$SWAPFILE" bs=1M count="$SIZE_MB" status=none
fi

chmod 0600 "$SWAPFILE"
mkswap "$SWAPFILE"
swapon "$SWAPFILE"

strip_fstab
printf '%s none swap sw 0 0 %s\n' "$SWAPFILE" "$FSTAB_TAG" >> /etc/fstab

if [ -w /proc/sys/vm/swappiness ]; then
  printf '%s\n' "$SWAPPINESS" > /proc/sys/vm/swappiness
  mkdir -p /etc/sysctl.d
  printf '# Managed by Shion Agent\nvm.swappiness = %s\n' "$SWAPPINESS" > "$SYSCTL_CONF"
  chmod 0644 "$SYSCTL_CONF"
fi

echo "Swap 已启用（${SIZE_MB} MiB，swappiness=${SWAPPINESS}）并写入 /etc/fstab。"
emit_result "已创建并启用 ${SIZE_MB} MiB Swap（vm.swappiness=${SWAPPINESS}）。"
