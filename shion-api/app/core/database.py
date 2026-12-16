"""SQLite/PostgreSQL connections and short, explicitly controlled transactions."""

import asyncio
import hashlib
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager, nullcontext
from pathlib import Path

from alembic import command
from alembic.config import Config
from loguru import logger
from sqlalchemy import URL, Connection, Table, TextClause, event, inspect, text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from app.core.config import API_ROOT, ConfigError
from app.core.database_errors import SchemaMismatchError, startup_error_reason
from app.core.timezone import runtime_timezone
from app.schemas.config import DatabaseConfig

# Advisory key of the "default" bucket. It is NOT a global mutex: writers holding only other
# buckets (e.g. "client:1") run concurrently with it on PostgreSQL. SQLite serializes all writes.
WRITE_LOCK = 0x5348494F4E
SQLITE_WRITE_TIMEOUT = 5
LockScope = str | tuple[str, ...]
EXCLUSIVE_LOCK = text("SELECT pg_advisory_xact_lock(:key)")
SHARED_LOCK = text("SELECT pg_advisory_xact_lock_shared(:key)")


def migration_config() -> Config:
    config = Config()
    config.set_main_option("script_location", str(Path(__file__).resolve().parents[2] / "migrations"))
    return config


class Database:
    def __init__(self, config: DatabaseConfig, data_dir: str) -> None:
        self.config = config
        directory = Path(data_dir).expanduser()
        self.data_dir = (directory if directory.is_absolute() else API_ROOT / directory).resolve()
        self.sqlite_path: Path | None = None
        self._write_lock = asyncio.Lock()
        self._write_observers: list[Callable] = []
        if config.type == "sqlite":
            path = Path(config.path).expanduser()
            self.sqlite_path = (path if path.is_absolute() else self.data_dir / path).resolve()
            url = URL.create("sqlite+aiosqlite", database=str(self.sqlite_path))
            self.engine = create_async_engine(
                url, connect_args={"timeout": 5}, pool_pre_ping=True, hide_parameters=True
            )
            event.listen(self.engine.sync_engine, "connect", configure_sqlite_connection)
            event.listen(self.engine.sync_engine, "begin", begin_sqlite_transaction)
            return
        pg = config
        url = URL.create(
            "postgresql+psycopg",
            username=pg.user,
            password=pg.password,
            host=pg.host,
            port=pg.port,
            database=pg.database,
        )
        options = {
            "connect_timeout": 10,
            "sslmode": pg.sslmode,
            "options": f"-c timezone={runtime_timezone().key}",
        }
        if pg.sslrootcert:
            options["sslrootcert"] = str(Path(pg.sslrootcert).expanduser().resolve())
        self.engine = create_async_engine(url, connect_args=options, pool_pre_ping=True, hide_parameters=True)

    def prepare_data_directory(self) -> None:
        try:
            private_directory(self.data_dir)
        except PermissionError:
            raise ConfigError(
                f"server.data_dir 无创建权限：{self.data_dir}。"
                "请检查当前配置文件的 server.data_dir 和目录权限（默认 data）。"
                "已有数据时请指向原数据目录并修正权限，不要切换到空目录。"
            ) from None
        except FileExistsError:
            raise ConfigError(f"server.data_dir 指向文件而非目录：{self.data_dir}") from None
        except OSError as error:
            raise ConfigError(f"server.data_dir 无法准备：{self.data_dir}，系统错误号={error.errno}") from None
        if self.sqlite_path is not None:
            try:
                private_directory(self.sqlite_path.parent)
            except OSError as error:
                raise ConfigError(
                    f"SQLite 文件父目录无法准备，请检查 database.path 和目录权限，系统错误号={error.errno}"
                ) from None

    @asynccontextmanager
    async def sqlite_writer(self):
        # Wait before checking out a connection so queued writers do not exhaust the pool.
        await asyncio.wait_for(self._write_lock.acquire(), timeout=SQLITE_WRITE_TIMEOUT)
        try:
            yield
        finally:
            self._write_lock.release()

    async def initialize(self) -> None:
        self.prepare_data_directory()
        stage = "连接"
        try:
            logger.debug("正在连接 {} 数据库", self.config.type)
            async with (
                self.sqlite_writer() if self.config.type == "sqlite" else nullcontext(),
                self.engine.connect() as connection,
            ):
                stage = "迁移"

                def upgrade(sync_connection):
                    config = migration_config()
                    config.attributes["connection"] = sync_connection
                    logger.info("正在检查并执行数据库迁移")
                    command.upgrade(config, "head")
                    verify_schema(sync_connection)
                    logger.info("数据库迁移完成，已更新至最新版本")

                await connection.run_sync(upgrade)
        except Exception as error:  # noqa: BLE001 - 输出固定诊断，不泄露连接凭据或原始异常正文
            reason = startup_error_reason(error)
            logger.opt(exception=True).error("数据库{}失败：原因={}", stage, reason)
            raise ConfigError(f"数据库{stage}失败，异常={type(error).__name__}，原因={reason}") from None

    def observe_writes(self, observer: Callable) -> None:
        """Install transaction-local change tracking with callbacks invoked only after commit."""
        self._write_observers.append(observer)

    @asynccontextmanager
    async def session(
        self,
        *,
        write: bool = False,
        lock_key: LockScope = "default",
        shared_lock_key: LockScope | None = None,
    ) -> AsyncIterator[AsyncSession]:
        """PostgreSQL acquires exclusive and shared transaction locks in one global key order."""
        locks = write_lock_plan(lock_key, shared_lock_key) if write else []
        sqlite = self.config.type == "sqlite"
        async with (
            self.sqlite_writer() if sqlite and write else nullcontext(),
            self.engine.connect() as connection,
        ):
            if sqlite:
                await connection.execution_options(shion_sqlite_write=write)
            await connection.begin()
            async with AsyncSession(bind=connection, expire_on_commit=False, autoflush=write) as session:
                after_commit: set[Callable] = set()
                try:
                    if write and not sqlite:
                        await connection.execute(text("SET LOCAL lock_timeout = '5s'"))
                        for key, statement in locks:
                            await connection.execute(statement, {"key": key})
                    if write:
                        for observer in self._write_observers:
                            observer(session.sync_session, after_commit)
                    yield session
                    if write:
                        await session.flush()
                        await connection.commit()
                        for callback in after_commit:
                            callback()
                    else:
                        await connection.rollback()
                except BaseException:
                    await connection.rollback()
                    raise

    async def close(self) -> None:
        await self.engine.dispose()


