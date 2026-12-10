"""Shared external & short link DTO contracts."""

from typing import Literal

from pydantic import BaseModel

ExternalLinkKind = Literal["personal", "clash", "portal"]
ShortLinkKind = Literal["personal", "clash"]
SubscriptionTarget = Literal["auto", "clash", "singbox", "base64"]
PublicTargetParam = SubscriptionTarget


class SubscriptionFormat(BaseModel):
    target: SubscriptionTarget
    name: str
    description: str
    url: str
