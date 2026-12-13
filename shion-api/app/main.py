from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from loguru import logger

from app.api.body_limit import BodyLimitMiddleware
from app.api.camouflage import CamouflageMiddleware
from app.api.exceptions import register_exception_handlers
from app.api.response import error_response
from app.api.static import camouflage_page, mount_frontend, mount_portal
from app.api.v1 import (
    alerts,
    auth,
    certificates,
    clash,
    clients,
    external_nodes,
    fake_sites,
    infrastructure,
    links,
    master_migration,
    metrics,
    my_subscription,
    plans,
    profile,
    setup,
    system_settings,
    tools,
    users,
    warp,
    xray,
)
from app.core.config import load_config
from app.core.database import Database
from app.core.ids import start_ids, stop_ids
from app.core.logging import setup_logger
from app.core.vault import configure, resolve_secret_key
from app.lifecycle import build_resources, close_resources, start_resources
from app.schemas.config import AppConfig


def create_app(config: AppConfig | None = None) -> FastAPI:
    config = config or load_config()
    configured_secret = config.auth.secret_key
    configure(config.auth.secret_key)
    setup_logger(config.logging)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        database = Database(config.database, config.server.data_dir)
        resources = None
        ids_started = False
        try:
            await database.initialize()  # Prepares data_dir before the ID worker state lands there.
            effective_secret = resolve_secret_key(database.data_dir, configured_secret)
            config.auth.secret_key = effective_secret
            configure(effective_secret)
            start_ids(config.ids.worker_id, database.data_dir)
            ids_started = True
            resources = build_resources(config, database, configured_secret_key=configured_secret)
            app.state.resources = resources
            if not await start_resources(resources):
                logger.info("系统尚未初始化，请打开浏览器访问初始化页面完成配置或上传备份恢复")
            yield
        finally:
            try:
                if resources is not None:
                    await close_resources(resources)
            finally:
                try:
                    await database.close()
                finally:
                    if ids_started:
                        stop_ids()

    app = FastAPI(
        title="Shion API", version="0.1.0", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None
    )
    app.state.config = config
    register_exception_handlers(app)
    for router in (
        auth.router,
        setup.router,
        certificates.router,
        clash.router,
        fake_sites.router,
        fake_sites.public_router,
        warp.router,
        tools.router,
        metrics.router,
        metrics.settings_router,
        metrics.remote_router,
        alerts.router,
        my_subscription.router,
        plans.router,
        profile.router,
        users.router,
        clients.router,
        clients.remote_router,
        xray.router,
        xray.remote_router,
        external_nodes.router,
        master_migration.router,
        master_migration.remote_router,
        infrastructure.router,
        system_settings.router,
    ):
        app.include_router(router, prefix="/api/v1")

    app.include_router(links.router)

    @app.middleware("http")
    async def security_headers(request: Request, call_next):
        state = getattr(app.state, "resources", None)
        if state and state.database.maintenance:
            return error_response("系统正在恢复，请稍后重试", status_code=503, error_code="maintenance")
        response = await call_next(request)
        if not request.scope.get("shion.static"):
            response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        return response

    app.add_middleware(BodyLimitMiddleware)
    app.add_middleware(
        CamouflageMiddleware,
        base_path=config.server.base_path,
        camouflage_file=camouflage_page,
    )

    @app.get("/_shion_health", include_in_schema=False)
    async def readiness():
        return {"ready": True}

    mount_portal(app)
    mount_frontend(app)
    return app
