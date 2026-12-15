#!/usr/bin/env bash
# 安全升级 Shion 主控容器：先拉取镜像 → 升级前自动备份数据库 → 切换并健康检查 → 失败自动回滚。
# 仅依赖 bash、coreutils 与 docker compose；兼容源码目录（scripts/upgrade.sh）与发布部署目录（./upgrade.sh）。
set -Eeuo pipefail
umask 077

# 发布包由 scripts/build-release.sh 按目标镜像仓库写入 <repo>:latest（默认 sokacho/shion:latest）。
readonly SHION_IMAGE_DEFAULT='sokacho/shion:latest' # release-image

fail() { printf '%s\n' "$*" >&2; exit 1; }
usage_error() { printf '%s\n' "$*" >&2; exit 2; }

usage() {
  cat <<EOF
Usage: ./upgrade.sh [OPTIONS]

安全升级 Shion 主控容器：
  1. 记录当前容器精确镜像 ID / Digest 与配置，支持 :latest 精确回滚；
  2. 先拉取目标镜像，拉取失败不影响运行中的服务；
  3. 自动创建数据库升级前快照（SQLite / PostgreSQL）到 data/upgrade-backups/；
  4. 启动新版本并等待 /_shion_health 健康检查通过；
  5. 若启动或迁移失败，自动打印日志并回滚至旧镜像与升级前数据库快照。

Options:
  --version <X.Y.Z|latest>  升级到指定版本号或 latest（沿用当前镜像仓库，更新 .env 中的 SHION_IMAGE）
  --image <repo:tag>        切换到指定完整镜像地址（更新 .env 中的 SHION_IMAGE）
  --rollback [DIR]          回滚到上一次升级前的镜像与数据库快照（可选指定备份目录名或路径）
  --skip-backup             跳过升级前数据库自动备份（不推荐）
  --keep <N>                保留最近 N 份升级快照（默认 5，0 表示不自动清理）
  --timeout <sec>           等待健康检查就绪的超时秒数（默认 90）
  --dry-run                 仅检查当前版本、目标镜像与备份路径，不执行变更
  -y, --yes                 非交互确认（用于 --rollback）
  -h, --help                显示帮助
EOF
}

# ------------------------------------------------------------------ helpers --

