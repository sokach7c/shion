from pydantic import BaseModel


class BackupView(BaseModel):
    id: str
    size: int
    created_at: str
