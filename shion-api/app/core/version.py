"""Controller build metadata supplied by the runtime image."""

import os
import re


def controller_version() -> str:
    value = os.getenv("SHION_VERSION", "").strip()
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._+-]{0,63}", value):
        return "dev"
    return re.sub(r"^v(?=[0-9])", "", value)


def controller_revision() -> str | None:
    value = os.getenv("SHION_REVISION", "").strip().lower()
    return value if re.fullmatch(r"[0-9a-f]{7,64}", value) else None