def advisory_key(scope: str) -> int:
    """Stable signed bigint namespace; never use Python's randomized hash()."""
    if not isinstance(scope, str) or not scope or len(scope) > 256:
        raise ValueError("Invalid write lock scope")
    if scope == "default":
        return WRITE_LOCK
    return int.from_bytes(
        hashlib.blake2b(scope.encode(), digest_size=8, person=b"shion-db-v1").digest(), "big", signed=True
    )


def write_lock_keys(lock_key: LockScope) -> list[int]:
    if not isinstance(lock_key, (str, tuple)) or not lock_key:
        raise ValueError("Write transaction requires a lock scope")
    scopes = (lock_key,) if isinstance(lock_key, str) else lock_key
    return sorted({advisory_key(scope) for scope in scopes})


def write_lock_plan(lock_key: LockScope, shared_lock_key: LockScope | None = None) -> list[tuple[int, TextClause]]:
    """Resolve overlaps before acquiring anything, so no transaction upgrades a held shared lock."""
    exclusive = write_lock_keys(lock_key)
    if shared_lock_key is None:
        return [(key, EXCLUSIVE_LOCK) for key in exclusive]
    locks = dict.fromkeys(write_lock_keys(shared_lock_key), SHARED_LOCK)
    locks.update(dict.fromkeys(exclusive, EXCLUSIVE_LOCK))
    return sorted(locks.items())


def private_directory(path: Path) -> None:
    """Create every missing ancestor privately without chmod of existing directories."""
    if not path.parent.exists():
        private_directory(path.parent)
    path.mkdir(exist_ok=True, mode=0o700)


def configure_sqlite_connection(connection, record) -> None:
    connection.isolation_level = None
    cursor = connection.cursor()
    try:
        for pragma in (
            "busy_timeout=5000",
            "journal_mode=WAL",
            "synchronous=NORMAL",
            "foreign_keys=ON",
            "temp_store=MEMORY",
        ):
            cursor.execute("PRAGMA " + pragma)
    finally:
        cursor.close()


def expected_tables() -> dict[str, Table]:
    """Application tables exported by app.models (ignoring isolated test-only Base subclasses)."""
    from app import models
    from app.models.base import Base

    tables: dict[str, Table] = {}
    for name in models.__all__:
        value = getattr(models, name)
        if isinstance(value, type) and issubclass(value, Base) and value is not Base:
            table = value.__table__
            if isinstance(table, Table):
                tables[table.name] = table
    return tables


def verify_schema(connection: Connection) -> None:
    try:
        inspector = inspect(connection)
        existing = set(inspector.get_table_names())
        missing_tables: list[str] = []
        missing_columns: list[str] = []
        missing_indexes: list[str] = []
        for name, table in sorted(expected_tables().items()):
            if name not in existing:
                missing_tables.append(name)
                continue
            columns = {column["name"] for column in inspector.get_columns(name)}
            for column in table.columns:
                if column.name not in columns:
                    missing_columns.append(f"{name}.{column.name}")
            required = {index.name for index in table.indexes if index.unique and index.name}
            if not required:
                continue
            if connection.dialect.name == "sqlite":
                indexes = set(
                    connection.scalars(
                        text('SELECT name FROM pragma_index_list(:name) WHERE "unique" = 1'), {"name": name}
                    )
                )
            else:
                indexes = {index["name"] for index in inspector.get_indexes(name) if index["unique"]}
            missing_indexes.extend(sorted(required - indexes))
        if missing_tables or missing_columns or missing_indexes:
            raise SchemaMismatchError(missing_tables, missing_columns, tuple(missing_indexes))
    finally:
        if connection.in_transaction():
            connection.rollback()


def begin_sqlite_transaction(connection) -> None:
    # Both normal sessions and Alembic use this event; SQLAlchemy owns COMMIT/ROLLBACK.
    connection.exec_driver_sql(
        "BEGIN IMMEDIATE" if connection.get_execution_options().get("shion_sqlite_write") else "BEGIN"
    )
