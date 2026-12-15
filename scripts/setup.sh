#!/usr/bin/env bash
# Shion 主控部署初始化：生成 .env（随机密钥、数据库口令与主控路由前缀）。
# 只依赖 bash 与 coreutils（od、awk、grep、ln、find），部署机无需 Python。
# 已有 .env 时保留原配置；已有运行数据却缺少 .env 时拒绝生成新凭据。
set -Eeuo pipefail
umask 077

# 发布包由 scripts/build-release.sh 按目标镜像仓库写入 <repo>:latest（默认 sokacho/shion:latest）。
readonly SHION_IMAGE_DEFAULT='sokacho/shion:latest' # release-image
readonly DEFAULT_PORT='29880'
readonly RESERVED_PREFIXES='api v1 s f r portal assets sub-source _shion_health docs redoc openapi.json favicon.svg'

fail() { printf '%s\n' "$*" >&2; exit 1; }
usage_error() { printf '%s\n' "$*" >&2; exit 2; }

usage() {
  cat <<EOF
Usage: ./setup.sh [OPTIONS]

交互式初始化 Shion 主控部署目录（生成 .env，自动生成随机密钥与主控随机路由后缀）。
已有 .env 时默认保留原配置，不覆盖已有密钥与路由后缀。
镜像：${SHION_IMAGE_DEFAULT}，单端口默认映射 ${DEFAULT_PORT} -> 29880。

Options:
  --db <postgresql|sqlite>       数据库类型（postgresql 为内置 PostgreSQL 18 容器，sqlite 为单容器部署）
  --port <1-65535>               宿主机单端口映射（默认 ${DEFAULT_PORT}，对应容器端口 29880）
  --route-prefix <slug>          开启并指定主控路由前缀（12-64 位字母/数字/_/-；未传时默认开启并自动生成）
  --no-route-prefix              关闭主控路由前缀（根路径 / 直接进入主控，写入 SHION_ROUTE_PREFIX=）
  --tz <timezone>                时区（默认 Asia/Shanghai）
  --origin <http(s)://host[:p]>  展示用访问地址（可选）
  -y, --non-interactive          非交互模式，直接使用参数或默认值
  -h, --help                     显示帮助
EOF
}

# ------------------------------------------------------------------ helpers --

random_hex() { od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; }

