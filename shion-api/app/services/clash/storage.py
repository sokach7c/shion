"""模板与订阅持久化；加密交给 ORM 类型，事务兼容 SQLite 与 PostgreSQL。"""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, select, update
from sqlalchemy.orm import defer

from app.core.database import Database
from app.models import SubscriptionLink
from app.models.base import utc_now
from app.models.clash import ClashSubscription, ClashTemplate
from app.models.storage_types import utc_timestamp
from app.parsers.util import Json
from app.services.clash.builder.validation import CACHE_TTL_SECONDS, ClashError, require_unique_name, storage_id
from app.services.clash.sources.refresh import (
    empty_auto_update_state,
)
from app.services.clash.sources.userinfo import (
    normalize_response_info,
    normalize_user_info,
)
from app.services.subscription import short_links

_STATE_FIELDS = {
    "externalFailureCount": "external_failure_count",
    "failureSourceState": "failure_source_state",
    "lastFailedAt": "last_failed_at",
    "lastAttemptedAt": "last_attempted_at",
    "nodeQuotaFailureCount": "node_quota_failure_count",
    "lastNodeQuotaExceededAt": "last_node_quota_exceeded_at",
    "lastNodeQuotaActual": "last_node_quota_actual",
    "lastNodeQuotaLimit": "last_node_quota_limit",
    "disabledAt": "disabled_at",
    "disabledReason": "disabled_reason",
    "disabledPreviousInterval": "disabled_previous_interval",
}


