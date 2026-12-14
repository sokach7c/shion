#!/bin/sh
set -eu

TZ_TARGET="${SHION_PARAM_TIMEZONE:-keep}"
AUTO_INSTALL="${SHION_PARAM_AUTO_INSTALL:-true}"

json_esc() {
  printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g; s/	/\\t/g' | tr '\n' ' '
}

emit_result() {
  summary="$1"
  tone="$2"
  method="$3"
  sync_state="$4"
  note="$5"
  utc_now="$(date -u '+%Y-%m-%d %H:%M:%S UTC')"
  local_now="$(date '+%Y-%m-%d %H:%M:%S %Z')"
  if [ -n "${SHION_RESULT_FILE:-}" ]; then
    if [ -n "$note" ]; then
      notes_json="[\"$(json_esc "$note")\"]"
    else
      notes_json="[]"
    fi
    cat > "$SHION_RESULT_FILE" <<EOF
{
  "summary": "$(json_esc "$summary")",
  "tone": "$tone",
  "facts": [
    {"label": "当前 UTC 时间", "value": "$(json_esc "$utc_now")"},
    {"label": "本地时间", "value": "$(json_esc "$local_now")"},
    {"label": "同步方式", "value": "$(json_esc "$method")"},
    {"label": "同步状态", "value": "$(json_esc "$sync_state")"},
    {"label": "目标时区", "value": "$(json_esc "$TZ_TARGET")"}
  ],
  "notes": $notes_json
}
EOF
  fi
}

is_container() {
  command -v systemd-detect-virt >/dev/null 2>&1 && systemd-detect-virt --container >/dev/null 2>&1
}

timedatectl_can_ntp() {
  val="$(timedatectl show -p CanNTP --value 2>/dev/null || true)"
  if [ -n "$val" ]; then
    printf '%s' "$val"
    return 0
  fi
  status="$(timedatectl status 2>/dev/null || true)"
  if printf '%s\n' "$status" | grep -Eq 'NTP (service|enabled):[[:space:]]*n/a'; then
    printf 'no'
  elif printf '%s\n' "$status" | grep -Eq 'NTP (service|enabled):'; then
    printf 'yes'
  else
    printf ''
  fi
}

timedatectl_synced() {
  val="$(timedatectl show -p NTPSynchronized --value 2>/dev/null || true)"
  if [ -n "$val" ]; then
    printf '%s' "$val"
    return 0
  fi
  status="$(timedatectl status 2>/dev/null || true)"
  if printf '%s\n' "$status" | grep -Eq '(System clock|NTP) synchronized:[[:space:]]*yes'; then
    printf 'yes'
  elif printf '%s\n' "$status" | grep -Eq '(System clock|NTP) synchronized:[[:space:]]*no'; then
    printf 'no'
  else
    printf ''
  fi
}

chrony_is_synced() {
  tracking="$1"
  [ -n "$tracking" ] || return 1
  ref_id="$(printf '%s\n' "$tracking" | awk -F: '/Reference ID/ {gsub(/^[[:space:]]+|[[:space:]]+$/, "", $2); print $2; exit}')"
  leap="$(printf '%s\n' "$tracking" | awk -F: '/Leap status/ {gsub(/^[[:space:]]+|[[:space:]]+$/, "", $2); print $2; exit}')"
  [ -n "$ref_id" ] || return 1
  case "$ref_id" in
    00000000*) return 1 ;;
  esac
  case "$leap" in
    *"Not synchronised"*|*"Not synchronized"*) return 1 ;;
  esac
  return 0
}

start_chrony_service() {
  if chronyc tracking >/dev/null 2>&1; then
    return 0
  fi
  if command -v systemctl >/dev/null 2>&1; then
    for unit in chrony.service chronyd.service; do
      if systemctl cat "$unit" >/dev/null 2>&1; then
        echo "正在启用并启动 $unit ..."
        systemctl enable --now "$unit" 2>&1 || true
        break
      fi
    done
  elif command -v rc-service >/dev/null 2>&1; then
    echo "正在启动 chronyd (OpenRC)..."
    rc-service chronyd start 2>&1 || true
    if command -v rc-update >/dev/null 2>&1; then
      rc-update add chronyd default >/dev/null 2>&1 || true
    fi
  elif command -v service >/dev/null 2>&1; then
    service chrony start 2>&1 || service chronyd start 2>&1 || true
  fi

  i=0
  while [ "$i" -lt 5 ]; do
    if chronyc tracking >/dev/null 2>&1; then
      return 0
    fi
    i=$((i + 1))
    sleep 1
  done
  return 1
}

