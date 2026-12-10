#!/usr/bin/env bash
# Shared local / CI verification for the controller repository.
#
#   ./scripts/check.sh [TARGET...]
#
# Targets (default: api ui scripts deploy):
#   api      ruff check + format, basedpyright, pytest, offline SQLite / PostgreSQL migrations
#   ui       Biome lint, Prettier check, Vitest, Vite build
#   scripts  bash -n / sh -n and shellcheck for every shell script shipped or run by the project
#   deploy   release bundle build + setup.sh scenarios + docker compose config
#   image    build the image locally and smoke-test it with docker compose (needs Docker)
#   all      every target above, including image
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
step() { printf '\n==> [shion] %s\n' "$*"; }
fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }
require() { command -v "$1" >/dev/null 2>&1 || fail "缺少必要命令：$1"; }
usage() { sed -n '2,13p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }

cleanup_paths=()
cleanup_compose=()
cleanup() {
  local entry
  for entry in ${cleanup_compose[@]+"${cleanup_compose[@]}"}; do
    (cd "$entry" && docker compose down --volumes --remove-orphans >/dev/null 2>&1) || true
  done
  for entry in ${cleanup_paths[@]+"${cleanup_paths[@]}"}; do
    rm -rf -- "$entry"
  done
}
trap cleanup EXIT

scratch() {
  local dir
  dir=$(mktemp -d "${TMPDIR:-/tmp}/shion-check.XXXXXX")
  cleanup_paths+=("$dir")
  printf '%s' "$dir"
}

# ---------------------------------------------------------------------- api --
run_api() {
  require uv
  step '后端：ruff / basedpyright / pytest / 迁移'
  (
    cd "$root/shion-api"
    uv run ruff check .
    uv run ruff format --check .
    uv run basedpyright
    uv run pytest -q
    uv run alembic upgrade head --sql >/dev/null
    uv run alembic -x dialect=postgresql upgrade head --sql >/dev/null
  )
}

# ----------------------------------------------------------------------- ui --
run_ui() {
  require pnpm
  step '前端：Biome / Prettier / Vitest / 构建'
  (
    cd "$root/shion-ui"
    pnpm lint
    pnpm format:check
    pnpm test
    VITE_APP_TITLE="${VITE_APP_TITLE:-Shion}" \
      ROLLDOWN_WORKER_THREADS="${ROLLDOWN_WORKER_THREADS:-2}" \
      RAYON_NUM_THREADS="${RAYON_NUM_THREADS:-2}" \
      pnpm build
  )
}

# ------------------------------------------------------------------ scripts --
shellcheck_cmd() {
  if command -v shellcheck >/dev/null 2>&1; then
    printf 'shellcheck'
  elif command -v uvx >/dev/null 2>&1; then
    printf 'uvx --quiet --from shellcheck-py shellcheck'
  else
    fail '需要 shellcheck（brew/apt install shellcheck，或安装 uv 以便 uvx 运行）。'
  fi
}

run_scripts() {
  step 'Shell 脚本：语法与 shellcheck'
  local -a own=(scripts/check.sh scripts/setup.sh scripts/build-release.sh scripts/build-image.sh deploy/entrypoint.sh)
  local -a builtin=()
  local -a sc
  local file
  # Tool scripts the controller dispatches to nodes run under /bin/sh as root.
  while IFS= read -r file; do builtin+=("$file"); done < <(cd "$root" && find shion-api/app/services/fleet/builtin -name '*.sh' | LC_ALL=C sort)
  read -r -a sc <<< "$(shellcheck_cmd)"
  (
    cd "$root"
    bash -n "${own[@]}" shion-api/app/resources/agent-bootstrap.sh
    for file in "${builtin[@]}"; do sh -n "$file"; done
    "${sc[@]}" --severity=style "${own[@]}"
    # The bootstrap is served with a shebang prepended by the controller.
    "${sc[@]}" --severity=warning --shell=bash shion-api/app/resources/agent-bootstrap.sh
    "${sc[@]}" --severity=warning "${builtin[@]}"
  )
}

# ------------------------------------------------------------------- deploy --
assert_line() { grep -qxF -- "$2" "$1" || fail "$1 缺少：$2"; }
assert_match() { grep -qE -- "$2" "$1" || fail "$1 不匹配：$2"; }
assert_absent() { if grep -qF -- "$2" "$1"; then fail "$1 不应包含：$2"; fi; }

unpack() {
  local target=$1
  mkdir -p "$target"
  (cd "$target" && unzip -q "$2")
  printf '%s/shion' "$target"
}

run_deploy() {
  require docker
  require unzip
  step '部署：Compose 模板、发布包与 setup.sh 场景'
  local work bundle dir before after
  (cd "$root" && POSTGRES_PASSWORD=placeholder docker compose --env-file .env.example --file compose.yaml config --quiet)
  (cd "$root" && POSTGRES_PASSWORD=placeholder docker compose --env-file .env.example --file compose.yaml --file compose.postgres.yaml config --quiet)

  work=$(scratch)
  "$root/scripts/build-release.sh" 0.0.0 --output "$work/release" >/dev/null
  bundle=$work/release/shion-0.0.0.zip
  (cd "$work/release" && if command -v sha256sum >/dev/null 2>&1; then sha256sum -c shion-0.0.0.zip.sha256; else shasum -a 256 -c shion-0.0.0.zip.sha256; fi) >/dev/null

  # PostgreSQL defaults, pinned release image, idempotent rerun.
  dir=$(unpack "$work/pg" "$bundle")
  "$dir/setup.sh" --non-interactive --db postgresql >/dev/null
  before=$(cat "$dir/config.yml" "$dir/.env")
  "$dir/setup.sh" --non-interactive --db sqlite >/dev/null
  after=$(cat "$dir/config.yml" "$dir/.env")
  [[ $before == "$after" ]] || fail '重复执行 setup.sh 修改了已有配置'
  assert_line "$dir/.env" 'SHION_IMAGE=sokacho/shion:0.0.0'
  assert_line "$dir/.env" 'SHION_PORT=29880'
  assert_match "$dir/.env" '^POSTGRES_PASSWORD=[0-9a-f]{64}$'
  assert_match "$dir/config.yml" '^  route_prefix: "[a-z0-9]{16}"$'
  assert_match "$dir/config.yml" '^  secret_key: "[0-9a-f]{64}"$'
  assert_line "$dir/config.yml" '  type: postgresql'
  assert_line "$dir/config.yml" '  host: postgres'
  assert_absent "$dir/config.yml" 'path: shion.db'
  [[ $(grep '^POSTGRES_PASSWORD=' "$dir/.env" | cut -d= -f2) == "$(sed -n 's/^  password: "\(.*\)"$/\1/p' "$dir/config.yml")" ]] ||
    fail 'config.yml 与 .env 的 PostgreSQL 口令不一致'
  (cd "$dir" && docker compose config --quiet)

  # SQLite, custom port and prefix.
  dir=$(unpack "$work/sqlite" "$bundle")
  "$dir/setup.sh" --non-interactive --db sqlite --port 18080 --route-prefix custom_panel_01 >/dev/null
  assert_line "$dir/.env" 'SHION_PORT=18080'
  assert_line "$dir/.env" 'COMPOSE_FILE=compose.yaml'
  assert_line "$dir/config.yml" '  route_prefix: "custom_panel_01"'
  assert_line "$dir/config.yml" '  path: shion.db'
  (cd "$dir" && docker compose config --quiet)

  # Route prefix disabled.
  dir=$(unpack "$work/noprefix" "$bundle")
  "$dir/setup.sh" --non-interactive --db sqlite --port 28080 --no-route-prefix >/dev/null
  assert_line "$dir/config.yml" '  route_prefix: ""'

  # Existing data without configuration must never get new credentials.
  dir=$(unpack "$work/refuse" "$bundle")
  touch "$dir/data/shion.db"
  if "$dir/setup.sh" --non-interactive >/dev/null 2>&1; then fail '已有数据且缺少配置时 setup.sh 应拒绝执行'; fi
  [[ ! -e $dir/config.yml && ! -e $dir/.env ]] || fail '拒绝执行时不应生成配置'

  # Invalid input exits with status 2.
  local status
  for args in '--db mysql' '--port 70000' '--route-prefix api' '--route-prefix admin12345'; do
    status=0
    # shellcheck disable=SC2086 # intentional word splitting of the argument pairs
    "$dir/setup.sh" --non-interactive $args >/dev/null 2>&1 || status=$?
    [[ $status == 2 ]] || fail "setup.sh $args 应以状态 2 退出（实际 $status）"
  done
}

# -------------------------------------------------------------------- image --
run_image() {
  require docker
  require curl
  step '镜像：本地构建与 docker compose 冒烟测试'
  local work dir status prefix port=39880 tag=shion:check
  "$root/scripts/build-image.sh" --tag "$tag"
  work=$(scratch)
  "$root/scripts/build-release.sh" 0.0.0 --output "$work/release" >/dev/null
  dir=$(unpack "$work/smoke" "$work/release/shion-0.0.0.zip")
  "$dir/setup.sh" --non-interactive --db sqlite --port "$port" >/dev/null
  sed -i.bak "s|^SHION_IMAGE=.*|SHION_IMAGE=$tag|" "$dir/.env"
  cleanup_compose+=("$dir")
  (cd "$dir" && docker compose --project-name shion-check up -d --quiet-pull)
  for _ in $(seq 1 60); do
    status=$(cd "$dir" && docker inspect --format '{{.State.Health.Status}}' "$(docker compose --project-name shion-check ps -q shion)")
    [[ $status == starting ]] || break
    sleep 3
  done
  if [[ $status != healthy ]]; then
    (cd "$dir" && docker compose --project-name shion-check logs --tail 80 shion) >&2 || true
    fail "容器健康检查未通过：$status"
  fi
  prefix=$(sed -n 's/^  route_prefix: "\(.*\)"$/\1/p' "$dir/config.yml")
  curl -fsS "http://127.0.0.1:$port/" >/dev/null || fail '伪装首页不可访问'
  curl -fsS "http://127.0.0.1:$port/$prefix/api/v1/setup/status" | grep -q '"data"' || fail '主控 API 不可访问'
  status=$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/_shion_health")
  [[ $status == 404 ]] || fail "外部访问 /_shion_health 应返回 404（实际 $status）"
}

# --------------------------------------------------------------------- main --
(($# > 0)) || set -- api ui scripts deploy
for target in "$@"; do
  case "$target" in
    -h|--help) usage; exit 0 ;;
    all|api|ui|scripts|deploy|image) ;;
    *) usage >&2; fail "未知目标：$target" ;;
  esac
done
for target in "$@"; do
  case "$target" in
    all) run_api; run_ui; run_scripts; run_deploy; run_image ;;
    *) "run_$target" ;;
  esac
done
printf '\n[shion] 检查全部通过。\n'
