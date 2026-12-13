"""Translate database startup failures into fixed operator hints.

Only the fixed explanations below leave this module: never SQL, connection strings or driver text.
"""

import errno
import re
import socket
import sqlite3

from alembic.script.revision import MultipleHeads, ResolutionError
from psycopg import Error as PsycopgError
from sqlalchemy.exc import DBAPIError


class SchemaMismatchError(RuntimeError):
    """Database schema is missing tables, columns or unique indexes declared by application ORM models."""

    def __init__(
        self, missing_tables: list[str], missing_columns: list[str], missing_indexes: tuple[str, ...] = ()
    ) -> None:
        self.missing_tables = tuple(missing_tables)
        self.missing_columns = tuple(missing_columns)
        self.missing_indexes = missing_indexes
        super().__init__(self.summary())

    def summary(self) -> str:
        def format_items(items: tuple[str, ...]) -> str:
            preview = "、".join(items[:5])
            return f"{preview} 等 {len(items)} 项" if len(items) > 5 else preview

        parts: list[str] = []
        if self.missing_tables:
            parts.append(f"缺少表：{format_items(self.missing_tables)}")
        if self.missing_columns:
            parts.append(f"缺少字段：{format_items(self.missing_columns)}")
        if self.missing_indexes:
            parts.append(f"缺少唯一索引：{format_items(self.missing_indexes)}")
        return "；".join(parts)


_LOCK_TIMEOUT = "SQLite 写锁等待超时，请检查其他写事务或占用数据库的进程"
_READONLY = "SQLite 数据库只读，请检查数据库文件及父目录的写入权限"
_MISSING_COLUMN = "SQLite 缺少所需的字段，请核对数据库结构与迁移版本"
_REFUSED = "数据库连接被拒绝，请检查 PostgreSQL 是否已启动、监听地址及端口是否正确"
_DNS = "数据库主机名解析失败，请检查 database.host 和 DNS"
_DB_MISSING = "目标数据库不存在，请核对 database.database"

# Extended SQLite result codes share their primary code in the low byte.
SQLITE_CODES = {
    sqlite3.SQLITE_BUSY: _LOCK_TIMEOUT,
    sqlite3.SQLITE_LOCKED: "SQLite 数据库被锁定，请检查未结束的事务或连接",
    sqlite3.SQLITE_READONLY: _READONLY,
    sqlite3.SQLITE_PERM: "SQLite 权限不足，请检查数据库文件及父目录权限",
    sqlite3.SQLITE_AUTH: "SQLite 拒绝当前操作，请检查访问权限",
    sqlite3.SQLITE_CANTOPEN: "SQLite 数据库无法打开，请检查文件父目录是否存在及其权限",
    sqlite3.SQLITE_FULL: "SQLite 所在磁盘空间不足，请释放空间后重试",
    sqlite3.SQLITE_CORRUPT: "SQLite 数据库已损坏，请停止写入并使用有效备份恢复",
    sqlite3.SQLITE_NOTADB: "文件不是有效的 SQLite 数据库，请核对数据库配置及备份",
    sqlite3.SQLITE_IOERR: "SQLite 磁盘读写失败，请检查存储设备和文件权限",
    sqlite3.SQLITE_CONSTRAINT: "SQLite 数据违反数据库约束，请核对已有数据与迁移结构",
}
SQLITE_MESSAGES = (
    ("no such table", "SQLite 缺少所需的数据表，请核对数据库结构与迁移版本"),
    ("no such column", _MISSING_COLUMN),
    ("has no column named", _MISSING_COLUMN),
    ("database is locked", _LOCK_TIMEOUT),
    ("readonly", _READONLY),
)
OS_ERRORS = {
    errno.ECONNREFUSED: _REFUSED,
    errno.ENETUNREACH: "数据库所在网络不可达，请检查网络连接与路由",
    errno.EHOSTUNREACH: "数据库主机不可达，请检查地址、路由和防火墙",
    errno.EACCES: "访问数据库或证书文件时权限不足，请检查运行用户权限",
    errno.ENOENT: "数据库 Unix socket 或证书文件不存在，请核对连接与 TLS 路径配置",
}
SQLSTATES = {
    "28P01": "数据库密码认证失败，请核对用户名、密码及 Compose 的环境变量覆盖",
    "28000": "数据库拒绝当前身份，请检查用户和 pg_hba.conf 的连接授权",
    "3D000": _DB_MISSING,
    "42501": "数据库用户权限不足，请检查目标数据库和 schema 的迁移权限",
    "42P07": "迁移要创建的表已存在，请核对 Alembic 版本记录与实际表结构",
    "42701": "迁移要创建的字段已存在，请核对 Alembic 版本记录与实际表结构",
    "42P01": "迁移需要的表不存在，请核对数据库结构与迁移版本",
    "42703": "迁移需要的字段不存在，请核对数据库结构与迁移版本",
    "23505": "数据库存在违反唯一约束的数据，迁移无法继续",
    "53300": "PostgreSQL 连接数已达到上限，请检查连接占用",
    "57P03": "PostgreSQL 暂时无法接受连接，可能正在启动或恢复",
    "55P03": "无法取得数据库锁，请检查其他连接是否阻塞迁移",
    "57014": "数据库操作被取消或达到执行超时",
}
# libpq connection failures often carry no SQLSTATE; match the driver text locally.
LIBPQ_MESSAGES = tuple(
    (re.compile(pattern), reason)
    for pattern, reason in (
        (r"connection refused", _REFUSED),
        (r"could not translate host name|name or service not known|nodename nor servname", _DNS),
        (r"timeout expired|connection (?:timed out|timeout)", "数据库连接超时，请检查地址、网络和防火墙"),
        (
            r"password authentication failed|no password supplied",
            "数据库密码认证失败或未提供密码，请核对配置及 Compose 环境变量",
        ),
        (r'\bdatabase "[^"\n]+" does not exist', _DB_MISSING),
        (r'\brole "[^"\n]+" does not exist', "数据库用户不存在，请核对 database.user"),
        (r"no pg_hba.conf entry", "数据库未授权当前连接，请检查 pg_hba.conf 和 TLS 要求"),
        (r"certificate verify failed", "数据库 TLS 证书校验失败，请检查 CA 文件、主机名和 sslmode"),
        (r"server does not support ssl", "数据库服务不支持当前要求的 TLS 连接，请检查 sslmode"),
    )
)
UNKNOWN = "未匹配到已知原因，请根据日志中的异常类型和调用位置排查；服务未继续启动"


