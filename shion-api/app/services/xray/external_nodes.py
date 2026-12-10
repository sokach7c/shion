"""复用原外部入站导入流程；凭据加密、事务写入、字符串 ID。"""

from __future__ import annotations

import asyncio

from sqlalchemy import delete, select

from app.common.errors import NotFound
from app.models.external_inbounds import ExternalInbound


class NodeState:
    def __init__(self, database):
        self.database = database


def public(state: NodeState, row):
    return {
        "id": row.id,
        "subscription_id": None,
        "source": row.source,
        "config": {**row.config_secret, "name": row.name, "type": row.protocol, "server": row.server, "port": row.port},
        "original_link": row.original_link_secret,
        "created_at": row.created_at,
        "updated_at": row.updated_at,
    }


async def list_items(state: NodeState):
    async with state.database.session() as session:
        rows = list(await session.scalars(select(ExternalInbound).order_by(ExternalInbound.id)))
        return await asyncio.to_thread(lambda: [public(state, row) for row in rows])


def prepare(state: NodeState, payload):
    return [
        ExternalInbound(
            source=payload.source,
            name=item.config.name,
            protocol=item.config.type,
            server=item.config.server,
            port=item.config.port,
            config_secret=item.config.model_dump(),
            original_link_secret=item.original_link or None,
        )
        for item in payload.items
    ]


async def import_nodes(state: NodeState, payload):
    rows = prepare(state, payload)
    # 同批验证完成后由 ORM 统一加密写入；事务失败不留下部分节点。
    async with state.database.session(write=True, lock_key="resources") as session:
        session.add_all(rows)
        await session.flush()
        return [row.id for row in rows]


async def edit(state: NodeState, node_id, payload):
    async with state.database.session(write=True, lock_key="resources") as session:
        row = await session.get(ExternalInbound, node_id)
        if row is None:
            raise NotFound("外部入站不存在")
        if payload.config is not None:
            config = payload.config.model_dump()
            previous = public(state, row)["config"]
            if {k: v for k, v in previous.items() if k != "name"} != {k: v for k, v in config.items() if k != "name"}:
                # A saved connection change invalidates the original imported credentials/link.
                row.original_link_secret = None
            row.config_secret = config
            row.name = config["name"]
            row.protocol = config["type"]
            row.server = config["server"]
            row.port = config["port"]
        if payload.name is not None:
            row.name = payload.name
        if payload.source is not None:
            row.source = payload.source
        await session.flush()
        await session.refresh(row)
        return public(state, row)


async def remove(state: NodeState, ids):
    # 重复删除幂等；分批 SQL 共用一个事务，兼容参数数量限制。
    from app.services.xray.references import protect_external_removal

    async with state.database.session(write=True, lock_key="resources") as session:
        await protect_external_removal(session, ids)
        for start in range(0, len(ids), 500):
            await session.execute(delete(ExternalInbound).where(ExternalInbound.id.in_(ids[start : start + 500])))
