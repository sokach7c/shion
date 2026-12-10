#!/usr/bin/env bash
# Shion 主控部署初始化：生成 config.yml 与 .env（随机密钥、数据库口令与主控路由前缀）。
# 只依赖 bash 与 coreutils（od、awk、grep、ln、find），部署机无需 Python。
# 已有 config.yml 与 .env 时保留原配置；已有运行数据却缺少配置时拒绝生成新凭据。
set -Eeuo pipefail
umask 077

# 发布包由 scripts/build-release.sh 把下一行替换为当前版本的镜像（源码目录保持 latest）。
readonly SHION_IMAGE_DEFAULT='sokacho/shion:latest' # release-image
readonly DEFAULT_PORT='29880'
readonly RESERVED_PREFIXES='api v1 s f r portal assets sub-source _shion_health docs redoc openapi.json favicon.svg'

fail() { printf '%s\n' "$*" >&2; exit 1; }
usage_error() { printf '%s\n' "$*" >&2; exit 2; }

usage() {
  cat <<EOF
Usage: ./setup.sh [OPTIONS]

交互式初始化 Shion 主控部署目录（生成 config.yml 与 .env，自动生成随机密钥与主控随机路由后缀）。
已有 config.yml 和 .env 时默认保留原配置，不覆盖已有密钥与路由后缀。
镜像：${SHION_IMAGE_DEFAULT}，单端口默认映射 ${DEFAULT_PORT} -> 29880。

Options:
  --db <postgresql|sqlite>       数据库类型（postgresql 为内置 PostgreSQL 18 容器，sqlite 为单容器部署）
  --port <1-65535>               宿主机单端口映射（默认 ${DEFAULT_PORT}，对应容器端口 29880）
  --route-prefix <slug>          开启并指定主控路由前缀（12-64 位字母/数字/_/-；未传时默认开启并自动生成）
  --no-route-prefix              关闭主控路由前缀（根路径 / 直接进入主控，写入 route_prefix: ""）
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

# Last KEY=value of a dotenv file (empty when absent).
env_value() {
  [[ -f $1 ]] || return 0
  grep -E "^$2=" "$1" | tail -n 1 | cut -d= -f2- || true
}

# Scalar `  key: value` inside a top-level YAML section, quotes and comments stripped.
yaml_value() {
  [[ -f $1 ]] || return 0
  awk -v section="$2" -v key="$3" '
    /^[A-Za-z_][A-Za-z0-9_]*:([[:space:]]|$)/ { current = substr($0, 1, index($0, ":") - 1); next }
    current == section && $0 ~ ("^  " key ":") {
      value = substr($0, index($0, ":") + 1)
      sub(/[[:space:]]#.*$/, "", value)
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", value)
      gsub(/^["\047]|["\047]$/, "", value)
      print value
      exit
    }' "$1"
}

# Renders config.yml from the template: server.port / server.route_prefix / auth.secret_key are
# replaced and the whole database block (up to the next top-level key, including the commented
# PostgreSQL example) is replaced. Fails unless each section and field occurs exactly once.
render_config() {
  local template=$1 db_type=$2 prefix=$3 secret=$4 pg_password=$5
  awk -v db_type="$db_type" -v prefix="$prefix" -v secret="$secret" -v pg_password="$pg_password" '
    function emit(line) { out[++lines] = line }
    /^[a-z_]+:([[:space:]]|$)/ {
      section = substr($0, 1, index($0, ":") - 1)
      seen[section]++
      skipping = 0
      if (section == "database") {
        skipping = 1
        emit("database:")
        if (db_type == "postgresql") {
          emit("  type: postgresql"); emit("  host: postgres"); emit("  port: 5432")
          emit("  database: shion"); emit("  user: shion")
          emit("  password: \"" pg_password "\""); emit("  sslmode: disable")
        } else {
          emit("  type: sqlite"); emit("  path: shion.db")
        }
        next
      }
    }
    skipping { if ($0 ~ /^  type:/) found["database.type"]++; next }
    section == "server" && /^  port:/         { found["server.port"]++; emit("  port: 29880"); next }
    section == "server" && /^  route_prefix:/ { found["server.route_prefix"]++; emit("  route_prefix: \"" prefix "\""); next }
    section == "auth" && /^  secret_key:/     { found["auth.secret_key"]++; emit("  secret_key: \"" secret "\""); next }
    { emit($0) }
    END {
      if (seen["server"] != 1 || seen["database"] != 1 || seen["auth"] != 1) exit 3
      if (found["server.port"] != 1 || found["server.route_prefix"] != 1 || found["database.type"] != 1 || found["auth.secret_key"] != 1) exit 3
      for (i = 1; i <= lines; i++) print out[i]
    }' "$template" || fail 'config.example.yml 必须各包含一次 server.port、server.route_prefix、database.type 和 auth.secret_key。'
}

render_env() {
  local db_type=$1 image=$2 port=$3 timezone=$4 pg_password=$5
  if [[ $db_type == postgresql ]]; then
    cat <<EOF
# 由 setup.sh 生成；已有运行数据时切勿丢失或随意替换凭据。
COMPOSE_FILE=compose.yaml:compose.postgres.yaml
SHION_IMAGE=${image}
SHION_PORT=${port}
TZ=${timezone}
SHION_DATABASE_TYPE=postgresql
POSTGRES_HOST=postgres
POSTGRES_PORT=5432
POSTGRES_DB=shion
POSTGRES_USER=shion
POSTGRES_PASSWORD=${pg_password}
POSTGRES_SSLMODE=disable
EOF
  else
    cat <<EOF
# 由 setup.sh 生成；SQLite 单容器模式仅加载 compose.yaml。
COMPOSE_FILE=compose.yaml
SHION_IMAGE=${image}
SHION_PORT=${port}
TZ=${timezone}
SHION_DATABASE_TYPE=sqlite
SHION_SQLITE_PATH=shion.db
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
if [[ -f $script_dir/../shion-api/config.example.yml && -f $script_dir/../compose.yaml ]]; then
  root=$(cd -- "$script_dir/.." && pwd)
  template=$root/shion-api/config.example.yml
elif [[ -f $script_dir/config.example.yml && -f $script_dir/compose.yaml ]]; then
  root=$script_dir
  template=$root/config.example.yml
else
  fail '未找到 config.example.yml 或 compose.yaml，请在完整源码或发布压缩包目录中运行。'
fi

for required in "$template" "$root/.env.example" "$root/compose.yaml" "$root/compose.postgres.yaml"; do
  [[ -f $required && ! -L $required ]] || fail "缺少部署模板文件：$required"
done
for target in "$root/config.yml" "$root/.env"; do
  [[ ! -L $target && ( ! -e $target || -f $target ) ]] || fail "配置目标必须为普通文件，拒绝覆盖：$target"
done
for directory in data logs pg-data; do
  [[ ! -L $root/$directory && ( ! -e $root/$directory || -d $root/$directory ) ]] ||
    fail "运行数据目录不能是符号链接或普通文件：$root/$directory"
done

# 已有运行数据但缺少关键配置时，禁止生成新密钥覆盖，以免破坏已加密数据。
# 无法检查目录（例如权限不足）时直接失败，绝不误判为空目录。
has_existing_data=false
for directory in data pg-data; do
  [[ -d $root/$directory ]] || continue
  found_entry=$(find "$root/$directory" -mindepth 1 -maxdepth 1 -print -quit) ||
    fail "无法检查数据目录权限：$root/${directory}，拒绝继续初始化。"
  [[ -z $found_entry ]] || has_existing_data=true
done
if [[ $has_existing_data == true && ( ! -f $root/config.yml || ! -f $root/.env ) ]]; then
  fail '发现已有运行数据但缺少 config.yml 或 .env；请恢复原配置和密钥，拒绝生成新凭据。'
fi

need_init=false
[[ -f $root/config.yml && -f $root/.env ]] || need_init=true

# 半缺失配置时沿用已存在文件中的数据库类型，保持两份文件一致。
detected_db=''
if [[ -f $root/.env ]]; then
  detected_db=$(normalize_db "$(env_value "$root/.env" SHION_DATABASE_TYPE)" 2>/dev/null || true)
elif [[ -f $root/config.yml ]]; then
  detected_db=$(normalize_db "$(yaml_value "$root/config.yml" database type)" 2>/dev/null || true)
fi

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

if [[ $need_init == true && -n $detected_db && -z $db_type ]]; then
  db_type=$detected_db
  printf '检测到现有配置文件数据库类型为 %s，将沿用该类型以保持一致。\n' "$db_type"
fi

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
  while [[ -z $route_prefix_mode ]]; do
    printf '是否开启主控路由前缀（开启后根路径 / 伪装为 AI 对话站，真实主控移至 /<前缀>/）？[Y/n]：'
    read -r enable_prefix
    case "${enable_prefix:-Y}" in
      [Yy]|[Yy][Ee][Ss]) route_prefix_mode=on ;;
      [Nn]|[Nn][Oo]) route_prefix_mode=off route_prefix='' ;;
      *) echo '输入无效，请输入 Y 或 n。' ;;
    esac
  done
  if [[ $route_prefix_mode == on && -z $route_prefix ]]; then
    generated_prefix=$(random_slug 16)
    while [[ -z $route_prefix ]]; do
      printf '主控路由前缀（直接回车使用自动生成值 %s，或输入自定义前缀）：' "$generated_prefix"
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
  printf '  时区：    %s\n确认生成配置文件？[Y/n]：' "$timezone_val"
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