sync_with_chrony() {
  if ! start_chrony_service; then
    echo "无法连接到 chrony 守护进程。"
    if command -v systemctl >/dev/null 2>&1; then
      systemctl status chrony chronyd --no-pager -n 10 2>&1 || true
    fi
    return 1
  fi

  chronyc -a online >/dev/null 2>&1 || true
  chronyc -a burst 4/4 >/dev/null 2>&1 || true

  i=0
  tracking=""
  while [ "$i" -lt 15 ]; do
    chronyc -a makestep >/dev/null 2>&1 || true
    tracking="$(chronyc tracking 2>/dev/null || true)"
    if chrony_is_synced "$tracking"; then
      printf '%s\n' "$tracking"
      if command -v timedatectl >/dev/null 2>&1; then
        timedatectl status 2>&1 || true
      fi
      return 0
    fi
    i=$((i + 1))
    sleep 1
  done

  if [ -n "$tracking" ]; then
    printf '%s\n' "$tracking"
  fi
  chronyc sources 2>&1 || true
  return 2
}

sync_with_timedatectl() {
  can_ntp="$(timedatectl_can_ntp)"
  if [ "$can_ntp" = "no" ]; then
    return 3
  fi

  set_rc=0
  set_out="$(timedatectl set-ntp true 2>&1)" || set_rc=$?
  if [ -n "$set_out" ]; then
    printf '%s\n' "$set_out"
  fi
  if [ "$set_rc" -ne 0 ]; then
    case "$set_out" in
      *"not supported"*|*"Not supported"*) return 3 ;;
    esac
    return 1
  fi

  if command -v systemctl >/dev/null 2>&1 && systemctl cat systemd-timesyncd.service >/dev/null 2>&1; then
    systemctl restart systemd-timesyncd 2>&1 || true
  fi

  i=0
  while [ "$i" -lt 12 ]; do
    if [ "$(timedatectl_synced)" = "yes" ]; then
      timedatectl status 2>&1 || true
      return 0
    fi
    i=$((i + 1))
    sleep 1
  done

  timedatectl status 2>&1 || true
  return 2
}

sync_with_legacy_ntp() {
  if command -v ntpdate >/dev/null 2>&1; then
    echo "执行 ntpdate 一次性校准..."
    if ntpdate -u pool.ntp.org 2>&1; then
      METHOD="ntpdate"
      return 0
    fi
  fi
  if command -v sntp >/dev/null 2>&1; then
    echo "执行 sntp 一次性校准..."
    if sntp -sS pool.ntp.org 2>&1; then
      METHOD="sntp"
      return 0
    fi
  fi
  if command -v ntpd >/dev/null 2>&1; then
    if ntpd --help 2>&1 | grep -qi busybox; then
      echo "执行 BusyBox ntpd 一次性校准..."
      if ntpd -q -n -p pool.ntp.org 2>&1; then
        METHOD="busybox ntpd"
        return 0
      fi
    else
      echo "执行 ntpd 一次性校准..."
      if ntpd -g -q 2>&1; then
        METHOD="ntpd -g -q"
        return 0
      fi
    fi
  fi
  return 1
}

install_chrony() {
  if command -v apt-get >/dev/null 2>&1; then
    echo "使用 apt-get 安装 chrony..."
    # Bypass release date validation because an inaccurate system clock can make InRelease appear invalid.
    DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Check-Valid-Until=false -o Acquire::Check-Date=false update -qq 2>&1 || return 1
    DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Check-Valid-Until=false -o Acquire::Check-Date=false install -y --no-install-recommends chrony 2>&1 || return 1
  elif command -v dnf >/dev/null 2>&1; then
    echo "使用 dnf 安装 chrony..."
    dnf install -y chrony 2>&1 || return 1
  elif command -v yum >/dev/null 2>&1; then
    echo "使用 yum 安装 chrony..."
    yum install -y chrony 2>&1 || return 1
  elif command -v apk >/dev/null 2>&1; then
    echo "使用 apk 安装 chrony..."
    apk add --no-cache chrony 2>&1 || return 1
  elif command -v pacman >/dev/null 2>&1; then
    echo "使用 pacman 安装 chrony..."
    pacman -Sy --noconfirm --needed chrony 2>&1 || return 1
  elif command -v zypper >/dev/null 2>&1; then
    echo "使用 zypper 安装 chrony..."
    zypper --non-interactive install chrony 2>&1 || return 1
  else
    echo "未检测到受支持的包管理器（apt-get / dnf / yum / apk / pacman / zypper）。" >&2
    return 1
  fi
  hash -r 2>/dev/null || true
  command -v chronyc >/dev/null 2>&1
}

if [ "$(id -u)" -ne 0 ]; then
  echo "错误：校准系统时钟或时区需要 root 权限。" >&2
  exit 1
fi

case "$TZ_TARGET" in
  keep|UTC|Asia/Shanghai|Asia/Tokyo|America/Los_Angeles|Europe/London) ;;
  *) echo "错误：不支持的时区参数 $TZ_TARGET" >&2; exit 1 ;;
esac

case "$AUTO_INSTALL" in
  true|false) ;;
  *) echo "错误：不支持的自动安装参数 $AUTO_INSTALL" >&2; exit 1 ;;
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