# Unbiased [a-z0-9] slug: bytes >= 252 (= 7 * 36) are rejected before taking mod 36.
random_slug() {
  local alphabet=abcdefghijklmnopqrstuvwxyz0123456789 out='' byte
  while ((${#out} < $1)); do
    for byte in $(od -An -N64 -tu1 /dev/urandom); do
      ((byte < 252)) || continue
      out+=${alphabet:byte%36:1}
      ((${#out} < $1)) || break
    done
  done
  printf '%s' "$out"
}

normalize_db() {
  case "$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')" in
    postgresql|postgres|pg) printf 'postgresql' ;;
    sqlite|sqlite3) printf 'sqlite' ;;
    *) return 1 ;;
  esac
}

valid_port() { [[ $1 =~ ^[0-9]+$ ]] && ((10#$1 >= 1 && 10#$1 <= 65535)); }

normalize_route_prefix() {
  local value=${1#/}
  printf '%s' "${value%/}"
}

valid_route_prefix() {
  local value lowered reserved
  value=$(normalize_route_prefix "$1")
  [[ $value =~ ^[A-Za-z0-9][A-Za-z0-9_-]{11,63}$ ]] || return 1
  lowered=$(printf '%s' "$value" | tr '[:upper:]' '[:lower:]')
  for reserved in $RESERVED_PREFIXES; do
    [[ $lowered != "$reserved" ]] || return 1
  done
}

valid_tz() { [[ $1 =~ ^[A-Za-z0-9._/+:-]+$ ]]; }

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

# Last KEY=value of a dotenv file (empty when absent).
env_value() {
  [[ -f $1 ]] || return 0
  grep -E "^$2=" "$1" | tail -n 1 | cut -d= -f2- || true
}

render_env() {
  local db_type=$1 image=$2 port=$3 timezone=$4 prefix=$5 secret=$6 pg_password=$7
  if [[ $db_type == postgresql ]]; then
    cat <<EOF
# 由 setup.sh 生成；已有运行数据时切勿丢失或随意替换 SHION_SECRET_KEY 与数据库凭据。
COMPOSE_FILE=compose.yaml:compose.postgres.yaml
SHION_IMAGE=${image}
SHION_PORT=${port}
TZ=${timezone}

SHION_SERVER_LISTEN=0.0.0.0
SHION_SERVER_PORT=29880
SHION_ROUTE_PREFIX=${prefix}
SHION_DATA_DIR=data
SHION_TRUSTED_PROXIES=
SHION_SHUTDOWN_TIMEOUT=3s

SHION_SECRET_KEY=${secret}
SHION_TOKEN_TTL=24h

SHION_DATABASE_TYPE=postgresql
POSTGRES_HOST=postgres
POSTGRES_PORT=5432
POSTGRES_DB=shion
POSTGRES_USER=shion
POSTGRES_PASSWORD=${pg_password}
POSTGRES_SSLMODE=disable

SHION_LOG_ACCESS_LOG=false
SHION_LOG_LEVEL=INFO
SHION_LOG_CONSOLE=true
SHION_LOG_FILE=logs/shion.log
SHION_LOG_ROTATION=10 MB
SHION_LOG_RETENTION=14 days
SHION_WORKER_ID=0
EOF
  else
    cat <<EOF
# 由 setup.sh 生成；SQLite 单容器模式仅加载 compose.yaml，已有运行数据时切勿丢失 SHION_SECRET_KEY。
COMPOSE_FILE=compose.yaml
SHION_IMAGE=${image}
SHION_PORT=${port}
TZ=${timezone}

SHION_SERVER_LISTEN=0.0.0.0
SHION_SERVER_PORT=29880
SHION_ROUTE_PREFIX=${prefix}
SHION_DATA_DIR=data
SHION_TRUSTED_PROXIES=
SHION_SHUTDOWN_TIMEOUT=3s

SHION_SECRET_KEY=${secret}
SHION_TOKEN_TTL=24h

SHION_DATABASE_TYPE=sqlite
SHION_SQLITE_PATH=shion.db

SHION_LOG_ACCESS_LOG=false
SHION_LOG_LEVEL=INFO
SHION_LOG_CONSOLE=true
SHION_LOG_FILE=logs/shion.log
SHION_LOG_ROTATION=10 MB
SHION_LOG_RETENTION=14 days
SHION_WORKER_ID=0
EOF
  fi
}

# ---------------------------------------------------------------- arguments --

db_type=''
host_port=''
route_prefix=''
route_prefix_mode=''
timezone_val=''
access_origin=''
non_interactive=false

while (($# > 0)); do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --db)
      (($# >= 2)) || usage_error '--db 缺少参数值。'
      db_type=$2; shift 2 ;;
    --port)
      (($# >= 2)) || usage_error '--port 缺少参数值。'
      host_port=$2; shift 2 ;;
    --route-prefix)
      (($# >= 2)) || usage_error '--route-prefix 缺少参数值。'
      if [[ -z $2 ]]; then
        [[ $route_prefix_mode != on ]] || usage_error '--route-prefix 与关闭路由前缀参数不能同时使用。'
        route_prefix='' route_prefix_mode=off
      else
        [[ $route_prefix_mode != off ]] || usage_error '--route-prefix 与 --no-route-prefix 不能同时使用。'
        route_prefix=$2 route_prefix_mode=on
      fi
      shift 2 ;;
    --no-route-prefix)
      [[ $route_prefix_mode != on ]] || usage_error '--route-prefix 与 --no-route-prefix 不能同时使用。'
      route_prefix='' route_prefix_mode=off; shift ;;
    --tz)
      (($# >= 2)) || usage_error '--tz 缺少参数值。'
      timezone_val=$2; shift 2 ;;
    --origin)
      (($# >= 2)) || usage_error '--origin 缺少参数值。'
      access_origin=$2; shift 2 ;;
    -y|--non-interactive) non_interactive=true; shift ;;
    *) usage >&2; usage_error "未知参数：$1" ;;
  esac
done
[[ -t 0 ]] || non_interactive=true

if [[ -n $db_type ]]; then
  requested_db=$db_type
  db_type=$(normalize_db "$requested_db") || usage_error "不支持的数据库类型：${requested_db}（仅支持 postgresql 或 sqlite）。"
fi
if [[ -n $host_port ]] && ! valid_port "$host_port"; then
  usage_error "端口无效：${host_port}（须为 1-65535）。"
fi
if [[ -n $route_prefix ]]; then
  route_prefix=$(normalize_route_prefix "$route_prefix")
  valid_route_prefix "$route_prefix" || usage_error "主控路由后缀无效：${route_prefix}（须为 12-64 位单段路径，仅支持字母、数字、下划线与短横线，且不能使用保留路径）。"
fi
if [[ -n $timezone_val ]] && ! valid_tz "$timezone_val"; then
  usage_error "时区格式无效：${timezone_val}（例如 Asia/Shanghai 或 UTC）。"
fi
if [[ -n $access_origin ]]; then
  access_origin=${access_origin%/}
  origin_pattern='^https?://([A-Za-z0-9][A-Za-z0-9.-]*|\[[0-9A-Fa-f:]+\])(:[0-9]{1,5})?$'
  [[ $access_origin =~ $origin_pattern ]] || usage_error '访问地址须为 http(s)://host[:port]，不能包含路径、凭据或查询参数。'
fi

# ------------------------------------------------------------------- layout --

# 源码目录位于 scripts/ 下；发布压缩包位于部署根目录。
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
if [[ -f $script_dir/../.env.example && -f $script_dir/../compose.yaml ]]; then
  root=$(cd -- "$script_dir/.." && pwd)
elif [[ -f $script_dir/.env.example && -f $script_dir/compose.yaml ]]; then
  root=$script_dir
else
  fail '未找到 .env.example 或 compose.yaml，请在完整源码或发布压缩包目录中运行。'
fi

for required in "$root/.env.example" "$root/compose.yaml" "$root/compose.postgres.yaml"; do
  [[ -f $required && ! -L $required ]] || fail "缺少部署模板文件：$required"
done
[[ ! -L $root/.env && ( ! -e $root/.env || -f $root/.env ) ]] || fail "配置目标必须为普通文件，拒绝覆盖：$root/.env"
for directory in data logs data/postgres; do
  [[ ! -L $root/$directory && ( ! -e $root/$directory || -d $root/$directory ) ]] ||
    fail "运行数据目录不能是符号链接或普通文件：$root/$directory"
done

# 已有运行数据但缺少 .env 时，禁止生成新密钥覆盖，以免破坏已加密数据。
# 无法检查目录（例如权限不足）时直接失败，绝不误判为空目录。
has_existing_data=false
if [[ -d $root/data ]]; then
  found_entry=$(find "$root/data" -mindepth 1 \( -path "$root/data/postgres" -type d \) -o -print -quit) ||
    fail "无法检查数据目录权限：$root/data，拒绝继续初始化。"
  [[ -z $found_entry ]] || has_existing_data=true
fi
if [[ $has_existing_data == true && ! -f $root/.env ]]; then
  fail '发现已有运行数据但缺少 .env；请恢复原 .env 和密钥，拒绝生成新凭据。'
fi

need_init=false
[[ -f $root/.env ]] || need_init=true

# -------------------------------------------------------------- interaction --

apply_defaults() {
  db_type=${db_type:-postgresql}
  host_port=${host_port:-$DEFAULT_PORT}
  if [[ $route_prefix_mode == off ]]; then
    route_prefix=''
  else
    route_prefix=${route_prefix:-$(random_slug 16)}
  fi
  timezone_val=${timezone_val:-Asia/Shanghai}
}

if [[ $need_init == true && $non_interactive == false ]]; then
  printf '\n=== Shion 主控初始化向导 ===\n部署目录：%s\n镜像：%s\n\n' "$root" "$SHION_IMAGE_DEFAULT"
  while [[ -z $db_type ]]; do
    printf '请选择数据库类型：\n  1) PostgreSQL 18（推荐，内置数据库容器）\n  2) SQLite（单容器轻量部署）\n请输入选项 [1/2]（默认 1）：'
    read -r choice
    case "${choice:-1}" in
      1|postgresql|postgres|pg) db_type=postgresql ;;
      2|sqlite|sqlite3) db_type=sqlite ;;
      *) echo '输入无效，请输入 1 或 2。' ;;
    esac
  done
  while [[ -z $host_port ]]; do
    printf '宿主机单端口映射（默认 %s；关闭 HTTPS 时为 HTTP，开启后同端口切为 HTTPS）：' "$DEFAULT_PORT"
    read -r input_port
    if valid_port "${input_port:-$DEFAULT_PORT}"; then host_port=${input_port:-$DEFAULT_PORT}; else echo '端口号须为 1-65535 的整数，请重新输入。'; fi
  done
  if [[ $route_prefix_mode != off && -z $route_prefix ]]; then
    route_prefix_mode=on
    generated_prefix=$(random_slug 16)
    while [[ -z $route_prefix ]]; do
      printf '主控路由前缀（默认开启，直接回车使用自动生成值 %s，或输入自定义前缀）：' "$generated_prefix"
      read -r input_prefix
      candidate=$(normalize_route_prefix "${input_prefix:-$generated_prefix}")
      if valid_route_prefix "$candidate"; then route_prefix=$candidate; else echo '主控路由前缀须为 12-64 位单段路径（仅支持字母、数字、下划线与短横线），且不能使用保留路径，请重新输入。'; fi
    done
  fi
  timezone_val=${timezone_val:-Asia/Shanghai}

  printf '\n即将写入以下初始化配置：\n'
  if [[ $db_type == postgresql ]]; then
    printf '  数据库：  PostgreSQL 18（内置容器，自动生成随机强密码）\n'
  else
    printf '  数据库：  SQLite（单容器部署，路径 data/shion.db）\n'
  fi
  printf '  镜像：    %s\n  端口：    %s -> 29880（单端口复用 HTTP/HTTPS）\n' "$SHION_IMAGE_DEFAULT" "$host_port"
  if [[ -n $route_prefix ]]; then
    printf '  路由前缀：已开启（真实主控 /%s/）\n' "$route_prefix"
    printf '  伪装入口：/（AI 对话伪装站，/v1/* 按 OpenAI 兼容接口返回 401/404/429）\n'
  else
    printf '  路由前缀：未开启（根路径 / 直接进入主控，/v1/* 仍为伪装接口）\n'
  fi
  printf '  时区：    %s\n确认生成 .env？[Y/n]：' "$timezone_val"
  read -r confirm
  case "${confirm:-Y}" in
    [Yy]|[Yy][Ee][Ss]) ;;
    *) echo '已取消初始化。'; exit 0 ;;
  esac
fi
apply_defaults

# ------------------------------------------------------------------- write --

work=$(mktemp -d "$root/.shion-setup.XXXXXX")
trap 'rm -rf -- "$work"' EXIT

generated=false
if [[ ! -e $root/.env ]]; then
  pg_password=''
  if [[ $db_type == postgresql ]]; then
    pg_password=$(random_hex 32)
  fi
  render_env "$db_type" "$SHION_IMAGE_DEFAULT" "$host_port" "$timezone_val" "$route_prefix" "$(random_hex 32)" "$pg_password" > "$work/.env"
  generated=true
fi

# 只创建缺失目录，不改动已有目录的权限。
for directory in data logs; do
  [[ -d $root/$directory ]] || mkdir -m 700 "$root/$directory"
done
if [[ $db_type == postgresql || -d $root/data/postgres ]]; then
  [[ -d $root/data/postgres ]] || mkdir -m 700 "$root/data/postgres"
  # PostgreSQL 18 需要目录遍历位（a+x），不放开列目录或内部数据权限。
  chmod a+x "$root/data/postgres"
fi

# 排他硬链接发布：目标已存在时 ln 失败，并发执行不会覆盖已有密钥。
if [[ $generated == true ]]; then
  chmod 600 "$work/.env"
  ln "$work/.env" "$root/.env"
  echo '已生成 .env（权限 0600）。'
else
  echo '已有 .env，已保留原配置未做改动。'
fi

# ----------------------------------------------------------------- summary --

effective_image=$(env_value "$root/.env" SHION_IMAGE)
effective_db=$(env_value "$root/.env" SHION_DATABASE_TYPE)
effective_port=$(env_value "$root/.env" SHION_PORT)
effective_port=${effective_port:-$DEFAULT_PORT}
effective_prefix=$(normalize_route_prefix "$(env_value "$root/.env" SHION_ROUTE_PREFIX)")

if [[ -z $access_origin ]]; then
  host_address=$(detect_public_ip || true)
  if [[ -z $host_address ]]; then
    host_address=$(hostname -I 2>/dev/null | awk '{print $1}' || true)
  fi
  if [[ -z $host_address ]] && command -v ipconfig >/dev/null 2>&1; then
    host_address=$(ipconfig getifaddr en0 2>/dev/null || true)
  fi
  host_address=${host_address:-localhost}
  [[ $host_address != *:* ]] || host_address="[$host_address]"
  if [[ $effective_port == 80 ]]; then access_origin="http://$host_address"; else access_origin="http://$host_address:$effective_port"; fi
fi

printf '\n初始化完成！\n  部署目录：%s\n  数据库：  %s\n  镜像：    %s\n  映射端口：%s -> 29880\n' \
  "$root" "${effective_db:-sqlite}" "${effective_image:-$SHION_IMAGE_DEFAULT}" "$effective_port"
[[ -z $effective_prefix ]] || printf '  主控后缀：/%s\n' "$effective_prefix"
printf '\n下一步启动命令：\n  cd %s\n  docker login               # 私有镜像仓库需先登录\n  ./start.sh --pull\n' "$root"
printf '\n启动后访问：\n'
if [[ -n $effective_prefix ]]; then
  printf '  伪装站点：%s/\n  真实主控：%s/%s/\n' "$access_origin" "$access_origin" "$effective_prefix"
else
  printf '  主控入口：%s/\n' "$access_origin"
fi
printf '首次启动会自动创建管理员 admin。请从 docker compose logs shion 或 logs/shion.log 查看初始密码，登录后配置公共地址。\n'
printf '日常启停：./start.sh / ./stop.sh；安全升级：./upgrade.sh（自动备份数据库，失败自动回滚；回滚可用 ./upgrade.sh --rollback）。\n'
printf '如需启用内置 HTTPS，请在控制台「系统设置 -> 公共地址与 HTTPS」绑定证书，同一端口将切换为 HTTPS。\n'