# 复用已有口令，保持 config.yml 与 .env 一致。
pg_password=''
if [[ $db_type == postgresql ]]; then
  pg_password=$(env_value "$root/.env" POSTGRES_PASSWORD)
  [[ -n $pg_password ]] || pg_password=$(yaml_value "$root/config.yml" database password)
  [[ -n $pg_password ]] || pg_password=$(random_hex 32)
fi

pending=()
if [[ ! -e $root/config.yml ]]; then
  render_config "$template" "$db_type" "$route_prefix" "$(random_hex 32)" "$pg_password" > "$work/config.yml"
  pending+=(config.yml)
fi
if [[ ! -e $root/.env ]]; then
  render_env "$db_type" "$SHION_IMAGE_DEFAULT" "$host_port" "$timezone_val" "$pg_password" > "$work/.env"
  pending+=(.env)
fi

# 只创建缺失目录，不改动已有目录的权限。
for directory in data logs; do
  [[ -d $root/$directory ]] || mkdir -m 700 "$root/$directory"
done
if [[ $db_type == postgresql || -d $root/pg-data ]]; then
  [[ -d $root/pg-data ]] || mkdir -m 700 "$root/pg-data"
  # PostgreSQL 18 需要目录遍历位（a+x），不放开列目录或内部数据权限。
  chmod a+x "$root/pg-data"