def sqlite_error_reason(error: sqlite3.Error) -> str:
    if reason := SQLITE_CODES.get(getattr(error, "sqlite_errorcode", 0) & 0xFF):
        return reason
    message = str(error).lower()
    return next((detail for pattern, detail in SQLITE_MESSAGES if pattern in message), None) or (
        "SQLite 操作失败，请核对数据库结构、文件权限和存储状态"
    )


def _reason(error: BaseException) -> str | None:
    match error:
        case SchemaMismatchError():
            detail = f"（{error.summary()}）" if error.summary() else ""
            return f"数据库结构与当前迁移基线不一致{detail}，请核对数据库结构与迁移版本"
        case ResolutionError():
            return "数据库记录的 Alembic 版本在当前迁移脚本中不存在，请核对数据库与程序版本，不要直接修改版本记录"
        case MultipleHeads():
            return "Alembic 存在多个迁移终点，请检查迁移脚本是否完整且属于同一版本"
        case sqlite3.Error():
            return sqlite_error_reason(error)
        case socket.gaierror():
            return _DNS
        case TimeoutError():
            return "连接或数据库操作超时，请检查数据库服务、网络和锁等待"
        case OSError() if error.errno in OS_ERRORS:
            return OS_ERRORS[error.errno]
        case PsycopgError() if error.sqlstate and re.fullmatch(r"[0-9A-Z]{5}", error.sqlstate):
            reason = SQLSTATES.get(error.sqlstate, "PostgreSQL 拒绝了当前操作，请根据 SQLSTATE 和日志中的调用位置排查")
            return f"{reason}（SQLSTATE={error.sqlstate}）"
        case PsycopgError():
            message = str(error).lower()
            return next((reason for pattern, reason in LIBPQ_MESSAGES if pattern.search(message)), None)
    return None


def startup_error_reason(error: BaseException) -> str:
    current: BaseException | None = error
    visited: set[int] = set()
    while current is not None and id(current) not in visited:
        visited.add(id(current))
        if reason := _reason(current):
            return reason
        current = current.orig if isinstance(current, DBAPIError) else current.__cause__ or current.__context__
    return UNKNOWN
