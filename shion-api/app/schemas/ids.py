"""接口 ID 使用规范十进制字符串，不经过浮点转换。"""

from typing import Annotated

from pydantic import AfterValidator, StringConstraints

from app.core.ids import MAX_ID


def canonical_id(value: str) -> str:
    if not value.isascii() or not value.isdecimal() or len(value) > 19:
        raise ValueError("ID 必须为正整数雪花 ID")
    number = int(value)
    if not 0 < number <= MAX_ID:
        raise ValueError("ID 超出范围")
    return str(number)


ID = Annotated[str, StringConstraints(min_length=1, max_length=19, pattern=r"^[0-9]+$"), AfterValidator(canonical_id)]
