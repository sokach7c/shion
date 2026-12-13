"""Xray 配置版本与发布记录的只读查询，供 Xray 服务及资源解析共用。"""

from sqlalchemy import func, select, tuple_
from sqlalchemy.ext.asyncio import AsyncSession

from app.common.errors import NotFound
from app.models import XrayPublication, XrayVersion


async def latest(db: AsyncSession, model, cid):
    return await db.scalar(select(model).where(model.client_id == cid).order_by(model.id.desc()).limit(1))


async def version(db: AsyncSession, cid, number):
    row = await db.scalar(select(XrayVersion).where(XrayVersion.client_id == cid, XrayVersion.version == number))
    if row is None:
        raise NotFound("配置版本不存在")
    return row


async def latest_many(db: AsyncSession, model, client_ids=None, statuses=None):
    ids = select(func.max(model.id)).group_by(model.client_id)
    if client_ids is not None:
        ids = ids.where(model.client_id.in_(client_ids))
    if statuses is not None:
        ids = ids.where(model.status.in_(statuses))
    return {row.client_id: row for row in await db.scalars(select(model).where(model.id.in_(ids)))}


async def versions_by_pair(db: AsyncSession, pairs):
    if not pairs:
        return {}
    rows = await db.scalars(select(XrayVersion).where(tuple_(XrayVersion.client_id, XrayVersion.version).in_(pairs)))
    return {(row.client_id, row.version): row for row in rows}


async def protected_publications(db: AsyncSession, *, targets=None, applied=None):
    """引用校验与清理共用：目标、最近成功、未决执行及持久化运行/缓存指针。"""
    if targets is None:
        targets = await latest_many(db, XrayPublication)
    if applied is None:
        applied = await latest_many(db, XrayPublication, statuses={"applied"})
    cached = await latest_many(db, XrayPublication, statuses={"applied", "cached"})
    rows = {p.id: p for p in [*targets.values(), *applied.values(), *cached.values()]}
    for p in await db.scalars(
        select(XrayPublication).where(XrayPublication.status.in_(["pending", "applying", "unknown", "superseded"]))
    ):
        if not p.report.get("delivery_retired"):
            rows[p.id] = p
    # 旧记录的平面报告同样是历史恢复依据，不能在升级时丢弃。
    references = set()
    for target in targets.values():
        report = target.report.get("runtime", target.report)
        revisions = [report.get(key) for key in ("cached_revision", "applied_revision", "desired_revision")]
        references.update((target.client_id, revision) for revision in revisions if revision)
    if references:
        for p in await db.scalars(
            select(XrayPublication).where(
                tuple_(XrayPublication.client_id, XrayPublication.id).in_(references),
            )
        ):
            rows[p.id] = p
    return list(rows.values())
