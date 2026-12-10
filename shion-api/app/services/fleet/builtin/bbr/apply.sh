#!/bin/sh
set -eu

CONFIG_PATH="/etc/sysctl.d/99-shion-bbr.conf"
STATE_DIR="${SHION_STATE_DIR:-/var/lib/shion-agent}"
BASELINE_PATH="$STATE_DIR/bbr-baseline.conf"
ACTION="${SHION_ACTION:-enable}"
PROFILE="${SHION_PARAM_PROFILE:-bbr_tuned}"

json_esc() {
  printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g; s/	/\\t/g' | tr '\n' ' '
}

proc_path() {
  printf '/proc/sys/%s' "$(printf '%s' "$1" | tr '.' '/')"
}

read_proc() {
  p="$(proc_path "$1")"
  if [ -r "$p" ]; then
    tr -s '[:space:]' ' ' < "$p" | sed 's/^ //; s/ $//'
  else
    printf ''
  fi
}

write_proc() {
  p="$(proc_path "$1")"
  [ -w "$p" ] || return 1
  printf '%s\n' "$2" > "$p" 2>/dev/null
}

if [ "$(uname -s)" != "Linux" ]; then
  echo "错误：当前节点不是 Linux 系统，不支持 BBR 配置。" >&2
  exit 1
fi

if [ "$(id -u)" -ne 0 ]; then
  echo "错误：修改内核 sysctl 参数需要 root 权限。" >&2
  exit 1
fi

MANAGED_KEYS="net.core.default_qdisc
net.ipv4.tcp_congestion_control
net.core.rmem_max
net.core.wmem_max
net.ipv4.tcp_rmem
net.ipv4.tcp_wmem
net.core.somaxconn
net.core.netdev_max_backlog
net.ipv4.tcp_max_syn_backlog
net.ipv4.tcp_fastopen
net.ipv4.tcp_mtu_probing
net.ipv4.tcp_slow_start_after_idle
net.ipv4.tcp_tw_reuse
net.ipv4.tcp_syncookies
net.ipv4.ip_local_port_range"

save_baseline_once() {
  [ -f "$BASELINE_PATH" ] && return 0
  mkdir -p "$STATE_DIR"
  tmp="$BASELINE_PATH.tmp.$$"
  : > "$tmp"
  for key in $MANAGED_KEYS; do
    val="$(read_proc "$key")"
    if [ -n "$val" ]; then
      printf '%s=%s\n' "$key" "$val" >> "$tmp"
    fi
  done
  chmod 0600 "$tmp"
  mv -f "$tmp" "$BASELINE_PATH"
  echo "已记录启用前的内核参数基线：$BASELINE_PATH"
}

emit_status() {
  note_msg="$1"
  KERNEL="$(read_proc kernel.osrelease)"
  [ -n "$KERNEL" ] || KERNEL="$(uname -r)"
  CC="$(read_proc net.ipv4.tcp_congestion_control)"
  QDISC="$(read_proc net.core.default_qdisc)"
  MANAGED=false
  CUR_PROF=""
  if [ -f "$CONFIG_PATH" ]; then
    MANAGED=true
    CUR_PROF="$(sed -n 's/^# shion-bbr-profile: *//p' "$CONFIG_PATH" | head -n 1)"
  fi
  MODE_TEXT="未启用"
  SUMMARY="未开启"
  TONE="warn"
  case "$CC" in
    bbr*)
      SUMMARY="已开启"
      TONE="ok"
      if [ "$MANAGED" = true ]; then
        if [ "$CUR_PROF" = "bbr_only" ]; then
          MODE_TEXT="Shion 托管 · 仅开启 BBR"
        else
          MODE_TEXT="Shion 托管 · BBR + TCP 调优"
        fi
      else
        MODE_TEXT="系统外部开启"
      fi
      ;;
  esac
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
  "notes": ["$(json_esc "$note_msg")"]
}
EOF
  fi
}

