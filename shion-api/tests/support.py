"""Shared offline fixtures: in-memory ORM sessions and isolated domain states."""

import itertools
import json
import subprocess
import sys
from contextlib import asynccontextmanager
from functools import cache
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import IsolatedAsyncioTestCase
from unittest.mock import Mock, patch

from sqlalchemy import Table, create_engine, event
from sqlalchemy.orm import Session

from app.core import ids, vault
from app.core.database import Database
from app.models import (
    Client,
    ClientRuntime,
    ExternalInbound,
    InboundIdentity,
    Log,
    Notification,
    Schedule,
    Setting,
    Task,
    User,
    XrayPublication,
    XrayVersion,
)
from app.schemas.config import DatabaseConfig
from app.services.fleet import clients
from app.services.fleet.master_migration import MigrationState
from app.services.fleet.transport import TransportState
from app.services.xray import service as xray


def required_row[Row](session: Session, model: type[Row], key: str) -> Row:
    row = session.get(model, key)
    assert row is not None
    return row


class AsyncSessionAdapter:
    def __init__(self, session):
        self.inner = session

    async def get(self, model, key):
        return self.inner.get(model, key)

    async def scalar(self, statement):
        return self.inner.scalar(statement)

    async def scalars(self, statement):
        return self.inner.scalars(statement)

    async def execute(self, statement):
        return self.inner.execute(statement)

    async def delete(self, row):
        self.inner.delete(row)

    def add(self, row):
        self.inner.add(row)

    async def flush(self):
        self.inner.flush()

    def add_all(self, rows):
        self.inner.add_all(rows)

    async def refresh(self, row):
        self.inner.refresh(row)


class MemoryCase(IsolatedAsyncioTestCase):
    def setUp(self):
        # Replace the generator, not ColumnDefault.arg: SQLAlchemy memoizes defaults
        # after real database inserts, so mutating column defaults is order-dependent.
        counter = itertools.count(1000)
        self.id_generator = Mock(spec=ids.Snowflake)
        self.id_generator.next.side_effect = lambda: str(next(counter))
        self.enterContext(patch.object(ids, "_generator", self.id_generator))
        self.enterContext(patch.object(vault, "_root", "offline-test-root-" * 4))
        vault.cipher.cache_clear()
        self.addCleanup(vault.cipher.cache_clear)
        self.engine = create_engine("sqlite:///:memory:")
        self.addCleanup(self.engine.dispose)
        for model in (
            Client,
            ClientRuntime,
            XrayVersion,
            XrayPublication,
            InboundIdentity,
            Setting,
            Log,
            Task,
            ExternalInbound,
        ):
            table = model.__table__
            assert isinstance(table, Table)
            table.create(self.engine)
        self.sessions = []
        self.fail_commit = False
        self.db = Mock(spec=Database)
        self.db.session = self.session
        self.clients = clients.ClientState(self.db, Mock())
        self.transport = TransportState(self.clients)
        self.tasks = Mock()
        self.tasks.closing = False
        self.state = xray.XrayState(self.db, self.clients, self.transport, self.tasks, Mock(), Mock())
        self.migration = MigrationState(self.db, self.clients, self.transport, self.tasks, self.state)
        with Session(self.engine) as session:
            for cid in ("1", "2"):
                session.add(
                    Client(
                        id=cid,
                        name="node-" + cid,
                        token_hash=cid * 64,
                        token_ciphertext="unused",
                        runtime=ClientRuntime(authorization_receipt={"report": {"test_client": cid}}),
                    )
                )
                session.add(
                    XrayVersion(
                        id=cid + "01",
                        client_id=cid,
                        version=1,
                        editor={"rules": [], "inbounds": []},
                        config="{}",
                        digest="a" * 64,
                        actor="test",
                        description="",
                    )
                )
                session.add(XrayPublication(id=cid + "0", client_id=cid, version=1, status="pending", report={}))
                session.add(InboundIdentity(id=cid + "02", client_id=cid, editor_id="inbound"))
            session.commit()

    @asynccontextmanager
    async def session(self, *, write=False, lock_key=None):
        self.sessions.append((write, lock_key))
        with Session(self.engine, expire_on_commit=False) as session:
            try:
                yield AsyncSessionAdapter(session)
                if write:
                    if self.fail_commit:
                        raise RuntimeError("simulated commit failure")
                    session.commit()
            except BaseException:
                session.rollback()
                raise

    def status(self, **changes):
        return {
            "running": False,
            "stopped": True,
            "sync_status": "unconfigured",
            "cached_revision": "",
            "applied_revision": "",
            "desired_revision": "",
            "retired_revision": "",
            **changes,
        }

    def exchange_mocks(self):
        geo = self.enterContext(patch.object(xray._geodata_service, "agent_configuration", return_value={}))
        ingest = self.enterContext(patch.object(xray.authorization_service, "ingest", return_value=None))
        grant = self.enterContext(patch.object(xray, "current_authorization", return_value={"revision": "g1"}))
        self.enterContext(patch.object(xray, "notification_in_session", return_value=None))
        return geo, ingest, grant


