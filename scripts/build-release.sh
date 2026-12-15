#!/usr/bin/env bash
# Builds the versionless deployment bundle shion.zip (+ shion.zip.sha256) from repository templates.
#
#   scripts/build-release.sh [--output DIR] [--image-repo REPO]
#       Zip and checksum into DIR (default dist/). Overwrites existing shion.zip cleanly.
#   scripts/build-release.sh test [--image-repo REPO]
#       Refresh an unpacked test deployment in dev_test/ (templates only; data and .env are kept).
#
# The bundle uses REPO:latest (default sokacho/shion:latest) across setup.sh, .env.example and
# compose.yaml, and refuses a .env.example carrying any secret, route prefix, or database password.
# Entries get fixed modes, a fixed 1980-01-01 timestamp and sorted order, so the same inputs
# always produce a byte-identical archive.
set -euo pipefail
umask 022

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
fail() { printf '%s\n' "$*" >&2; exit 1; }
usage() { sed -n '2,12p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }

mode=release
output=$root/dist
image_repo=sokacho/shion
while (($# > 0)); do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --output) (($# >= 2)) || fail '--output 缺少目录'; output=$2; shift 2 ;;
    --image-repo) (($# >= 2)) || fail '--image-repo 缺少仓库名'; image_repo=$2; shift 2 ;;
    test) [[ $mode == release ]] || { usage >&2; exit 2; }; mode='test'; shift ;;
    *) usage >&2; exit 2 ;;
  esac
done
[[ $image_repo =~ ^([a-z0-9][a-z0-9.-]*(:[0-9]+)?/)?[a-z0-9][a-z0-9._/-]*$ ]] || fail "镜像仓库名无效：${image_repo}"

image_ref="${image_repo}:latest"

work=$(mktemp -d "${TMPDIR:-/tmp}/shion-release.XXXXXX")
trap 'rm -rf -- "$work"' EXIT
stage=$work/shion
mkdir "$stage"

# ------------------------------------------------------------------ inputs --

# .env.example: sensitive fields must each appear exactly once and stay empty.
for key in SHION_SECRET_KEY SHION_ROUTE_PREFIX POSTGRES_PASSWORD; do
  count=$(grep -c "^${key}=" "$root/.env.example" || true)
  if [[ $count != 1 ]] || ! grep -qx "${key}=" "$root/.env.example"; then
    fail ".env.example 必须且只能包含一个空的 ${key}，拒绝打包凭据或固定前缀。"
  fi
done
[[ $(grep -c '^SHION_IMAGE=' "$root/.env.example" || true) == 1 ]] || fail '.env.example 必须且只能包含一个 SHION_IMAGE 配置项。'

for name in compose.yaml compose.postgres.yaml .env.example; do
  [[ -f $root/$name && ! -L $root/$name ]] || fail "缺少普通构建输入文件：${name}"
  cp "$root/$name" "$stage/$name"
done

# Pin the image repository to <repo>:latest across setup.sh, start.sh, upgrade.sh, .env.example and compose.yaml.
image_line="readonly SHION_IMAGE_DEFAULT='sokacho/shion:latest' # release-image"
for script_name in setup.sh start.sh upgrade.sh; do
  [[ -f $root/scripts/$script_name && ! -L $root/scripts/$script_name ]] || fail "缺少脚本文件：scripts/${script_name}"
  [[ $(grep -cxF "$image_line" "$root/scripts/$script_name") == 1 ]] ||
    fail "${script_name} 缺少唯一的 release-image 标记行。"
  awk -v line="$image_line" -v pinned="readonly SHION_IMAGE_DEFAULT='${image_ref}' # release-image" \
    '$0 == line { print pinned; next } { print }' "$root/scripts/$script_name" > "$stage/$script_name"
done
[[ -f $root/scripts/stop.sh && ! -L $root/scripts/stop.sh ]] || fail '缺少脚本文件：scripts/stop.sh'
cp "$root/scripts/stop.sh" "$stage/stop.sh"

compose_image_line="    image: \${SHION_IMAGE:-sokacho/shion:latest}"
[[ $(grep -cxF "$compose_image_line" "$root/compose.yaml") == 1 ]] || fail 'compose.yaml 缺少唯一的默认镜像行。'
awk -v ref="$image_ref" \
  '/^SHION_IMAGE=/ { print "SHION_IMAGE=" ref; next } { print }' "$root/.env.example" > "$stage/.env.example"
awk -v line="$compose_image_line" -v pinned="    image: \${SHION_IMAGE:-${image_ref}}" \
  '$0 == line { print pinned; next } { print }' "$root/compose.yaml" > "$stage/compose.yaml"
bash -n "$stage/setup.sh" "$stage/start.sh" "$stage/stop.sh" "$stage/upgrade.sh"

chmod 0644 "$stage"/compose.yaml "$stage"/compose.postgres.yaml "$stage"/.env.example
chmod 0755 "$stage/setup.sh" "$stage/start.sh" "$stage/stop.sh" "$stage/upgrade.sh" "$stage"
install -d -m 0700 "$stage/data" "$stage/logs"

# --------------------------------------------------------------- test mode --

if [[ $mode == test ]]; then
  target=$root/dev_test
  mkdir -p "$target"
  for name in compose.yaml compose.postgres.yaml .env.example setup.sh start.sh stop.sh upgrade.sh; do
    cp -p "$stage/$name" "$target/$name"
  done
  for directory in data logs; do
    [[ -d $target/$directory ]] || cp -Rp "$stage/$directory" "$target/$directory"
  done
  printf '%s\n' "$target"
  exit 0
fi

# ---------------------------------------------------------------- archive --

command -v zip >/dev/null 2>&1 || fail '需要 zip 命令（例如 apt-get install zip）。'
archive=shion.zip
mkdir -p "$output"
output=$(cd -- "$output" && pwd)

export TZ=UTC
find "$stage" -exec touch -h -t 198001010000.00 {} +
(cd "$work" && find shion -print | LC_ALL=C sort | zip -X -q "$work/$archive" -@)

if command -v sha256sum >/dev/null 2>&1; then
  (cd "$work" && sha256sum "$archive") > "$work/$archive.sha256"
else
  (cd "$work" && shasum -a 256 "$archive") > "$work/$archive.sha256"
fi
mv -f "$work/$archive" "$work/$archive.sha256" "$output/"
printf '%s\n%s\n' "$output/$archive" "$output/$archive.sha256"