if [ "$ACTION" = "disable" ]; then
  echo "正在停用 Shion 托管的 BBR 配置..."
  AVAIL="$(read_proc net.ipv4.tcp_available_congestion_control)"
  SAVED_CC=""
  if [ -f "$BASELINE_PATH" ]; then
    while IFS='=' read -r k v; do
      [ -n "$k" ] || continue
      if [ "$k" = "net.ipv4.tcp_congestion_control" ]; then
        SAVED_CC="$v"
        continue
      fi
      if write_proc "$k" "$v"; then
        echo "  恢复 $k = $v"
      fi
    done < "$BASELINE_PATH"
  fi

  TARGET_CC="$SAVED_CC"
  case "$TARGET_CC" in
    ""|bbr*)
      TARGET_CC=""
      for cand in cubic reno $AVAIL; do
        case "$cand" in
          bbr*) continue ;;
        esac
        if printf ' %s ' "$AVAIL" | grep -q " $cand "; then
          TARGET_CC="$cand"
          break
        fi
      done
      ;;
  esac

  if [ -n "$TARGET_CC" ]; then
    if write_proc "net.ipv4.tcp_congestion_control" "$TARGET_CC"; then
      echo "  切换拥塞控制算法为：$TARGET_CC"
    else
      echo "错误：无法将拥塞控制算法恢复为 $TARGET_CC" >&2
      exit 1
    fi
  else
    echo "警告：内核中未找到可用的非 BBR 拥塞控制算法，已移除持久化文件。"
  fi

  rm -f "$CONFIG_PATH" "$BASELINE_PATH"
  echo "已移除 $CONFIG_PATH。"
  emit_status "已停用 Shion BBR 托管配置并恢复基线参数。"
  exit 0
fi

# Enable flow
case "$PROFILE" in
  bbr_tuned|bbr_only) ;;
  *)
    echo "错误：未知调优档位 $PROFILE" >&2
    exit 1
    ;;
esac

echo "开始应用 BBR 配置（档位：$PROFILE）..."
AVAIL="$(read_proc net.ipv4.tcp_available_congestion_control)"
if ! printf ' %s ' "$AVAIL" | grep -q ' bbr '; then
  echo "当前可用算法列表未包含 bbr，尝试加载 tcp_bbr 内核模块..."
  if command -v modprobe >/dev/null 2>&1; then
    modprobe tcp_bbr || true
  fi
  AVAIL="$(read_proc net.ipv4.tcp_available_congestion_control)"
  if ! printf ' %s ' "$AVAIL" | grep -q ' bbr '; then
    echo "错误：当前内核不支持 BBR（可用算法：${AVAIL:-无}）" >&2
    exit 1
  fi
fi

save_baseline_once

mkdir -p /etc/sysctl.d
TMP_CONF="$CONFIG_PATH.tmp.$$"
{
  printf '# Managed by Shion Agent\n'
  printf '# shion-bbr-profile: %s\n' "$PROFILE"
} > "$TMP_CONF"

SKIPPED=0
apply_kv() {
  k="$1"
  v="$2"
  required="${3:-0}"
  if write_proc "$k" "$v"; then
    printf '%s = %s\n' "$k" "$v" >> "$TMP_CONF"
    echo "  应用 $k = $v"
  else
    if [ "$required" = "1" ]; then
      rm -f "$TMP_CONF"
      echo "错误：写入必需参数 $k = $v 失败" >&2
      exit 1
    fi
    SKIPPED=$((SKIPPED + 1))
    echo "  跳过不可用参数：$k"
  fi
}

apply_kv "net.core.default_qdisc" "fq" 0
apply_kv "net.ipv4.tcp_congestion_control" "bbr" 1

if [ "$PROFILE" = "bbr_tuned" ]; then
  apply_kv "net.core.rmem_max" "16777216" 0
  apply_kv "net.core.wmem_max" "16777216" 0
  apply_kv "net.ipv4.tcp_rmem" "4096 87380 16777216" 0
  apply_kv "net.ipv4.tcp_wmem" "4096 65536 16777216" 0
  apply_kv "net.core.somaxconn" "4096" 0
  apply_kv "net.core.netdev_max_backlog" "16384" 0
  apply_kv "net.ipv4.tcp_max_syn_backlog" "8192" 0
  apply_kv "net.ipv4.tcp_fastopen" "3" 0
  apply_kv "net.ipv4.tcp_mtu_probing" "1" 0
  apply_kv "net.ipv4.tcp_slow_start_after_idle" "0" 0
  apply_kv "net.ipv4.tcp_tw_reuse" "1" 0
  apply_kv "net.ipv4.tcp_syncookies" "1" 0
  apply_kv "net.ipv4.ip_local_port_range" "10240 65535" 0
fi

chmod 0644 "$TMP_CONF"
mv -f "$TMP_CONF" "$CONFIG_PATH"

ACTUAL_CC="$(read_proc net.ipv4.tcp_congestion_control)"
if [ "$ACTUAL_CC" != "bbr" ]; then
  echo "错误：校验失败，当前拥塞控制为 ${ACTUAL_CC:-空}" >&2
  exit 1
fi

echo "BBR 配置已生效并持久化至 $CONFIG_PATH。"
if [ "$SKIPPED" -gt 0 ]; then
  emit_status "已启用 BBR（已自动跳过 $SKIPPED 个当前内核不支持的可选参数）。"
else
  emit_status "已成功应用全部 BBR 调优参数并持久化。"
fi
