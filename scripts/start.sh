#!/usr/bin/env bash
# 启动 Shion 主控容器并等待健康检查就绪。
# 兼容源码目录（scripts/start.sh）与发布压缩包目录（./start.sh）。
set -Eeuo pipefail

# 发布包由 scripts/build-release.sh 按目标镜像仓库写入 <repo>:latest（默认 sokacho/shion:latest）。
readonly SHION_IMAGE_DEFAULT='sokacho/shion:latest' # release-image

fail() { printf '%s\n' "$*" >&2; exit 1; }
usage_error() { printf '%s\n' "$*" >&2; exit 2; }

usage() {
  cat <<'EOF'
Usage: ./start.sh [OPTIONS]

启动 Shion 主控服务并等待容器健康检查通过。

Options:
  --pull             启动前先拉取最新镜像（docker compose pull）
  --no-wait          启动后直接返回，不等待健康检查通过
  --timeout <sec>    等待健康检查就绪的超时秒数（默认 90）
  -h, --help         显示帮助
EOF
}

valid_range() {
  [[ $1 =~ ^[0-9]+$ ]] && ((10#$1 >= $2 && 10#$1 <= $3))
}

env_value() {
  [[ -f $1 ]] || return 0
  grep -E "^$2=" "$1" | tail -n 1 | cut -d= -f2- || true
}

normalize_route_prefix() {
  local value=${1#/}
  printf '%s' "${value%/}"
}

valid_ipv4() {
  local IFS=. part
  local -a parts=()
  [[ $1 =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || return 1
  read -r -a parts <<< "$1"
  ((${#parts[@]} == 4)) || return 1
  for part in "${parts[@]}"; do
    ((10#$part >= 0 && 10#$part <= 255)) || return 1
  done
}

valid_ipv6() {
  [[ $1 == *:* && $1 =~ ^[0-9A-Fa-f:]+$ && ${#1} -le 45 ]]
}

valid_ip() {
  valid_ipv4 "$1" || valid_ipv6 "$1"
}

detect_public_ip() {
  local url raw=''
  for url in \
    'https://api4.ipify.org' \
    'https://ipv4.icanhazip.com' \
    'https://ifconfig.me/ip' \
    'https://api64.ipify.org'; do
    if command -v curl >/dev/null 2>&1; then
      raw=$(curl -fsS --connect-timeout 2 --max-time 3 "$url" 2>/dev/null || true)
    elif command -v wget >/dev/null 2>&1; then
      raw=$(wget -qO- --timeout=3 --tries=1 "$url" 2>/dev/null || true)
    else
      return 1
    fi
    raw=$(printf '%s' "$raw" | tr -d '[:space:]')
    if valid_ip "$raw"; then
      printf '%s' "$raw"
      return 0
    fi
  done
  return 1
}

detect_origin() {
  local port=$1 host_address=''
  host_address=$(detect_public_ip || true)
  if [[ -z $host_address ]]; then
    host_address=$(hostname -I 2>/dev/null | awk '{print $1}' || true)
  fi
  if [[ -z $host_address ]] && command -v ipconfig >/dev/null 2>&1; then
    host_address=$(ipconfig getifaddr en0 2>/dev/null || true)
  fi
  host_address=${host_address:-localhost}
  [[ $host_address != *:* ]] || host_address="[$host_address]"
  if [[ $port == 80 ]]; then
    printf 'http://%s' "$host_address"
  else
    printf 'http://%s:%s' "$host_address" "$port"
  fi
}

wait_healthy() {
  local root=$1 timeout=$2 elapsed=0 cid='' state='' health=''
  while ((elapsed < timeout)); do
    cid=$(cd "$root" && docker compose ps -q shion 2>/dev/null || true)
    if [[ -n $cid ]]; then
      state=$(docker inspect --format '{{.State.Status}}' "$cid" 2>/dev/null || true)
      health=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$cid" 2>/dev/null || true)
      if [[ $health == healthy ]]; then
        return 0
      fi
      if [[ $state == exited || $state == dead || $state == restarting || $health == unhealthy ]]; then
        printf 'Shion 容器启动失败（状态=%s，健康检查=%s）。最近日志：\n' "$state" "$health" >&2
        (cd "$root" && docker compose logs --tail 60 shion) >&2 || true
        return 1
      fi
    fi
    sleep 2
    elapsed=$((elapsed + 2))
  done
  printf '等待 Shion 健康检查超时（%s 秒，当前状态=%s，健康检查=%s）。最近日志：\n' "${timeout}" "${state:-unknown}" "${health:-unknown}" >&2
  (cd "$root" && docker compose logs --tail 60 shion) >&2 || true
  return 1
}

pull_first=false
wait_ready=true
timeout=90

while (($# > 0)); do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --pull) pull_first=true; shift ;;
    --no-wait) wait_ready=false; shift ;;
    --timeout)
      (($# >= 2)) || usage_error '--timeout 缺少参数值。'
      timeout=$2; shift 2 ;;
    *) usage >&2; usage_error "未知参数：$1" ;;
  esac
done

valid_range "$timeout" 5 600 ||
  usage_error "超时秒数无效：${timeout}（须为 5-600 的整数）。"

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
if [[ -f $script_dir/../compose.yaml && -f $script_dir/../.env.example ]]; then
  root=$(cd -- "$script_dir/.." && pwd)
elif [[ -f $script_dir/compose.yaml ]]; then
  root=$script_dir
else
  fail '未找到 compose.yaml，请在完整源码或发布部署目录中运行。'
fi

[[ -f $root/.env && ! -L $root/.env ]] || fail '未找到 .env，请先运行 ./setup.sh 完成初始化。'
command -v docker >/dev/null 2>&1 || fail '未检测到 docker 命令，请先安装 Docker。'
(cd "$root" && docker compose version >/dev/null 2>&1) || fail '未检测到可用的 docker compose v2 插件。'

if [[ $pull_first == true ]]; then
  printf '正在拉取最新镜像…\n'
  (cd "$root" && docker compose pull)
fi

printf '正在启动 Shion 服务…\n'
(cd "$root" && docker compose up -d)

if [[ $wait_ready == true ]]; then
  printf '正在等待 Shion 健康检查通过（最长 %s 秒）…\n' "${timeout}"
  wait_healthy "$root" "$timeout" || exit 1
fi

cid=$(cd "$root" && docker compose ps -q shion 2>/dev/null || true)
version=''
if [[ -n $cid ]]; then
  version=$(docker inspect --format '{{index .Config.Labels "org.opencontainers.image.version"}}' "$cid" 2>/dev/null || true)
fi
effective_image=$(env_value "$root/.env" SHION_IMAGE)
effective_db=$(env_value "$root/.env" SHION_DATABASE_TYPE)
effective_port=$(env_value "$root/.env" SHION_PORT)
effective_port=${effective_port:-29880}
effective_prefix=$(normalize_route_prefix "$(env_value "$root/.env" SHION_ROUTE_PREFIX)")
origin=$(detect_origin "$effective_port")

printf '\nShion 已启动！\n'
[[ -z $version ]] || printf '  版本：    %s\n' "$version"
printf '  镜像：    %s\n  数据库：  %s\n  端口：    %s -> 29880\n' \
  "${effective_image:-$SHION_IMAGE_DEFAULT}" "${effective_db:-sqlite}" "$effective_port"
if [[ -n $effective_prefix ]]; then
  printf '  伪装站点：%s/\n  真实主控：%s/%s/\n' "$origin" "$origin" "$effective_prefix"
else
  printf '  主控入口：%s/\n' "$origin"
fi
