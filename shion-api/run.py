"""Backend startup and application lifecycle for the managed Uvicorn listeners."""

from __future__ import annotations

import argparse
import asyncio
import signal
from pathlib import Path

from loguru import logger

import app.services.identity.auth as _auth_service
from app.core.config import ConfigError, default_env_file, load_config
from app.core.database import Database
from app.core.logging import setup_logger
from app.core.vault import configure, resolve_secret_key
from app.main import create_app


async def wait_for_exit(listener, stop: asyncio.Event):
    """Watch listener completion and replacement without periodic wakeups."""
    stopping = asyncio.create_task(stop.wait())
    try:
        while not stop.is_set():
            listener.changed.clear()
            active = listener.active
            if not listener.switching:
                if len(active) != listener.expected_count or any(item.task.done() for item in active):
                    for item in active:
                        if item.task.done():
                            await item.task
                    raise RuntimeError("后端监听意外退出")
            changed = asyncio.create_task(listener.changed.wait())
            try:
                watched = {stopping, changed}
                if not listener.switching:
                    watched.update(item.task for item in active)
                await asyncio.wait(watched, return_when=asyncio.FIRST_COMPLETED)
            finally:
                changed.cancel()
                await asyncio.gather(changed, return_exceptions=True)
    finally:
        stopping.cancel()
        await asyncio.gather(stopping, return_exceptions=True)


def main():
    parser = argparse.ArgumentParser(description="Shion API")
    parser.add_argument(
        "--env-file",
        help="优先使用 SHION_ENV_FILE，否则依次查找当前目录、上级目录、后端目录的 .env，未找到时直接读取环境变量",
    )
    parser.add_argument("--reset-admin", action="store_true")
    args = parser.parse_args()
    try:
        env_path = Path(args.env_file).expanduser().resolve() if args.env_file is not None else default_env_file()
        config_source = str(env_path) if env_path is not None else "环境变量"
        config = load_config(env_path)
    except ConfigError as error:
        parser.error(str(error))
    if args.reset_admin:
        path = setup_logger(config.logging)

        async def reset():
            database = Database(config.database, config.server.data_dir)
            effective_secret = resolve_secret_key(database.data_dir, config.auth.secret_key)
            config.auth.secret_key = effective_secret
            configure(effective_secret)
            try:
                await _auth_service.reset_admin(database)
                logger.warning("管理员密码已重置，请查看日志文件：{}", path)
            finally:
                await database.close()

        try:
            asyncio.run(reset())
        except ConfigError as error:
            parser.error(str(error))
        return

    async def serve():

        app = create_app(config)
        logger.info("配置来源：{}", config_source)
        stop = asyncio.Event()
        loop = asyncio.get_running_loop()
        for signum in (signal.SIGTERM, signal.SIGINT):
            loop.add_signal_handler(signum, stop.set)
        try:
            async with app.router.lifespan_context(app):
                resources = app.state.resources
                listener = resources.listener
                listener.app = app
                await listener.start()
                logger.info(
                    "Shion 监听已就绪：协议={}，端口={}，主控路径={}",
                    "HTTPS" if listener.tls_map else "HTTP",
                    config.server.port,
                    config.server.base_path or "/",
                )
                await wait_for_exit(listener, stop)
        finally:
            for signum in (signal.SIGTERM, signal.SIGINT):
                loop.remove_signal_handler(signum)

    try:
        asyncio.run(serve())
    except ConfigError as error:
        parser.error(f"配置来源 {config_source}：{error}")


if __name__ == "__main__":
    main()
