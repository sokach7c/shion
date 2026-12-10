"""History retention of audit logs, tasks and publications."""

from sqlalchemy import Table, event
from sqlalchemy.orm import Session
from support import MemoryCase

from app.models import AlertEvent, Log, Notification, Task, XrayPublication, XrayVersion
from app.schemas.history import HistorySettings
from app.services.system import history


class HistoryTests(MemoryCase):
    async def test_history_uses_exists_and_preserves_roots_with_null_references(self):
        for model in (Notification, AlertEvent):
            table = model.__table__
            assert isinstance(table, Table)
            table.create(self.engine)
        old = "2020-01-01T00:00:00.000Z"
        with Session(self.engine) as session:
            for version in (2, 3, 4):
                session.add(
                    XrayVersion(
                        id=str(400 + version),
                        client_id="1",
                        version=version,
                        editor={"rules": []},
                        config="{}",
                        digest="b" * 64,
                        actor="test",
                        description="",
                        restored_from=3 if version == 4 else None,
                        created_at=old,
                    )
                )
            session.add(XrayPublication(id="6", client_id="1", version=2, status="failed", report={}, updated_at=old))
            for key in ("501", "502"):
                session.add(
                    Log(
                        id=key,
                        actor_name="test",
                        action="test",
                        resource="test",
                        status="succeeded",
                        created_at=old,
                    )
                )
            session.add(Task(id="601", kind="test", source="system", status="succeeded", finished_at=old, log_id=None))
            session.add(Task(id="602", kind="test", source="system", status="running", log_id="502"))
            session.commit()
        statements = []

        def record(conn, cursor, statement, parameters, context, executemany):
            statements.append(statement)

        event.listen(self.engine, "before_cursor_execute", record)
        self.addCleanup(event.remove, self.engine, "before_cursor_execute", record)
        counts = await history.retire(history.HistoryState(self.db), HistorySettings())
        self.assertEqual(
            self.sessions, [(True, "resources"), (True, "resources"), (True, "default"), (True, "default")]
        )
        self.assertEqual(counts["xray_publications"], 1)
        self.assertEqual(counts["xray_versions"], 1)
        self.assertEqual(counts["logs"], 1)
        self.assertEqual(counts["tasks"], 1)
        with Session(self.engine) as session:
            self.assertIsNone(session.get(XrayVersion, "402"))
            self.assertIsNotNone(session.get(XrayVersion, "403"))
            self.assertIsNotNone(session.get(XrayVersion, "404"))
            self.assertIsNone(session.get(Log, "501"))
            self.assertIsNotNone(session.get(Log, "502"))
            self.assertIsNotNone(session.get(Task, "602"))
        sql = " ".join(statements).upper()
        self.assertIn("NOT (EXISTS (SELECT", sql)
        self.assertNotIn("NOT IN (SELECT", sql)
