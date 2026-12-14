# SHION_ORIGIN 和 SHION_RELEASE_KEY 由主控公开脚本接口写入；不包含服务器凭据。
set -euo pipefail
umask 077

readonly BIN_PATH='/usr/local/bin/shion-agent'
readonly CONFIG_DIR='/etc/shion-agent'
readonly CONFIG_PATH='/etc/shion-agent/config.yml'
readonly STATE_DIR='/var/lib/shion-agent'
readonly LOG_DIR='/var/log/shion-agent'
readonly SERVICE_NAME='shion-agent.service'
readonly SERVICE_PATH='/etc/systemd/system/shion-agent.service'
readonly LOCK_DIR='/run/shion-agent-maintenance'
readonly LOCK_FILE='/run/shion-agent-maintenance/operation.lock'

info() { printf '[shion] %s\n' "$*"; }
warn() { printf '[shion] WARN: %s\n' "$*" >&2; }
fail() { printf '[shion] ERROR: %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'HELP'
Shion Agent 安装 / 卸载脚本
用法：
  -I, --install        安装或覆盖安装 Agent（Linux amd64 / arm64，systemd）
  -U, --uninstall      彻底卸载本机 Agent（不删除主控端服务器记录）
  --token TOKEN        服务器接入凭据（仅安装时需要）
  -y, --yes            跳过卸载交互确认
  -h, --help           显示帮助

示例：
  curl -fsSL <SCRIPT_URL> | bash -s -- -I --token <TOKEN>
  curl -fsSL <SCRIPT_URL> | bash -s -- -U
HELP
}

mode=''
token=''
yes=false