valid_range() {
  [[ $1 =~ ^[0-9]+$ ]] && ((10#$1 >= $2 && 10#$1 <= $3))
}

valid_version() {
  local raw=${1#v}
  [[ $raw == latest || $raw =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]
}

valid_image_ref() {
  [[ -n $1 && $1 =~ ^[A-Za-z0-9][A-Za-z0-9._/@:-]{0,254}$ ]]
}

# Last KEY=value of a dotenv file (empty when absent).
env_value() {
  [[ -f $1 ]] || return 0
  grep -E "^$2=" "$1" | tail -n 1 | cut -d= -f2- || true
}

# Strip :tag or @sha256:... from an image ref while preserving registry host:port.
image_repo_of() {
  local ref=$1 without_digest last_part
  without_digest=${ref%%@*}
  last_part=${without_digest##*/}
  if [[ $last_part == *:* ]]; then
    printf '%s' "${without_digest%:*}"
  else
    printf '%s' "$without_digest"
  fi
}

# Atomically update SHION_IMAGE in .env while preserving 0600 permissions.
update_env_image() {
  local env_file=$1 new_image=$2 tmp
  tmp=$(mktemp "${env_file}.tmp.XXXXXX")
  chmod 600 "$tmp"
  if grep -q '^SHION_IMAGE=' "$env_file"; then
    awk -v img="$new_image" '
      /^SHION_IMAGE=/ { print "SHION_IMAGE=" img; next }
      { print }
    ' "$env_file" > "$tmp"
  else
    cat "$env_file" > "$tmp"
    printf '\nSHION_IMAGE=%s\n' "$new_image" >> "$tmp"
  fi
  mv -f "$tmp" "$env_file"
}

inspect_container_info() {
  local root=$1 cid=''
  cid=$(cd "$root" && docker compose ps -q shion 2>/dev/null || true)
  if [[ -z $cid ]]; then
    cid=$(cd "$root" && docker compose ps -a -q shion 2>/dev/null | head -n 1 || true)
  fi
  prev_state=''
  prev_health=''
  prev_image_id=''
  prev_repo_digest=''
  prev_version=''
  if [[ -n $cid ]]; then
    prev_state=$(docker inspect --format '{{.State.Status}}' "$cid" 2>/dev/null || true)
    prev_health=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$cid" 2>/dev/null || true)
    prev_image_id=$(docker inspect --format '{{.Image}}' "$cid" 2>/dev/null || true)
    prev_version=$(docker inspect --format '{{index .Config.Labels "org.opencontainers.image.version"}}' "$cid" 2>/dev/null || true)
    if [[ -n $prev_image_id ]]; then
      prev_repo_digest=$(docker image inspect --format '{{if .RepoDigests}}{{index .RepoDigests 0}}{{end}}' "$prev_image_id" 2>/dev/null || true)
    fi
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
        printf 'Shion 容器异常退出或健康检查未通过（状态=%s，健康检查=%s）。\n' "$state" "$health" >&2
        return 1
      fi
    fi
    sleep 2
    elapsed=$((elapsed + 2))
  done
  printf '等待 Shion 健康检查超时（%s 秒，当前状态=%s，健康检查=%s）。\n' "${timeout}" "${state:-unknown}" "${health:-unknown}" >&2
  return 1
}

wait_postgres_ready() {
  local root=$1 pg_user=$2 pg_db=$3 elapsed=0
  (cd "$root" && docker compose up -d postgres >/dev/null)
  while ((elapsed < 60)); do
    if (cd "$root" && docker compose exec -T postgres pg_isready -h 127.0.0.1 -U "$pg_user" -d "$pg_db" >/dev/null 2>&1); then
      return 0
    fi
    sleep 2
    elapsed=$((elapsed + 2))
  done
  return 1
}

resolve_sqlite_host_path() {
  local root=$1 raw_path=$2
  raw_path=${raw_path:-shion.db}
  if [[ $raw_path == /* ]]; then
    fail "SHION_SQLITE_PATH 为容器内绝对路径（${raw_path}），升级脚本仅支持位于 data/ 下的相对路径。"
  fi
  case "$raw_path" in
    ..|../*|*/..|*/../*) fail "SHION_SQLITE_PATH 非法：${raw_path}" ;;
  esac
  printf '%s/data/%s' "$root" "$raw_path"
}

backup_database() {
  local root=$1 db_type=$2 backup_dir=$3 backup_image=$4
  backup_file='none'
  if [[ $db_type == postgresql ]]; then
    local pg_user pg_db dump_path magic
    pg_user=$(env_value "$root/.env" POSTGRES_USER)
    pg_db=$(env_value "$root/.env" POSTGRES_DB)
    pg_user=${pg_user:-shion}
    pg_db=${pg_db:-shion}
    printf '正在等待 PostgreSQL 就绪并导出升级前快照…\n'
    wait_postgres_ready "$root" "$pg_user" "$pg_db" || fail 'PostgreSQL 未就绪，无法创建升级前备份。'
    (cd "$root" && docker compose stop shion >/dev/null 2>&1) || true
    dump_path=$backup_dir/postgres.dump
    (cd "$root" && docker compose exec -T postgres pg_dump -Fc -U "$pg_user" -d "$pg_db") > "$dump_path" ||
      fail 'PostgreSQL 数据库备份失败，已中止升级。'
    chmod 600 "$dump_path"
    magic=$(LC_ALL=C head -c 5 "$dump_path" 2>/dev/null || true)
    [[ -s $dump_path && $magic == PGDMP ]] || fail 'PostgreSQL 备份文件校验失败，已中止升级。'
    backup_file='postgres.dump'
    return 0
  fi

  local sqlite_rel sqlite_host snapshot_path
  sqlite_rel=$(env_value "$root/.env" SHION_SQLITE_PATH)
  sqlite_rel=${sqlite_rel:-shion.db}
  sqlite_host=$(resolve_sqlite_host_path "$root" "$sqlite_rel")
  (cd "$root" && docker compose stop shion >/dev/null 2>&1) || true
  if [[ ! -f $sqlite_host ]]; then
    printf '尚未发现 SQLite 数据库文件（%s），跳过数据库快照。\n' "$sqlite_host"
    backup_file='none'
    return 0
  fi
  snapshot_path=$backup_dir/shion.db
  printf '正在创建 SQLite 升级前一致快照…\n'
  # Use SQLite online backup API via the container's Python so any remaining WAL frames are folded and verified.
  if [[ -n $backup_image ]]; then
    docker run --rm --entrypoint python \
      -v "$root/data:/src" \
      -v "$backup_dir:/dst" \
      "$backup_image" \
      -c 'import sqlite3, sys
s = sqlite3.connect(sys.argv[1])
d = sqlite3.connect(sys.argv[2])
s.backup(d)
ok = d.execute("PRAGMA quick_check").fetchone()[0]
d.close()
s.close()
assert ok == "ok", f"quick_check={ok}"' \
      "/src/${sqlite_rel}" "/dst/shion.db" || fail 'SQLite 一致快照创建或校验失败，已中止升级。'
  else
    cp -p "$sqlite_host" "$snapshot_path" || fail 'SQLite 数据库拷贝失败，已中止升级。'
  fi
  chmod 600 "$snapshot_path"
  [[ -s $snapshot_path ]] || fail 'SQLite 备份文件为空，已中止升级。'
  backup_file='shion.db'
}

restore_database() {
  local root=$1 db_type=$2 backup_dir=$3 backup_file=$4
  if [[ $backup_file == none || -z $backup_file ]]; then
    printf '本次快照不含数据库文件，跳过数据库还原。\n'
    return 0
  fi
  local src=$backup_dir/$backup_file
  [[ -f $src ]] || fail "缺少数据库快照文件：${src}"

  if [[ $db_type == postgresql ]]; then
    local pg_user pg_db
    pg_user=$(env_value "$root/.env" POSTGRES_USER)
    pg_db=$(env_value "$root/.env" POSTGRES_DB)
    pg_user=${pg_user:-shion}
    pg_db=${pg_db:-shion}
    printf '正在还原 PostgreSQL 数据库快照…\n'
    wait_postgres_ready "$root" "$pg_user" "$pg_db" || fail 'PostgreSQL 未就绪，无法还原快照。'
    (cd "$root" && docker compose exec -T postgres pg_restore --clean --if-exists --no-owner --no-acl -U "$pg_user" -d "$pg_db" < "$src") ||
      fail 'PostgreSQL 快照还原失败，请检查日志并手动恢复。'
    return 0
  fi

  local sqlite_rel sqlite_host tmp
  sqlite_rel=$(env_value "$root/.env" SHION_SQLITE_PATH)
  sqlite_rel=${sqlite_rel:-shion.db}
  sqlite_host=$(resolve_sqlite_host_path "$root" "$sqlite_rel")
  printf '正在还原 SQLite 数据库快照…\n'
  rm -f -- "${sqlite_host}-wal" "${sqlite_host}-shm"
  tmp="${sqlite_host}.restore.$$"
  cp -p "$src" "$tmp"
  chmod 600 "$tmp"
  mv -f "$tmp" "$sqlite_host"
}

prune_backups() {
  local backups_root=$1 keep=$2 protect=$3
  ((keep > 0)) || return 0
  [[ -d $backups_root ]] || return 0
  local -a dirs=()
  local entry
  while IFS= read -r entry; do
    [[ -n $entry ]] || continue
    dirs+=("$entry")
  done < <(find "$backups_root" -mindepth 1 -maxdepth 1 -type d -exec basename {} \; | LC_ALL=C sort)
  local count=${#dirs[@]}
  local remove_count=$((count - keep))
  ((remove_count > 0)) || return 0
  local idx=0
  for entry in "${dirs[@]}"; do
    ((idx < remove_count)) || break
    if [[ $entry != "$protect" ]]; then
      rm -rf -- "${backups_root:?}/${entry:?}"
    fi
    idx=$((idx + 1))
  done
}

perform_rollback() {
  local root=$1 backup_dir=$2 timeout=$3
  local meta=$backup_dir/meta.env
  [[ -f $meta ]] || fail "备份目录缺少元数据：${meta}"

  local old_version old_env_image old_image_id old_repo_digest old_db_type old_backup_file
  old_version=$(env_value "$meta" PREV_VERSION)
  old_env_image=$(env_value "$meta" PREV_ENV_IMAGE)
  old_image_id=$(env_value "$meta" PREV_IMAGE_ID)
  old_repo_digest=$(env_value "$meta" PREV_REPO_DIGEST)
  old_db_type=$(env_value "$meta" DB_TYPE)
  old_backup_file=$(env_value "$meta" BACKUP_FILE)

  local restore_ref=''
  if [[ -n $old_image_id ]] && docker image inspect "$old_image_id" >/dev/null 2>&1; then
    restore_ref=$old_image_id
  elif [[ -n $old_repo_digest ]]; then
    printf '本地未缓存旧镜像 ID，正在按摘要拉取旧镜像：%s\n' "$old_repo_digest"
    docker pull "$old_repo_digest" || fail "拉取旧镜像失败：${old_repo_digest}"
    restore_ref=$old_repo_digest
  elif [[ -n $old_env_image ]]; then
    restore_ref=$old_env_image
  else
    fail '元数据缺少旧镜像信息，无法自动回滚。'
  fi

  printf '正在停止当前 Shion 容器…\n'
  (cd "$root" && docker compose stop shion >/dev/null 2>&1) || true

  if [[ -f $backup_dir/env.bak ]]; then
    cp -f "$backup_dir/env.bak" "$root/.env"
    chmod 600 "$root/.env"
  fi

  restore_database "$root" "${old_db_type:-sqlite}" "$backup_dir" "$old_backup_file"

  # Re-tag local image when .env points to a mutable tag (e.g. :latest) so subsequent start.sh stays rolled back.
  if [[ -n $old_env_image && $old_env_image != *@* && $restore_ref != "$old_env_image" ]]; then
    docker tag "$restore_ref" "$old_env_image" >/dev/null 2>&1 || true
  fi

  printf '正在拉起回滚后的旧版本（%s）…\n' "${old_version:-$restore_ref}"
  if [[ -n $old_env_image && $old_env_image != *@* ]] && docker image inspect "$old_env_image" >/dev/null 2>&1; then
    (cd "$root" && docker compose up -d shion)
  else
    (cd "$root" && SHION_IMAGE="$restore_ref" docker compose up -d shion)
  fi

  if wait_healthy "$root" "$timeout"; then
    printf '已成功回滚至版本 %s（镜像：%s）。\n' "${old_version:-unknown}" "${old_env_image:-$restore_ref}"
    return 0
  fi
  printf '回滚后容器健康检查仍未通过，请手动排查日志（备份保留在 %s）。\n' "$backup_dir" >&2
  (cd "$root" && docker compose logs --tail 60 shion) >&2 || true
  return 1
}

# ---------------------------------------------------------------- arguments --

target_version=''
target_image_arg=''
rollback_mode=false
rollback_target=''
skip_backup=false
keep_backups=5
timeout=90
dry_run=false
assume_yes=false

while (($# > 0)); do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --version)
      (($# >= 2)) || usage_error '--version 缺少参数值。'
      target_version=$2; shift 2 ;;
    --image)
      (($# >= 2)) || usage_error '--image 缺少参数值。'
      target_image_arg=$2; shift 2 ;;
    --rollback)
      rollback_mode=true
      if (($# >= 2)) && [[ $2 != -* ]]; then
        rollback_target=$2; shift 2
      else
        shift
      fi ;;
    --skip-backup) skip_backup=true; shift ;;
    --keep)
      (($# >= 2)) || usage_error '--keep 缺少参数值。'
      keep_backups=$2; shift 2 ;;
    --timeout)
      (($# >= 2)) || usage_error '--timeout 缺少参数值。'
      timeout=$2; shift 2 ;;
    --dry-run) dry_run=true; shift ;;
    -y|--yes) assume_yes=true; shift ;;
    *) usage >&2; usage_error "未知参数：$1" ;;
  esac
done

if [[ -n $target_version && -n $target_image_arg ]]; then
  usage_error '--version 与 --image 不能同时使用。'
fi
if [[ $rollback_mode == true && ( -n $target_version || -n $target_image_arg ) ]]; then
  usage_error '--rollback 不能与 --version 或 --image 同时使用。'
fi
if [[ -n $target_version ]]; then
  valid_version "$target_version" || usage_error "版本号无效：${target_version}（须为 X.Y.Z、vX.Y.Z 或 latest）。"
  target_version=${target_version#v}
fi
if [[ -n $target_image_arg ]]; then
  valid_image_ref "$target_image_arg" || usage_error "镜像地址无效：${target_image_arg}。"
fi
valid_range "$keep_backups" 0 100 ||
  usage_error "备份保留数量无效：${keep_backups}（须为 0-100 的整数）。"
valid_range "$timeout" 5 600 ||
  usage_error "超时秒数无效：${timeout}（须为 5-600 的整数）。"

# ------------------------------------------------------------------- layout --

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
if [[ -f $script_dir/../compose.yaml && -f $script_dir/../.env.example ]]; then
  root=$(cd -- "$script_dir/.." && pwd)
elif [[ -f $script_dir/compose.yaml ]]; then
  root=$script_dir
else
  fail '未找到 compose.yaml，请在完整源码或发布部署目录中运行。'
fi

[[ -f $root/.env && ! -L $root/.env ]] || fail '未找到 .env，请先运行 ./setup.sh 完成初始化。'
[[ ! -L $root/data ]] || fail "运行数据目录不能是符号链接：${root}/data"
[[ -d $root/data ]] || mkdir -m 700 "$root/data"

backups_root=$root/data/upgrade-backups
last_pointer=$root/data/.upgrade-last
lock_dir=$root/data/.upgrade.lock

# shellcheck disable=SC2329 # invoked indirectly via trap in acquire_lock
cleanup_lock() {
  rmdir "$lock_dir" 2>/dev/null || true
}

acquire_lock() {
  if ! mkdir "$lock_dir" 2>/dev/null; then
    fail "检测到另一个升级/回滚操作正在进行（锁目录 ${lock_dir}）；若确认无进程运行请手动移除该目录后重试。"
  fi
  trap cleanup_lock EXIT
}

# ------------------------------------------------------------ rollback mode --

if [[ $rollback_mode == true ]]; then
  command -v docker >/dev/null 2>&1 || fail '未检测到 docker 命令，请先安装 Docker。'
  (cd "$root" && docker compose version >/dev/null 2>&1) || fail '未检测到可用的 docker compose v2 插件。'

  chosen_dir=''
  if [[ -n $rollback_target ]]; then
    if [[ -d $rollback_target ]]; then
      chosen_dir=$rollback_target
    elif [[ -d $backups_root/$rollback_target ]]; then
      chosen_dir=$backups_root/$rollback_target
    else
      fail "未找到指定的回滚快照目录：${rollback_target}"
    fi
  else
    [[ -f $last_pointer ]] || fail "未找到最近升级记录（${last_pointer}），无法自动定位回滚快照。"
    last_name=$(cat "$last_pointer")
    chosen_dir=$backups_root/$last_name
    [[ -d $chosen_dir ]] || fail "最近升级快照目录不存在：${chosen_dir}"
  fi

  meta_file=$chosen_dir/meta.env
  [[ -f $meta_file ]] || fail "快照目录缺少元数据文件：${meta_file}"
  printf '即将回滚 Shion 主控：\n'
  printf '  快照目录：%s\n' "$chosen_dir"
  printf '  目标版本：%s\n' "$(env_value "$meta_file" PREV_VERSION)"
  printf '  目标镜像：%s\n' "$(env_value "$meta_file" PREV_ENV_IMAGE)"
  printf '  数据库：  %s（快照：%s）\n' "$(env_value "$meta_file" DB_TYPE)" "$(env_value "$meta_file" BACKUP_FILE)"
  printf '  创建时间：%s\n' "$(env_value "$meta_file" CREATED_AT)"

  if [[ $dry_run == true ]]; then
    printf '\n[--dry-run] 检查完成，未执行回滚。\n'
    exit 0
  fi

  if [[ $assume_yes == false && -t 0 ]]; then
    printf '确认执行回滚（将用该快照覆盖当前数据库）？[y/N]：'
    read -r confirm
    case "$confirm" in
      [Yy]|[Yy][Ee][Ss]) ;;
      *) printf '已取消回滚。\n'; exit 0 ;;
    esac
  fi

  acquire_lock
  perform_rollback "$root" "$chosen_dir" "$timeout"
  exit $?
fi

# ------------------------------------------------------------- upgrade mode --

current_env_image=$(env_value "$root/.env" SHION_IMAGE)
current_env_image=${current_env_image:-$SHION_IMAGE_DEFAULT}
db_type=$(env_value "$root/.env" SHION_DATABASE_TYPE)
db_type=${db_type:-sqlite}

if [[ -n $target_image_arg ]]; then
  target_image=$target_image_arg
elif [[ -n $target_version ]]; then
  repo=$(image_repo_of "$current_env_image")
  target_image="${repo}:${target_version}"
else
  target_image=$current_env_image
fi

has_docker=false
if command -v docker >/dev/null 2>&1 && (cd "$root" && docker compose version >/dev/null 2>&1); then
  has_docker=true
fi

prev_state=''
prev_health=''
prev_image_id=''
prev_repo_digest=''
prev_version=''
if [[ $has_docker == true ]]; then
  inspect_container_info "$root"
fi

if [[ $dry_run == true ]]; then
  printf 'Shion 升级预检（--dry-run）：\n'
  printf '  部署目录：%s\n' "$root"
  printf '  数据库：  %s\n' "$db_type"
  printf '  当前配置：%s\n' "$current_env_image"
  printf '  当前版本：%s\n' "${prev_version:-未运行}"
  printf '  目标镜像：%s\n' "$target_image"
  printf '  快照目录：%s\n' "$backups_root"
  printf '  自动备份：%s\n' "$(if [[ $skip_backup == true ]]; then printf '已跳过'; else printf '开启（保留 %s 份）' "${keep_backups}"; fi)"
  exit 0
fi

[[ $has_docker == true ]] || fail '未检测到可用的 docker 或 docker compose v2 插件。'

acquire_lock

printf '=== Shion 主控升级 ===\n'
printf '  部署目录：%s\n  当前版本：%s\n  当前镜像：%s\n  目标镜像：%s\n  数据库：  %s\n\n' \
  "$root" "${prev_version:-未运行}" "$current_env_image" "$target_image" "$db_type"

printf '[1/4] 正在拉取目标镜像：%s …\n' "$target_image"
(cd "$root" && SHION_IMAGE="$target_image" docker compose pull shion) || fail '拉取目标镜像失败，现有服务未受影响。'

new_image_id=$(docker image inspect --format '{{.Id}}' "$target_image" 2>/dev/null || true)
new_version=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.version"}}' "$target_image" 2>/dev/null || true)
if [[ -n $prev_image_id && $prev_image_id == "$new_image_id" && $target_image == "$current_env_image" && $prev_state == running && $prev_health == healthy ]]; then
  printf '当前运行的 Shion 已是最新镜像（版本=%s），无需升级。\n' "${new_version:-$target_image}"
  exit 0
fi

# Prepare upgrade backup directory and metadata.
[[ -d $backups_root ]] || mkdir -m 700 "$backups_root"
stamp=$(date -u +%Y%m%dT%H%M%SZ)
safe_old_ver=${prev_version:-unknown}
safe_old_ver=$(printf '%s' "$safe_old_ver" | tr -c 'A-Za-z0-9._-' '_')
backup_name="${stamp}-${safe_old_ver}"
backup_dir=$backups_root/$backup_name
mkdir -m 700 "$backup_dir"

cp -p "$root/.env" "$backup_dir/env.bak"
chmod 600 "$backup_dir/env.bak"

backup_file='none'
if [[ $skip_backup == true ]]; then
  printf '[2/4] 已按 --skip-backup 跳过数据库自动快照。\n'
else
  printf '[2/4] 正在创建升级前数据库快照…\n'
  backup_database "$root" "$db_type" "$backup_dir" "${prev_image_id:-$new_image_id}"
fi

cat > "$backup_dir/meta.env" <<EOF
CREATED_AT=${stamp}
DB_TYPE=${db_type}
PREV_VERSION=${prev_version:-unknown}
PREV_ENV_IMAGE=${current_env_image}
PREV_IMAGE_ID=${prev_image_id}
PREV_REPO_DIGEST=${prev_repo_digest}
TARGET_IMAGE=${target_image}
TARGET_VERSION=${new_version:-unknown}
BACKUP_FILE=${backup_file}
EOF
chmod 600 "$backup_dir/meta.env"
printf '%s\n' "$backup_name" > "$last_pointer"
chmod 600 "$last_pointer"

if [[ $target_image != "$current_env_image" ]]; then
  update_env_image "$root/.env" "$target_image"
fi

printf '[3/4] 正在启动新版本容器（%s）…\n' "${new_version:-$target_image}"
up_ok=true
if ! (cd "$root" && docker compose up -d shion); then
  up_ok=false
fi

if [[ $up_ok == true ]]; then
  printf '[4/4] 正在等待新版本健康检查通过（最长 %s 秒）…\n' "${timeout}"
  if wait_healthy "$root" "$timeout"; then
    prune_backups "$backups_root" "$keep_backups" "$backup_name"
    printf '\n升级完成！\n'
    printf '  版本变化：%s -> %s\n' "${prev_version:-未运行}" "${new_version:-unknown}"
    printf '  当前镜像：%s\n' "$target_image"
    printf '  升级快照：%s（如需回滚请执行 ./upgrade.sh --rollback）\n' "$backup_dir"
    exit 0
  fi
fi

printf '\n新版本启动或健康检查失败，最近日志如下：\n' >&2
(cd "$root" && docker compose logs --tail 80 shion) >&2 || true

if [[ -n $prev_image_id || -n $prev_repo_digest ]]; then
  printf '\n正在自动回滚至升级前版本（%s）…\n' "${prev_version:-$current_env_image}" >&2
  if perform_rollback "$root" "$backup_dir" "$timeout"; then
    fail '升级失败，已自动回滚至升级前版本与数据库快照。'
  else
    fail "升级失败且自动回滚异常，请查看日志并检查快照目录：${backup_dir}"
  fi
else
  # Fresh deployment with no previous container: restore .env only.
  cp -f "$backup_dir/env.bak" "$root/.env"
  chmod 600 "$root/.env"
  fail "新版本启动失败（无旧容器可回滚），已恢复原 .env 配置。"
fi
