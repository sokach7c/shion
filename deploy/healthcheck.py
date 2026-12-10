"""Probe the single local listener health endpoint over HTTP or TLS."""

import asyncio
import os
import sys
from urllib.parse import urlsplit


async def _check():
    sys.path.insert(0, "/app/shion-api")
    from app.core.config import load_config
    from app.core.database import Database
    from app.core.tls import probe, probe_local_tls
    from app.schemas.persistent_settings import AccessSetting
    from app.services.system.settings import read_setting

    config = load_config(os.environ.get("SHION_CONFIG", "/app/shion-api/config.yml"))
    host = {"0.0.0.0": "127.0.0.1", "::": "::1"}.get(config.server.listen, config.server.listen)
    try:
        await probe(host, config.server.port)
        return
    except Exception:
        pass

    database = Database(config.database, config.server.data_dir)
    try:
        access = await read_setting(database, "system.access", AccessSetting)
    finally:
        await database.close()
    hostname = urlsplit(access.public_url).hostname if access.https_enabled and access.public_url else None
    if not hostname:
        raise RuntimeError("Listener HTTP health check failed")
    await probe_local_tls(host, config.server.port, hostname)


def main():
    asyncio.run(_check())


if __name__ == "__main__":
    try:
        main()
    except Exception:
        print("Shion local health check failed", file=sys.stderr)
        sys.exit(1)