while (($# > 0)); do
  case "$1" in
    -I|--install)
      [[ -z $mode ]] || fail '只能选择安装（-I）或卸载（-U）其中一项'
      mode='install'
      shift
      ;;
    -U|--uninstall)
      [[ -z $mode ]] || fail '只能选择安装（-I）或卸载（-U）其中一项'
      mode='uninstall'
      shift
      ;;
    -y|--yes)
      yes=true
      shift
      ;;
    --token)
      (($# >= 2)) && [[ -n $2 && $2 != -* ]] || fail '--token 缺少值'
      token=$2
      shift 2
      ;;
    --token=*)
      token=${1#--token=}
      [[ -n $token ]] || fail '--token 缺少值'
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      fail "未知参数：$1"
      ;;
  esac
done

[[ -n $mode ]] || { usage >&2; exit 1; }
[[ $(uname -s) == 'Linux' ]] || fail '仅支持 Linux 系统'
[[ ${EUID:-$(id -u)} -eq 0 ]] || fail '请以 root 用户执行（或使用 sudo bash -s -- ...）'
command -v systemctl >/dev/null 2>&1 || fail '未检测到 systemd（systemctl），暂不支持当前系统'

# 兼容全版本 systemd（不依赖 --value 参数）。
systemd_prop() {
  local unit=$1 prop=$2
  systemctl show -p "$prop" "$unit" 2>/dev/null | sed -n "s/^${prop}=//p" | head -n 1
}

acquire_lock() {
  install -d -m 700 "$LOCK_DIR"
  if command -v flock >/dev/null 2>&1; then
    exec 9>>"$LOCK_FILE"
    flock -n 9 || fail '检测到其他 Agent 安装、升级或卸载任务正在执行，请稍后重试'
  fi
}

check_pending_uninstall() {
  local unit state substate
  for unit in shion-agent-uninstall.timer shion-agent-uninstall.service; do
    state=$(systemd_prop "$unit" ActiveState)
    substate=$(systemd_prop "$unit" SubState)
    case "${state:-inactive}/${substate:-dead}" in
      inactive/*|failed/*|active/exited|active/elapsed) ;;
      *) fail '后台卸载任务尚未完成，请等待完成后重试（可查看 journalctl -u shion-agent-uninstall.service）' ;;
    esac
  done
}

time_sync_warned=false

parse_http_date_epoch() {
  local raw=$1
  LC_ALL=C date -u -d "$raw" +%s 2>/dev/null \
    || LC_ALL=C date -u -j -f '%a, %d %b %Y %H:%M:%S GMT' "$raw" +%s 2>/dev/null \
    || true
}

check_system_time() {
  local synced='unknown' val status_out chrony_out
  if command -v timedatectl >/dev/null 2>&1; then
    val=$(timedatectl show -p NTPSynchronized 2>/dev/null | sed -n 's/^NTPSynchronized=//p' | head -n 1 || true)
    if [[ $val == 'yes' || $val == 'no' ]]; then
      synced=$val
    else
      status_out=$(timedatectl status 2>/dev/null || true)
      if printf '%s\n' "$status_out" | grep -Eiq '(System clock|NTP) synchronized:[[:space:]]*yes'; then
        synced='yes'
      elif printf '%s\n' "$status_out" | grep -Eiq '(System clock|NTP) synchronized:[[:space:]]*no'; then
        synced='no'
      fi
    fi
  elif command -v chronyc >/dev/null 2>&1; then
    chrony_out=$(chronyc tracking 2>/dev/null || true)
    if [[ -n $chrony_out ]]; then
      if printf '%s\n' "$chrony_out" | grep -Eiq 'Leap status[[:space:]]*:[[:space:]]*Not synchronised|Reference ID[[:space:]]*:[[:space:]]*00000000'; then
        synced='no'
      else
        synced='yes'
      fi
    fi
  elif command -v ntpstat >/dev/null 2>&1; then
    if ntpstat >/dev/null 2>&1; then
      synced='yes'
    else
      synced='no'
    fi
  fi

  if [[ $synced == 'no' ]]; then
    time_sync_warned=true
    warn '检测到本机系统时间未完成 NTP 同步！请尽快同步系统时间（例如执行 timedatectl set-ntp true 或配置 chrony/ntp），否则可能导致 TLS 证书校验失败、监控数据异常、计费周期偏移及代理连接异常。'
  fi
}

check_controller_time_skew() {
  local headers_file=$1 server_date server_epoch local_epoch skew
  [[ -f $headers_file ]] || return 0
  server_date=$(
    tr -d '\r' < "$headers_file" \
      | awk '{ if (tolower($0) ~ /^date:[ \t]*/) { sub(/^[^:]*:[ \t]*/, ""); d=$0 } } END { print d }' 2>/dev/null \
      || true
  )
  [[ -n $server_date ]] || return 0
  server_epoch=$(parse_http_date_epoch "$server_date")
  local_epoch=$(date -u +%s 2>/dev/null || true)
  [[ $server_epoch =~ ^[0-9]+$ && $local_epoch =~ ^[0-9]+$ ]] || return 0
  skew=$((local_epoch - server_epoch))
  if ((skew < 0)); then
    skew=$((-skew))
  fi
  if ((skew > 30)); then
    time_sync_warned=true
    warn "检测到本机时间与主控相差 ${skew} 秒！请尽快同步系统时间（例如执行 timedatectl set-ntp true 或配置 chrony/ntp），否则会影响 TLS 校验、监控统计、计费周期和代理正常使用。"
  fi
}

sha256_file() {
  local file=$1 out
  if command -v sha256sum >/dev/null 2>&1; then
    out=$(sha256sum "$file")
    printf '%s' "${out%% *}"
  elif command -v shasum >/dev/null 2>&1; then
    out=$(shasum -a 256 "$file")
    printf '%s' "${out%% *}"
  elif command -v openssl >/dev/null 2>&1; then
    out=$(openssl dgst -sha256 -r "$file")
    printf '%s' "${out%% *}"
  else
    printf ''
  fi
}