fi

# 排他硬链接发布：目标已存在时 ln 失败，并发执行不会覆盖已有密钥。
for name in ${pending[@]+"${pending[@]}"}; do
  chmod 600 "$work/$name"
  ln "$work/$name" "$root/$name"
done

if ((${#pending[@]} > 0)); then
  generated=${pending[0]}
  ((${#pending[@]} == 1)) || generated+="、${pending[1]}"
  printf '已生成 %s（权限 0600）。\n' "$generated"
else
  echo '已有 config.yml 和 .env，已保留原配置未做改动。'
fi

# ----------------------------------------------------------------- summary --

effective_image=$(env_value "$root/.env" SHION_IMAGE)
effective_db=$(env_value "$root/.env" SHION_DATABASE_TYPE)
effective_port=$(env_value "$root/.env" SHION_PORT)
effective_port=${effective_port:-$DEFAULT_PORT}
effective_prefix=$(normalize_route_prefix "$(yaml_value "$root/config.yml" server route_prefix)")

if [[ -z $access_origin ]]; then
  local_address=$(hostname -I 2>/dev/null | awk '{print $1}' || true)
  if [[ -z $local_address ]] && command -v ipconfig >/dev/null 2>&1; then
    local_address=$(ipconfig getifaddr en0 2>/dev/null || true)
  fi
  local_address=${local_address:-localhost}
  [[ $local_address != *:* ]] || local_address="[$local_address]"
  if [[ $effective_port == 80 ]]; then access_origin="http://$local_address"; else access_origin="http://$local_address:$effective_port"; fi
fi

printf '\n初始化完成！\n  部署目录：%s\n  数据库：  %s\n  镜像：    %s\n  映射端口：%s -> 29880\n' \
  "$root" "${effective_db:-sqlite}" "${effective_image:-$SHION_IMAGE_DEFAULT}" "$effective_port"
[[ -z $effective_prefix ]] || printf '  主控后缀：/%s\n' "$effective_prefix"
printf '\n下一步启动命令：\n  cd %s\n  docker login               # 私有镜像仓库需先登录\n  docker compose pull\n  docker compose up -d\n' "$root"
printf '\n启动后访问：\n'
if [[ -n $effective_prefix ]]; then
  printf '  伪装站点：%s/\n  真实主控：%s/%s/\n' "$access_origin" "$access_origin" "$effective_prefix"
else
  printf '  主控入口：%s/\n' "$access_origin"
fi
printf '首次启动请打开真实主控地址完成管理员账号与公共地址初始化（或上传备份恢复）。\n'
printf '升级：修改 .env 中 SHION_IMAGE 的版本号后执行 docker compose pull && docker compose up -d。\n'
printf '如需启用内置 HTTPS，请在控制台「系统设置 -> 公共地址与 HTTPS」绑定证书，同一端口将切换为 HTTPS。\n'