SYNCED=false
METHOD="none"
NEED_INSTALL=false
TRIED_LEGACY=false
FAIL_SUMMARY="时钟校准失败"
FAIL_REASON=""

if command -v chronyc >/dev/null 2>&1; then
  echo "检测到 chronyc，启动服务并执行立即步进校准（makestep）..."
  METHOD="chrony (makestep)"
  rc=0
  sync_with_chrony || rc=$?
  if [ "$rc" -eq 0 ]; then
    SYNCED=true
  elif [ "$rc" -eq 2 ]; then
    FAIL_SUMMARY="NTP 同步超时"
    FAIL_REASON="chrony 服务已运行，但在 15 秒内未能与上游 NTP 服务器完成同步，请检查 UDP 123 出站网络。"
  else
    FAIL_REASON="chrony 服务启动或通信失败。"
  fi
elif command -v timedatectl >/dev/null 2>&1; then
  CAN_NTP="$(timedatectl_can_ntp)"
  if [ "$CAN_NTP" = "no" ]; then
    echo "检测到 timedatectl，但系统未安装 NTP 服务（NTP service: n/a）。"
    NEED_INSTALL=true
  else
    echo "启用系统 NTP 同步（timedatectl / systemd-timesyncd）..."
    METHOD="timedatectl / timesyncd"
    rc=0
    sync_with_timedatectl || rc=$?
    if [ "$rc" -eq 0 ]; then
      SYNCED=true
    elif [ "$rc" -eq 3 ]; then
      echo "timedatectl 报告系统未安装 NTP 服务（NTP not supported）。"
      METHOD="none"
      NEED_INSTALL=true
    elif [ "$rc" -eq 2 ]; then
      FAIL_SUMMARY="NTP 同步超时"
      FAIL_REASON="已启用系统 NTP 服务，但在 12 秒内仍未完成同步（System clock synchronized: no），请检查 UDP 123 出站网络。"
    else
      FAIL_REASON="timedatectl 启用 NTP 失败。"
    fi
  fi
else
  NEED_INSTALL=true
fi

if [ "$SYNCED" = false ] && [ "$NEED_INSTALL" = true ]; then
  if command -v ntpdate >/dev/null 2>&1 || command -v sntp >/dev/null 2>&1 || command -v ntpd >/dev/null 2>&1; then
    TRIED_LEGACY=true
    if sync_with_legacy_ntp; then
      SYNCED=true
      NEED_INSTALL=false
    else
      echo "已安装的传统 NTP 客户端校准失败。"
    fi
  fi
fi

if [ "$SYNCED" = false ] && [ "$NEED_INSTALL" = true ]; then
  if [ "$AUTO_INSTALL" = "true" ]; then
    echo "系统缺少可用的 NTP 服务，尝试自动安装 chrony..."
    if install_chrony; then
      METHOD="自动安装 chrony (makestep)"
      rc=0
      sync_with_chrony || rc=$?
      if [ "$rc" -eq 0 ]; then
        SYNCED=true
      elif [ "$rc" -eq 2 ]; then
        FAIL_SUMMARY="NTP 同步超时"
        FAIL_REASON="已安装并启动 chrony，但在 15 秒内未能与上游 NTP 服务器完成同步，请检查 UDP 123 出站网络。"
      else
        FAIL_REASON="已安装 chrony，但服务启动或调整系统时钟失败。"
      fi
    else
      FAIL_SUMMARY="自动安装 NTP 失败"
      FAIL_REASON="系统未安装 NTP 服务，且自动安装 chrony 失败，请手动安装 chrony 或 systemd-timesyncd 后重试。"
    fi
  elif [ "$TRIED_LEGACY" = true ]; then
    FAIL_REASON="传统 NTP 客户端校准失败，且未启用自动安装 chrony。"
  else
    FAIL_SUMMARY="未安装 NTP 服务"
    FAIL_REASON="系统未安装 chrony / systemd-timesyncd / ntpd（NTP service: n/a），请勾选「自动安装 chrony」或手动安装后再校准。"
  fi
fi

if [ "$SYNCED" = true ]; then
  UTC_NOW="$(date -u '+%Y-%m-%d %H:%M:%S UTC')"
  LOCAL_NOW="$(date '+%Y-%m-%d %H:%M:%S %Z')"
  echo "校准完成：本地时间 $LOCAL_NOW（$UTC_NOW）"
  emit_result "时钟校准完成" "ok" "$METHOD" "已同步" ""
  exit 0
fi

if is_container; then
  FAIL_REASON="${FAIL_REASON}（检测到容器环境，若无 CAP_SYS_TIME 权限请在宿主机校准时钟。）"
fi
echo "错误：$FAIL_REASON" >&2
emit_result "$FAIL_SUMMARY" "error" "$METHOD" "未同步" "$FAIL_REASON"
exit 1
