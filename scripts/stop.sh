#!/usr/bin/env bash
# 优雅停止 Shion 主控服务（默认保留容器与数据卷，绝不删除持久化数据）。
# 兼容源码目录（scripts/stop.sh）与发布压缩包目录（./stop.sh）。
set -Eeuo pipefail

fail() { printf '%s\n' "$*" >&2; exit 1; }
usage_error() { printf '%s\n' "$*" >&2; exit 2; }

usage() {
  cat <<'EOF'
Usage: ./stop.sh [OPTIONS]

优雅停止 Shion 主控服务（不删除 data/ 与 logs/ 数据）。

Options:
  --down             停止并移除容器与网络（docker compose down --remove-orphans，保留数据目录）
  --timeout <sec>    等待优雅退出的超时秒数（默认沿用 compose.yaml 的 60 秒）
  -h, --help         显示帮助
EOF
}

valid_range() {
  [[ $1 =~ ^[0-9]+$ ]] && ((10#$1 >= $2 && 10#$1 <= $3))
}

remove_containers=false
timeout=''

while (($# > 0)); do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --down) remove_containers=true; shift ;;
    --timeout)
      (($# >= 2)) || usage_error '--timeout 缺少参数值。'
      timeout=$2; shift 2 ;;
    *) usage >&2; usage_error "未知参数：$1" ;;
  esac
done

if [[ -n $timeout ]]; then
  valid_range "$timeout" 1 600 ||
    usage_error "超时秒数无效：${timeout}（须为 1-600 的整数）。"
fi

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
if [[ -f $script_dir/../compose.yaml && -f $script_dir/../.env.example ]]; then
  root=$(cd -- "$script_dir/.." && pwd)
elif [[ -f $script_dir/compose.yaml ]]; then
  root=$script_dir
else
  fail '未找到 compose.yaml，请在完整源码或发布部署目录中运行。'
fi

command -v docker >/dev/null 2>&1 || fail '未检测到 docker 命令，请先安装 Docker。'
(cd "$root" && docker compose version >/dev/null 2>&1) || fail '未检测到可用的 docker compose v2 插件。'

if [[ $remove_containers == true ]]; then
  printf '正在停止并移除 Shion 容器与网络…\n'
  if [[ -n $timeout ]]; then
    (cd "$root" && docker compose down --remove-orphans --timeout "$timeout")
  else
    (cd "$root" && docker compose down --remove-orphans)
  fi
else
  printf '正在优雅停止 Shion 服务…\n'
  if [[ -n $timeout ]]; then
    (cd "$root" && docker compose stop --timeout "$timeout")
  else
    (cd "$root" && docker compose stop)
  fi
fi

printf 'Shion 服务已停止（持久化目录 %s/data 与 %s/logs 已保留）。\n' "$root" "$root"
