#!/usr/bin/env bash
# Container entrypoint: `serve` (default) starts the controller; anything else runs as given,
# e.g. `docker compose run --rm shion python /app/shion-api/run.py --reset-admin`.
set -euo pipefail
umask 077
if [[ ${1:-serve} != serve ]]; then
  exec "$@"
fi
exec python /app/shion-api/run.py --config "${SHION_CONFIG:-/app/shion-api/config.yml}"
