#!/usr/bin/env bash
# Builds the controller image into the local Docker engine (never pushes; publishing runs only in
# the Release workflow).
#
#   scripts/build-image.sh [VERSION] [--tag NAME] [--platform linux/amd64|linux/arm64]
#
# VERSION defaults to "dev"; the image is tagged NAME (default shion:VERSION).
set -euo pipefail

root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
fail() { printf '%s\n' "$*" >&2; exit 1; }
usage() { sed -n '2,7p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }

version=dev
tag=''
platform=''
while (($# > 0)); do
  case "$1" in
    -h|--help) usage; exit 0 ;;
    --tag) (($# >= 2)) || fail '--tag 缺少镜像名'; tag=$2; shift 2 ;;
    --platform) (($# >= 2)) || fail '--platform 缺少平台'; platform=$2; shift 2 ;;
    -*) usage >&2; exit 2 ;;
    *) version=$1; shift ;;
  esac
done
[[ $version == dev || $version =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || fail "版本号无效：$version"
tag=${tag:-shion:$version}
[[ -z $platform || $platform =~ ^linux/(amd64|arm64)$ ]] || fail "平台无效：$platform"

if ! command -v docker >/dev/null 2>&1 || ! docker buildx version >/dev/null 2>&1; then
  fail '需要 Docker CLI 与 Buildx。'
fi
revision=$(git -C "$root" rev-parse --verify HEAD 2>/dev/null || printf 'unknown')

args=(--file "$root/Dockerfile" --tag "$tag" --load
  --build-arg "VERSION=$version" --build-arg "REVISION=$revision"
  --build-arg "UI_BUILD_THREADS=${UI_BUILD_THREADS:-2}")
[[ -z $platform ]] || args+=(--platform "$platform")
docker buildx build "${args[@]}" "$root"
printf 'Built %s\n' "$tag"