class DomainCase(MemoryCase):
    def setUp(self):
        super().setUp()
        for model in (Schedule, Notification, User):
            table = model.__table__
            assert isinstance(table, Table)
            table.create(self.engine)


class SQLiteCase(IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.directory = self.enterContext(TemporaryDirectory(dir=Path.cwd()))
        self.root = Path(self.directory)
        self.enterContext(patch.object(vault, "_root", "database-test-secret-" * 4))
        vault.cipher.cache_clear()
        self.addCleanup(vault.cipher.cache_clear)
        self.db = Database(DatabaseConfig(path="nested/shion.db"), str(self.root / "data"))
        self.addAsyncCleanup(self.db.close)
        await self.db.initialize()
        ids.start_ids(0, self.db.data_dir)
        self.addCleanup(ids.stop_ids)

    async def seed_setting(self):
        async with self.db.session(write=True) as session:
            session.add(Setting(key="test", value={"count": 0}))

    def trace(self):
        statements = []

        def record(conn, cursor, statement, parameters, context, executemany):
            statements.append(statement)

        event.listen(self.db.engine.sync_engine, "before_cursor_execute", record)
        self.addCleanup(event.remove, self.db.engine.sync_engine, "before_cursor_execute", record)
        return statements


@cache
def application_table_names() -> frozenset[str]:
    """Inspect the real application import graph, independent of test collection.

    Isolated, unmounted domains may define ORM classes in their own tests. They
    must not change which tables application startup is required to migrate.
    Importing main in a fresh interpreter also catches models used by registered
    routes/lifecycle even if somebody forgot to export them from models.__init__.
    """
    result = subprocess.run(
        [
            sys.executable,
            "-B",
            "-c",
            "import json; import app.main; from app.models import Base; print(json.dumps(sorted(Base.metadata.tables)))",
        ],
        cwd=Path(__file__).resolve().parents[1],
        capture_output=True,
        text=True,
        check=True,
        timeout=20,
    )
    return frozenset(json.loads(result.stdout))


def production_authorization(case):
    """Use the real ledger provider in authorization tests, including its storage."""
    from app import models
    from app.services.plans.authorization import PlansAuthorizationProvider
    from app.services.plans.service import PlanResources
    from app.services.xray.policies import AuthorizationState

    for name in models.__all__:
        model = getattr(models, name)
        if isinstance(model, type) and hasattr(model, "__table__"):
            model.__table__.create(case.engine, checkfirst=True)
    plans = PlanResources(case.db, case.clients)
    return AuthorizationState(case.db, PlansAuthorizationProvider(plans))


def http_proof(token: str, binding: bytes = b"", purpose: bytes = b"shion-http-push-v1") -> str:
    import base64
    import hashlib
    import hmac

    return (
        "Shion-Proof "
        + hashlib.sha256(token.encode()).hexdigest()
        + ":"
        + base64.b64encode(hmac.digest(token.encode(), purpose + binding, "sha256")).decode()
    )