class ClashRepository:
    def __init__(self, database: Database) -> None:
        self.database = database

    def _public(self, row: ClashTemplate | ClashSubscription, *, exclude=()) -> Json:
        return {
            c.name: getattr(row, c.name)
            for c in row.__table__.columns
            if c.name != "token_digest" and c.name not in exclude
        }

    async def list_templates(self) -> list[Json]:
        async with self.database.session() as session:
            rows = await session.scalars(
                select(ClashTemplate).order_by(ClashTemplate.updated_at.desc(), ClashTemplate.id)
            )
            return [self._public(row) for row in rows]

    async def get_template(self, template_id: str) -> Json | None:
        template_id = storage_id(template_id)
        async with self.database.session() as session:
            row = await session.scalar(select(ClashTemplate).where(ClashTemplate.id == template_id))
            return self._public(row) if row is not None else None

    async def insert_template(self, name: str, description: str, config: Json) -> Json:
        async with self.database.session(write=True, lock_key="clash") as session:
            await require_unique_name(session, ClashTemplate, name)
            row = ClashTemplate(name=name, description=description, config=config)
            session.add(row)
            await session.flush()
            await session.refresh(row)
            return self._public(row)

    async def update_template(self, template_id: str, fields: Json, expected_version: int) -> Json | None:
        template_id = storage_id(template_id)
        columns = {
            "name": fields.get("name"),
            "description": fields.get("description"),
            "config": fields["config"] if "config" in fields else None,
        }
        async with self.database.session(write=True, lock_key="clash") as session:
            row = await session.scalar(select(ClashTemplate).where(ClashTemplate.id == template_id).with_for_update())
            if row is None:
                return None
            if row.version != expected_version:
                raise ClashError("模板已被修改，请刷新后重试", 409)
            row.version += 1
            if columns["name"] is not None:
                await require_unique_name(session, ClashTemplate, columns["name"], template_id)
            for key, value in columns.items():
                if value is not None:
                    setattr(row, key, value)
            await session.flush()
            await session.refresh(row)
            return self._public(row)

    async def delete_template(self, template_id: str) -> bool:
        template_id = storage_id(template_id)
        async with self.database.session(write=True, lock_key="clash") as session:
            result = await session.scalar(
                delete(ClashTemplate).where(ClashTemplate.id == template_id).returning(ClashTemplate.id)
            )
            return result is not None

    _SELECT = select(ClashSubscription)

    def _attach_link(self, row, link, *, exclude=()):
        return {
            **self._public(row, exclude=exclude),
            "token": link.token_secret,
            "last_accessed_at": link.last_accessed_at,
        }

    async def list_subscriptions(self) -> list[Json]:
        # config and nodes remain necessary for mode/target/source and node counts.
        # Source URLs and failed-source payloads are not part of the listing contract.
        async with self.database.session() as session:
            rows = list(
                await session.scalars(
                    self._SELECT.options(
                        defer(ClashSubscription.urls), defer(ClashSubscription.failure_source_state)
                    ).order_by(ClashSubscription.updated_at.desc(), ClashSubscription.id)
                )
            )
            if not rows:
                return []
            links = {
                row.target_id: row
                for row in await session.scalars(
                    select(SubscriptionLink).where(
                        SubscriptionLink.kind == "clash", SubscriptionLink.target_id.in_([row.id for row in rows])
                    )
                )
            }
        missing = [row.id for row in rows if row.id not in links]
        if missing:
            async with self.database.session(write=True, lock_key="clash") as session:
                for sub_id in missing:
                    links[sub_id] = await short_links.issue(session, "clash", sub_id)
        return [self._attach_link(row, links[row.id], exclude=("urls", "failure_source_state")) for row in rows]

    async def get_subscription(self, subscription_id: str) -> Json | None:
        subscription_id = storage_id(subscription_id)
        async with self.database.session() as session:
            row = await session.get(ClashSubscription, subscription_id)
            if row is None:
                return None
            link = await short_links.get(session, "clash", row.id)
        if link is None:
            async with self.database.session(write=True, lock_key="clash") as session:
                link = await short_links.issue(session, "clash", row.id)
        return self._attach_link(row, link)

    async def auto_update_ids(self) -> list[str]:
        async with self.database.session() as session:
            return list(
                await session.scalars(
                    select(ClashSubscription.id)
                    .where(
                        ClashSubscription.auto_update_interval.is_not(None),
                    )
                    .order_by(ClashSubscription.last_attempted_at.asc().nulls_first(), ClashSubscription.id)
                )
            )

    async def insert_subscription(self, fields: Json) -> str:
        async with self.database.session(write=True, lock_key="clash") as session:
            await require_unique_name(session, ClashSubscription, fields["name"])
            row = ClashSubscription(
                name=fields["name"],
                urls=fields["urls"],
                nodes=fields["nodes"],
                config=fields["config"],
                subscription_info=fields["subscriptionInfo"],
                auto_update_interval=fields["autoUpdateInterval"],
                last_updated_at=fields.get("lastUpdatedAt"),
                cache_expires_at=fields.get("cacheExpiresAt"),
            )
            session.add(row)
            await session.flush()
            await short_links.issue(session, "clash", row.id)
            return row.id

    async def update_subscription(
        self, subscription_id: str, fields: Json, expected_version: int | None = None, state: Json | None = None
    ) -> bool:
        subscription_id = storage_id(subscription_id)
        mapping = {
            "name": "name",
            "urls": "urls",
            "nodes": "nodes",
            "config": "config",
            "subscriptionInfo": "subscription_info",
            "autoUpdateInterval": "auto_update_interval",
            "lastUpdatedAt": "last_updated_at",
            "cacheExpiresAt": "cache_expires_at",
        }
        columns = {mapping[key]: value for key, value in fields.items() if key in mapping}
        if state is not None:
            columns.update({column: state.get(key) for key, column in _STATE_FIELDS.items()})
        if isinstance(columns.get("failure_source_state"), str):
            columns["failure_source_state"] = json.loads(columns["failure_source_state"])
        statement = update(ClashSubscription).where(ClashSubscription.id == subscription_id)
        if expected_version is not None:
            statement = statement.where(ClashSubscription.version == expected_version)
        async with self.database.session(write=True, lock_key="clash") as session:
            if "name" in columns:
                await require_unique_name(session, ClashSubscription, columns["name"], subscription_id)
            result = await session.scalar(
                statement.values(**columns, version=ClashSubscription.version + 1, updated_at=utc_now()).returning(
                    ClashSubscription.id
                )
            )
            return result is not None

    async def touch_accessed(self, subscription_id: str, token: str) -> bool:
        async with self.database.session(write=True, lock_key="clash") as session:
            link = await short_links.resolve(session, token)
            if link is None or link["kind"] != "clash" or link["target_id"] != subscription_id:
                return False
            return await short_links.touch(session, token)

    async def reset_token(self, subscription_id: str, expected_token: str) -> str | None:
        subscription_id = storage_id(subscription_id)
        async with self.database.session(write=True, lock_key="clash") as session:
            link = await short_links.get(session, "clash", subscription_id)
            if link is None or link.token_digest != short_links.digest(expected_token):
                return None
            return short_links.rotate(link).token_secret

    async def delete_subscription(self, subscription_id: str) -> bool:
        subscription_id = storage_id(subscription_id)
        async with self.database.session(write=True, lock_key="clash") as session:
            await short_links.revoke_by_target(session, "clash", subscription_id)
            result = await session.scalar(
                delete(ClashSubscription).where(ClashSubscription.id == subscription_id).returning(ClashSubscription.id)
            )
            return result is not None


def _state_from_row(row: Json) -> Json:
    state = empty_auto_update_state()
    keys = row.keys()
    for key, column in _STATE_FIELDS.items():
        if column in keys and row[column] is not None:
            state[key] = row[column]
    return state


def decode_subscription_secrets(row: Json) -> Json:
    config = row["config"]
    if isinstance(config.get("sources"), list):
        sources = [
            {**source, "subscriptionUserInfo": normalize_user_info(source["subscriptionUserInfo"])}
            if isinstance(source, dict) and "subscriptionUserInfo" in source
            else source
            for source in config["sources"]
        ]
        config = {**config, "sources": sources}
    return {
        "urls": row.get("urls", []),
        "nodes": row["nodes"],
        "config": config,
        "subscriptionInfo": normalize_response_info(row["subscription_info"]) or {},
    }


def subscription_cache_fields(cached_at: datetime | None = None) -> Json:
    now = cached_at if cached_at is not None else datetime.now(UTC)
    return {
        "lastUpdatedAt": utc_timestamp(now),
        "cacheExpiresAt": utc_timestamp(now + timedelta(seconds=CACHE_TTL_SECONDS)),
    }
