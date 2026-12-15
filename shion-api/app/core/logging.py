"""统一运行日志；首次创建的管理员凭据同时输出至控制台，重置凭据仅写入受限文件。"""

import logging
import os
import re
import sys
import traceback
from pathlib import Path

from loguru import logger

from app.core.config import API_ROOT, ConfigError
from app.core.timezone import configure_timezone
from app.schemas.config import LoggingConfig

_FORMAT = (
    "<green>{time:YYYY-MM-DD HH:mm:ss.SSS}</green> | <level>{level: <8}</level> | "
    "<cyan>{name}</cyan>:<cyan>{function}</cyan>:<cyan>{line}</cyan> - <level>{message}</level>"
)
_TOKEN_PATH = re.compile(r"/(clash|s|r|sub|sub-source|fake-site-download)/[^/?\s\"]+")
_ENCODED_PATH = re.compile(r"(%2[fF](?:clash|s|r|sub|sub-source|fake-site-download)%2[fF])[^%&\s\"]+")
_BEARER = re.compile(r"(?i)\bBearer\s+[^\s,;\"']+")
_SECRET = re.compile(
    r"(?i)\b(password|passphrase|setup_token|x-shion-setup-token|x-shion-backup-passphrase|private[_-]?key|secret_key|device_key|bark_key|access_token|turnstile_token|token|shion_session|shion_portal_session|shion_portal_http_session|csrf_token|x-csrf-token)\b"
    r"([\"']?\s*[:=]\s*)(?:\"[^\"]*\"|'[^']*'|[^\s,;}]+)"
)
_QUERY = re.compile(r"((?:https?://|/)[^\s?\"']*)\?[^\s\"']+")
_URL_PASSWORD = re.compile(r"(\w+://)[^\s/@]+:[^\s/@]+@")
_CAUSE_DEPTH = 4


def redact(message: str) -> str:
    message = re.sub(
        r"-----BEGIN [^-]*PRIVATE KEY-----.*?(?:-----END [^-]*PRIVATE KEY-----|$)", "***", message, flags=re.S
    )
    message = re.sub(r"(?i)\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b", "***", message)
    message = re.sub(r"(?:ss1|pt1)_[A-Za-z0-9_-]{20,}", "***", message)
    message = _TOKEN_PATH.sub(r"/\1/***", message)
    message = _ENCODED_PATH.sub(r"\1***", message)
    message = _BEARER.sub(lambda m: m.group(0).split()[0] + " ***", message)
    message = _SECRET.sub(r"\1\2***", message)
    message = _QUERY.sub(r"\1?***", message)
    return _URL_PASSWORD.sub(r"\1***@", message)


def _exception_message(value: BaseException | None) -> str:
    if value is None:
        return ""
    try:
        text = str(value).strip()
    except Exception:
        text = ""
    return redact(text) if text else ""


def _format_exception_chain(exception) -> str:
    """类型 + redact(message) + 栈位置；沿 cause/context 有限展开，不含 locals。"""
    blocks: list[str] = []
    current = exception.value if exception else None
    traceback_obj = exception.traceback if exception else None
    seen: set[int] = set()
    for _ in range(_CAUSE_DEPTH):
        if current is None or id(current) in seen:
            break
        seen.add(id(current))
        name = type(current).__name__
        message = _exception_message(current)
        frames = traceback.extract_tb(traceback_obj) if traceback_obj else []
        location = "\n".join(f"  {frame.filename}:{frame.lineno} in {frame.name}" for frame in frames)
        header = f"{name}: {message}" if message else name
        blocks.append(header + (f"\n{location}" if location else ""))
        cause = current.__cause__
        context = None if current.__suppress_context__ else current.__context__
        nxt = cause if cause is not None else context
        if nxt is None:
            break
        traceback_obj = nxt.__traceback__
        current = nxt
        label = "cause" if cause is not None else "context"
        blocks.append(f"--- {label} ---")
    return "\n".join(blocks)


def sanitize(record):
    if record["extra"].get("credential") not in ("initial_admin", "reset_admin"):
        record["message"] = redact(record["message"])
    exception = record["exception"]
    if exception:
        # 运行日志保留类型、redact 后的 message 与栈位置；不输出 locals / 源码行。
        formatted = _format_exception_chain(exception)
        if formatted:
            record["message"] += f"\n{formatted}"
        record["exception"] = None


class InterceptHandler(logging.Handler):
    def emit(self, record: logging.LogRecord) -> None:
        try:
            level: str | int = logger.level(record.levelname).name
        except ValueError:
            level = record.levelno
        frame = logging.currentframe()
        depth = 0
        while frame and (depth == 0 or frame.f_code.co_filename == logging.__file__):
            frame = frame.f_back
            depth += 1
        logger.opt(depth=depth, exception=record.exc_info).log(level, redact(record.getMessage()))


def setup_logger(config: LoggingConfig) -> Path:
    configure_timezone()
    location = Path(config.file or "logs/shion.log").expanduser()
    path = (location if location.is_absolute() else API_ROOT / location).resolve()
    logger.remove()
    logger.configure(patcher=sanitize)
    threshold = logger.level(config.level).no

    def console_filter(record):
        credential = record["extra"].get("credential")
        if credential:
            return config.console and credential == "initial_admin"
        return config.console and record["level"].no >= threshold

    logger.add(sys.stderr, level=0, format=_FORMAT, diagnose=False, backtrace=False, filter=console_filter)
    try:
        # 不改变自定义日志路径已有父目录的权限。
        path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)

        def opener(name, flags):
            descriptor = os.open(name, flags, 0o600)
            os.fchmod(descriptor, 0o600)
            return descriptor

        logger.add(
            str(path),
            level=0,
            format=_FORMAT,
            colorize=False,
            diagnose=False,
            backtrace=False,
            rotation=config.rotation,
            retention=config.retention,
            opener=opener,
            catch=False,
            filter=lambda record: record["extra"].get("credential") or record["level"].no >= threshold,
        )
    except (OSError, ValueError, TypeError):
        raise ConfigError("无法配置日志文件，请检查路径、权限和轮转策略") from None
    logging.basicConfig(handlers=[InterceptHandler()], level=0, force=True)
    for name in ("uvicorn", "uvicorn.error", "uvicorn.access"):
        standard = logging.getLogger(name)
        standard.handlers = [InterceptHandler()]
        standard.propagate = False
        standard.setLevel(config.level)
        if name == "uvicorn.access":
            standard.disabled = not config.access_log
    for name in ("httpx", "httpcore", "sqlalchemy.engine"):
        logging.getLogger(name).setLevel(logging.WARNING)
    return path
