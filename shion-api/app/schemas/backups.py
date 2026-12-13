from pydantic import BaseModel, ConfigDict, Field, field_validator


def validate_passphrase(value: str) -> str:
    if not 12 <= len(value) <= 256 or len(set(value.strip())) < 6:
        raise ValueError("备份口令须为 12–256 个字符，至少含 6 种不同字符")
    return value


class BackupPassword(BaseModel):
    model_config = ConfigDict(extra="forbid")
    passphrase: str = Field(min_length=12, max_length=256, repr=False)
    _validate = field_validator("passphrase")(validate_passphrase)


class BackupView(BaseModel):
    id: str
    size: int
    created_at: str