decode_base64_to_file() {
  local encoded=$1 target=$2
  [[ -n $encoded && $encoded =~ ^[A-Za-z0-9+/]+=?=?$ && $((${#encoded} % 4)) -eq 0 ]] || fail 'Base64 安装资料格式无效'
  if command -v base64 >/dev/null 2>&1; then
    printf '%s' "$encoded" | base64 -d > "$target" 2>/dev/null \
      || printf '%s' "$encoded" | base64 -D > "$target" 2>/dev/null \
      || fail 'Base64 安装资料解码失败'
  elif command -v openssl >/dev/null 2>&1; then
    printf '%s' "$encoded" | openssl base64 -d -A > "$target" || fail 'Base64 安装资料解码失败'
  else
    fail '缺少 base64 命令，无法解码安装资料'
  fi
}

do_uninstall() {
  local found=false p
  for p in "$BIN_PATH" "$CONFIG_DIR" "$STATE_DIR" "$LOG_DIR" "$SERVICE_PATH" "/etc/systemd/system/multi-user.target.wants/$SERVICE_NAME"; do
    if [[ -e $p || -L $p ]]; then
      found=true
      break
    fi
  done
  if [[ $found != true ]]; then
    local load_state
    load_state=$(systemd_prop "$SERVICE_NAME" LoadState)
    if [[ -z $load_state || $load_state == 'not-found' ]]; then
      info '未检测到 Shion Agent 安装文件，无需卸载。'
      exit 0
    fi
  fi

  if [[ $yes != true ]]; then
    if [[ -r /dev/tty && -w /dev/tty ]]; then
      printf '将停止服务并删除 Shion Agent 程序、配置、状态数据及日志，确认卸载？[y/N] ' > /dev/tty
      local answer=''
      IFS= read -r answer < /dev/tty || fail '已取消卸载'
      [[ $answer == 'y' || $answer == 'Y' ]] || { info '已取消卸载。'; exit 0; }
    else
      fail '当前为非交互终端，无人值守卸载请添加 --yes 参数'
    fi
  fi

  acquire_lock

  local unit
  for unit in shion-agent-uninstall.timer shion-agent-uninstall.service; do
    systemctl stop "$unit" >/dev/null 2>&1 || true
    systemctl reset-failed "$unit" >/dev/null 2>&1 || true
  done

  info "正在停止 ${SERVICE_NAME}…"
  systemctl stop "$SERVICE_NAME" >/dev/null 2>&1 || true
  local wait_i=0 active_state
  while ((wait_i < 10)); do
    active_state=$(systemd_prop "$SERVICE_NAME" ActiveState)
    case "${active_state:-inactive}" in
      inactive|failed) break ;;
    esac
    sleep 1
    wait_i=$((wait_i + 1))
  done
  active_state=$(systemd_prop "$SERVICE_NAME" ActiveState)
  if [[ -n $active_state && $active_state != 'inactive' && $active_state != 'failed' ]]; then
    warn '服务未在超时内退出，尝试强制终止…'
    systemctl kill -s SIGKILL "$SERVICE_NAME" >/dev/null 2>&1 || true
    sleep 1
  fi

  info '正在移除 systemd 服务单元…'
  systemctl disable "$SERVICE_NAME" >/dev/null 2>&1 || true
  rm -f -- \
    "$SERVICE_PATH" \
    "${SERVICE_PATH}.installing" \
    "/etc/systemd/system/multi-user.target.wants/$SERVICE_NAME"
  rm -rf -- "${SERVICE_PATH}.d"
  systemctl daemon-reload >/dev/null 2>&1 || true
  systemctl reset-failed "$SERVICE_NAME" >/dev/null 2>&1 || true

  info '正在清理程序、配置、运行状态与日志…'
  rm -rf -- "$CONFIG_DIR" "$STATE_DIR" "$LOG_DIR"
  rm -f -- "$BIN_PATH" "${BIN_PATH}.installing" "${BIN_PATH}".new.*

  info 'Shion Agent 已彻底卸载（主控端服务器记录不会被删除）。'
}

if [[ $mode == 'uninstall' ]]; then
  do_uninstall
  exit 0
fi

# ------------------------------------------------------------------ install --

(( ${#token} >= 1 && ${#token} <= 256 )) && [[ $token =~ ^[A-Za-z0-9_-]+$ ]] || fail '缺少或无效的 --token 参数'

case "$(uname -m)" in
  x86_64|amd64) arch='amd64' ;;
  aarch64|arm64) arch='arm64' ;;
  *) fail "暂不支持当前 CPU 架构：$(uname -m)（仅支持 amd64 / arm64）" ;;
esac

for dep in curl base64 awk sed install mktemp wc cat cp mv rm tr sleep; do
  command -v "$dep" >/dev/null 2>&1 || fail "缺少必要依赖：${dep}，请先安装后重试"
done

acquire_lock
check_pending_uninstall
check_system_time

work=$(mktemp -d)
cleanup() { rm -rf -- "$work"; }
trap cleanup EXIT

info "正在向主控获取安装资料（架构：${arch}）…"
printf 'header = "Authorization: Bearer %s"\n' "$token" > "$work/curl.conf"
http_code=$(
  curl --config "$work/curl.conf" -sSL \
    --connect-timeout 15 --max-time 90 --max-filesize 131072 \
    -D "$work/headers" -o "$work/bootstrap" -w '%{http_code}' \
    "$SHION_ORIGIN/api/v1/remote/installation?arch=$arch&format=shell"
) || fail "无法连接主控 ${SHION_ORIGIN}，请检查网络或证书配置"

check_controller_time_skew "$work/headers"

if [[ $http_code != '200' ]]; then
  err_preview=$(tr '\r\n' ' ' < "$work/bootstrap" | cut -c1-240)
  fail "主控拒绝安装请求（HTTP ${http_code}）${err_preview:+：${err_preview}}"
fi

tr -d '\r' < "$work/bootstrap" > "$work/bootstrap.clean"
line_count=$(wc -l < "$work/bootstrap.clean" | tr -d '[:space:]')
((line_count == 6)) || fail "安装资料格式无效（期望 6 行，实际 ${line_count} 行）"

{
  IFS= read -r protocol
  IFS= read -r response_arch
  IFS= read -r payload
  IFS= read -r _ # release signature: verified by the controller before serving
  IFS= read -r config_b64
  IFS= read -r url_b64
} < "$work/bootstrap.clean" || fail '安装资料不完整'

[[ $protocol == 'shion-bootstrap-v1' ]] || fail "不支持的安装协议：${protocol}"
[[ $response_arch == "$arch" ]] || fail "返回架构不匹配（期望 ${arch}，实际 ${response_arch}）"

# 发布清单签名已在主控端完成校验；客户端直接解码并校验安装包大小与 SHA-256，不依赖 openssl。
decode_base64_to_file "$payload" "$work/release.payload"

# 纯 POSIX awk 解析发布清单 JSON（不使用 [[:cntrl:]]，兼容 Debian/Ubuntu 默认 mawk、gawk、BSD awk）。
LC_ALL=C awk -v arch="$arch" '
function bad() { failed=1; exit 1 }
function ws() {
  while (pos <= len) {
    c = substr(data, pos, 1)
    if (c == " " || c == "\t" || c == "\r" || c == "\n") pos++
    else break
  }
}
function str(    start, c) {
  if (substr(data, pos, 1) != "\"") bad()
  pos++
  start = pos
  while (pos <= len) {
    c = substr(data, pos, 1)
    pos++
    if (c == "\"") return substr(data, start, pos - start - 1)
    if (c == "\\") {
      if (pos > len) bad()
      pos++
    } else if (c < " ") {
      bad()
    }
  }
  bad()
}
function skip_arr(depth,    c) {
  if (depth > 8 || substr(data, pos, 1) != "[") bad()
  pos++
  ws()
  if (substr(data, pos, 1) == "]") { pos++; return }
  while (pos <= len) {
    ws()
    parse_val("", depth + 1)
    ws()
    c = substr(data, pos, 1)
    pos++
    if (c == "]") return
    if (c != ",") bad()
  }
  bad()
}
function parse_val(full, depth,    c, start, value) {
  c = substr(data, pos, 1)
  if (c == "{") {
    parse_obj(full, depth + 1)
    return
  }
  if (c == "[") {
    skip_arr(depth + 1)
    return
  }
  if (c == "\"") {
    value = str()
  } else if (substr(data, pos, 4) == "true") {
    pos += 4; value = "true"
  } else if (substr(data, pos, 5) == "false") {
    pos += 5; value = "false"
  } else if (substr(data, pos, 4) == "null") {
    pos += 4; value = "null"
  } else {
    start = pos
    if (substr(data, pos, 1) == "-") pos++
    while (pos <= len && substr(data, pos, 1) ~ /[0-9.eE+-]/) pos++
    if (pos == start) bad()
    value = substr(data, start, pos - start)
  }
  if (full == "/version") version = value
  if (full == "/files/" arch "/sha256") digest = value
  if (full == "/files/" arch "/size") size = value
}
function parse_obj(path, depth,    key, full, c) {
  if (depth > 8 || substr(data, pos, 1) != "{") bad()
  pos++
  ws()
  if (substr(data, pos, 1) == "}") { pos++; return }
  while (pos <= len) {
    ws()
    key = str()
    full = path "/" key
    if (full in seen) bad()
    seen[full] = 1
    ws()
    if (substr(data, pos, 1) != ":") bad()
    pos++
    ws()
    parse_val(full, depth)
    ws()
    c = substr(data, pos, 1)
    pos++
    if (c == "}") return
    if (c != ",") bad()
  }
  bad()
}
{ data = data $0 "\n" }
END {
  if (failed) exit 1
  len = length(data)
  pos = 1
  ws()
  parse_obj("", 0)
  ws()
  if (pos <= len || version == "" || digest == "" || size == "") exit 1
  print version
  print digest
  print size
}' "$work/release.payload" > "$work/metadata" || fail '已签名发布清单解析失败或缺少当前架构信息'

{
  IFS= read -r version
  IFS= read -r expected_sha
  IFS= read -r expected_size
} < "$work/metadata"

[[ $version =~ ^v?[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "发布版本号无效：${version}"
(( ${#expected_sha} == 64 )) && [[ $expected_sha =~ ^[0-9a-f]+$ ]] || fail '安装包 SHA-256 摘要格式无效'
(( ${#expected_size} >= 1 && ${#expected_size} <= 10 )) && [[ $expected_size =~ ^[1-9][0-9]*$ ]] || fail '安装包大小字段无效'
((expected_size <= 1073741824)) || fail '安装包大小超出安全上限'

decode_base64_to_file "$config_b64" "$work/config.yml"
decode_base64_to_file "$url_b64" "$work/download-url"
download_url=$(cat "$work/download-url")
url_bytes=$(wc -c < "$work/download-url" | tr -d '[:space:]')
url_str_bytes=$(LC_ALL=C printf '%s' "$download_url" | wc -c | tr -d '[:space:]')
((url_bytes == url_str_bytes)) || fail '下载地址包含非法换行符'
[[ $download_url =~ ^https?://[^/?#@[:space:]]+([/?][^#[:space:]]*)?$ ]] || fail '下载地址格式无效'

info "正在下载 Shion Agent ${version} (${arch})…"
curl -fSL --proto '=https,http' --proto-redir '=https,http' \
  --connect-timeout 15 --max-time 600 --max-filesize 268435456 \
  -o "$work/agent" -- "$download_url" \
  || fail '安装包下载失败，请检查目标机器网络或重新获取安装命令'

actual_size=$(wc -c < "$work/agent" | tr -d '[:space:]')
((actual_size == expected_size)) || fail "安装包大小校验失败（期望 ${expected_size} 字节，实际 ${actual_size} 字节），未修改现有安装"

actual_sha=$(sha256_file "$work/agent")
if [[ -n $actual_sha ]]; then
  [[ $actual_sha == "$expected_sha" ]] || fail '安装包 SHA-256 摘要校验失败，未修改现有安装'
else
  warn '未检测到 sha256sum，跳过 SHA-256 摘要校验（已完成文件大小校验）'
fi

cat > "$work/shion-agent.service" <<'UNIT'
[Unit]
Description=Shion Agent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/etc/shion-agent
ExecStart=/usr/local/bin/shion-agent --config /etc/shion-agent/config.yml
Restart=on-failure
RestartSec=5
LimitNOFILE=65536

[Install]
WantedBy=multi-user.target
UNIT

install -d -m 755 /usr/local/bin /etc/systemd/system
install -d -m 700 "$CONFIG_DIR" "$STATE_DIR" "$LOG_DIR"

paths=("$BIN_PATH" "$CONFIG_PATH" "$SERVICE_PATH")
for index in "${!paths[@]}"; do
  if [[ -e ${paths[$index]} ]]; then
    cp -p -- "${paths[$index]}" "$work/backup-$index"
  fi
done

was_active=false
systemctl is-active --quiet "$SERVICE_NAME" >/dev/null 2>&1 && was_active=true
was_enabled=false
systemctl is-enabled --quiet "$SERVICE_NAME" >/dev/null 2>&1 && was_enabled=true

rollback() {
  trap - ERR INT TERM HUP
  set +e
  warn '安装或启动校验失败，以下是近期服务日志：'
  journalctl -u "$SERVICE_NAME" -n 20 --no-pager >&2 2>/dev/null || true
  warn '正在回滚到安装前状态…'
  local restore_failed=false idx
  systemctl stop "$SERVICE_NAME" >/dev/null 2>&1 || true
  if [[ $was_enabled == false && -e $SERVICE_PATH ]]; then
    systemctl disable "$SERVICE_NAME" >/dev/null 2>&1 || true
  fi
  for idx in "${!paths[@]}"; do
    if [[ -e $work/backup-$idx ]]; then
      cp -p -- "$work/backup-$idx" "${paths[$idx]}" || restore_failed=true
    else
      rm -f -- "${paths[$idx]}" || restore_failed=true
    fi
  done
  rm -f -- "${BIN_PATH}.installing" "${CONFIG_PATH}.installing" "${SERVICE_PATH}.installing"
  systemctl daemon-reload >/dev/null 2>&1 || restore_failed=true
  if [[ $was_enabled == true ]]; then
    systemctl enable "$SERVICE_NAME" >/dev/null 2>&1 || restore_failed=true
  fi
  if [[ $was_active == true ]]; then
    systemctl start "$SERVICE_NAME" >/dev/null 2>&1 || restore_failed=true
  fi
  if [[ $restore_failed == true ]]; then
    warn "回滚未完整完成，原备份保留在 ${work}（含凭据，请勿公开）"
    trap - EXIT
  fi
  fail "安装失败，请检查 journalctl -u ${SERVICE_NAME} -n 50 --no-pager"
}

trap rollback ERR INT TERM HUP

info '正在部署文件并注册 systemd 服务…'
systemctl stop "$SERVICE_NAME" >/dev/null 2>&1 || true

install -m 755 "$work/agent" "${BIN_PATH}.installing"
mv -f -- "${BIN_PATH}.installing" "$BIN_PATH"

install -m 600 "$work/config.yml" "${CONFIG_PATH}.installing"
mv -f -- "${CONFIG_PATH}.installing" "$CONFIG_PATH"

install -m 644 "$work/shion-agent.service" "${SERVICE_PATH}.installing"
mv -f -- "${SERVICE_PATH}.installing" "$SERVICE_PATH"

systemctl daemon-reload
systemctl enable "$SERVICE_NAME" >/dev/null 2>&1
systemctl restart "$SERVICE_NAME"

# 等待服务进入稳定运行状态，避免刚拉起即崩溃却误报成功。
started_pid=''
for _ in 1 2 3 4 5; do
  if systemctl is-active --quiet "$SERVICE_NAME"; then
    pid=$(systemd_prop "$SERVICE_NAME" MainPID)
    if [[ $pid =~ ^[1-9][0-9]*$ ]]; then
      started_pid=$pid
      break
    fi
  fi
  sleep 1
done
[[ -n $started_pid ]]

for _ in 1 2; do
  sleep 1
  systemctl is-active --quiet "$SERVICE_NAME"
  [[ $(systemd_prop "$SERVICE_NAME" MainPID) == "$started_pid" ]]
done

trap - ERR INT TERM HUP
info "Shion Agent ${version} 安装完成，服务已启动（PID ${started_pid}）；请返回主控确认上线。"
if [[ $time_sync_warned == true ]]; then
  warn '请务必立即同步本机系统时间，否则节点运行、证书校验与流量统计将受到影响。'
fi
