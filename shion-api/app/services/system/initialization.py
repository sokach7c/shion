"""New installations only: insert missing typed settings without rewriting user intent."""

from sqlalchemy import select

from app.core.database import Database
from app.models import Setting
from app.schemas.authorization import LeaseSettings
from app.schemas.config import ServerConfig
from app.schemas.history import HistorySettings
from app.schemas.persistent_settings import AccessSetting, AgentReleaseSetting, GeoDataSetting, NotificationConfig
from app.schemas.storage import StorageConfiguration
from app.schemas.system_settings import SecuritySettings
from app.services.system.settings import write_in_session

DEFAULT_PORT = ServerConfig().port


def default_public_url(port: int = DEFAULT_PORT) -> str:
    return f"http://127.0.0.1:{port}"


async def initialize(db: Database, *, port: int = DEFAULT_PORT):
    defaults = {
        "history.config": HistorySettings(),
        "notifications.config": NotificationConfig(),
        "xray.lease": LeaseSettings(),
        "system.storage": StorageConfiguration(),
        "geodata.config": GeoDataSetting(),
        "agent.updates": AgentReleaseSetting(),
        "system.access": AccessSetting(public_url=default_public_url(port)),
        "security.access": SecuritySettings(),
    }
    async with db.session(write=True) as session:
        for key, model in defaults.items():
            if await session.scalar(select(Setting.id).where(Setting.key == key)) is None:
                await write_in_session(session, key, model)
