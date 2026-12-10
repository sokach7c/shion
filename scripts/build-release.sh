#!/usr/bin/env bash
# Builds the deployment bundle shion-X.Y.Z.zip (+ shion-X.Y.Z.zip.sha256) from repository templates.
#
#   scripts/build-release.sh X.Y.Z [--output DIR] [--image-repo REPO]
#       Zip and checksum into DIR (default dist/). Existing archives are never overwritten.
#   scripts/build-release.sh test
#       Refresh an unpacked test deployment in dev_test/ (templates only; data is kept).
#
# The bundle pins its image to REPO:X.Y.Z (default sokacho/shion), clears auth.secret_key and
# server.route_prefix in the config template, and refuses a .env.example carrying a password.
# Entries get fixed modes, a fixed 1980-01-01 timestamp and sorted order, so the same inputs
# always produce a byte-identical archive.
set -euo pipefail
umask 022

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
fail() { printf '%s\n' "$*" >&2; exit 1; }
usage() { sed -n '2,13p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }

semver='^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'
version=''
output=$root/dist
image_repo=sokacho/shion
while (($# > 0)); do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --output) (($# >= 2)) || fail '--output 缺少目录'; output=$2; shift 2 ;;
    --image-repo) (($# >= 2)) || fail '--image-repo 缺少仓库名'; image_repo=$2; shift 2 ;;
    -*) usage >&2; exit 2 ;;
    *) [[ -z $version ]] || { usage >&2; exit 2; }; version=$1; shift ;;
  esac
done
[[ $version == test || $version =~ $semver ]] || { usage >&2; exit 2; }
[[ $image_repo =~ ^([a-z0-9][a-z0-9.-]*(:[0-9]+)?/)?[a-z0-9][a-z0-9._/-]*$ ]] || fail "镜像仓库名无效：$image_repo"

work=$(mktemp -d "${TMPDIR:-/tmp}/shion-release.XXXXXX")
trap 'rm -rf -- "$work"' EXIT
stage=$work/shion
mkdir "$stage"

# ------------------------------------------------------------------ inputs --

# config.example.yml: exactly one auth.secret_key and server.route_prefix, both single-line, cleared.
awk '
  function indent(line) { match(line, /^ */); return RLENGTH }
  /^[a-z_]+:([[:space:]]|$)/ { section = substr($0, 1, index($0, ":") - 1) }
  pending != "" && $0 !~ /^[[:space:]]*(#.*)?$/ {
    if (indent($0) > 2) { print "示例 " pending " 必须是单行字段，拒绝打包无法安全清空的内容。" > "/dev/stderr"; bad = 1 }
    pending = ""
  }
  section == "auth" && /^  secret_key:/ { secret++; pending = "secret_key"; print "  secret_key: \"\""; next }
  section == "server" && /^  route_prefix:/ { prefix++; pending = "route_prefix"; print "  route_prefix: \"\""; next }
  { print }
  END {
    if (secret != 1 || prefix != 1) { print "示例必须各包含一个 auth.secret_key 和 server.route_prefix 字段。" > "/dev/stderr"; exit 1 }
    if (bad) exit 1
  }' "$root/shion-api/config.example.yml" > "$stage/config.example.yml"

# .env.example: one empty POSTGRES_PASSWORD and nothing else that looks like a credential value.
passwords=$(grep -c '^POSTGRES_PASSWORD=' "$root/.env.example" || true)
if [[ $passwords != 1 ]] || ! grep -qx 'POSTGRES_PASSWORD=' "$root/.env.example"; then
  fail '.env.example 必须且只能包含一个空的 POSTGRES_PASSWORD，拒绝打包凭据。'
fi

for name in compose.yaml compose.postgres.yaml .env.example; do
  [[ -f $root/$name && ! -L $root/$name ]] || fail "缺少普通构建输入文件：$name"
  cp "$root/$name" "$stage/$name"
done

# setup.sh: pin the image of this release (dev_test keeps the repository default).
image_line="readonly SHION_IMAGE_DEFAULT='sokacho/shion:latest' # release-image"
[[ $(grep -cxF "$image_line" "$root/scripts/setup.sh") == 1 ]] || fail 'setup.sh 缺少唯一的 release-image 标记行。'
if [[ $version == test ]]; then
  cp "$root/scripts/setup.sh" "$stage/setup.sh"
else
  awk -v line="$image_line" -v pinned="readonly SHION_IMAGE_DEFAULT='$image_repo:$version' # release-image" \
    '$0 == line { print pinned; next } { print }' "$root/scripts/setup.sh" > "$stage/setup.sh"
  sed -i.bak "s|^SHION_IMAGE=.*|SHION_IMAGE=$image_repo:$version|" "$stage/.env.example"
  rm -f -- "$stage/.env.example.bak"
fi
bash -n "$stage/setup.sh"

chmod 0644 "$stage"/config.example.yml "$stage"/compose.yaml "$stage"/compose.postgres.yaml "$stage"/.env.example
chmod 0755 "$stage/setup.sh" "$stage"
install -d -m 0700 "$stage/data" "$stage/logs"
install -d -m 0711 "$stage/pg-data"

# --------------------------------------------------------------- test mode --

if [[ $version == test ]]; then
  target=$root/dev_test
  mkdir -p "$target"
  for name in config.example.yml compose.yaml compose.postgres.yaml .env.example setup.sh; do
    cp -p "$stage/$name" "$target/$name"
  done
  for directory in data logs pg-data; do
    [[ -d $target/$directory ]] || cp -Rp "$stage/$directory" "$target/$directory"
  done
  printf '%s\n' "$target"
  exit 0
fi

# ---------------------------------------------------------------- archive --

command -v zip >/dev/null 2>&1 || fail '需要 zip 命令（例如 apt-get install zip）。'
archive=shion-$version.zip
mkdir -p "$output"
output=$(cd -- "$output" && pwd)
[[ ! -e $output/$archive ]] || fail "$output/$archive 已存在，发布包不可覆盖。"

export TZ=UTC
find "$stage" -exec touch -h -t 198001010000.00 {} +
(cd "$work" && find shion -print | LC_ALL=C sort | zip -X -q "$work/$archive" -@)

if command -v sha256sum >/dev/null 2>&1; then
  (cd "$work" && sha256sum "$archive") > "$work/$archive.sha256"
else
  (cd "$work" && shasum -a 256 "$archive") > "$work/$archive.sha256"
fi
mv "$work/$archive" "$work/$archive.sha256" "$output/"
printf '%s\n%s\n' "$output/$archive" "$output/$archive.sha256"
