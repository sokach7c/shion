from enum import StrEnum


def check_in(column: str, values: type[StrEnum], *, nullable: bool = False) -> str:
    listed = ",".join(f"'{item.value}'" for item in values)
    expression = f"{column} IN ({listed})"
    return f"{column} IS NULL OR {expression}" if nullable else expression


class UserRole(StrEnum):
    ADMIN = "admin"
    USER = "user"


class LogStatus(StrEnum):
    PENDING = "pending"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    UNKNOWN = "unknown"
    INTERRUPTED = "interrupted"


class TaskStatus(StrEnum):
    PENDING = "pending"
    RUNNING = "running"
    SUCCEEDED = "succeeded"
    FAILED = "failed"
    INTERRUPTED = "interrupted"


class TaskSource(StrEnum):
    REQUEST = "request"
    SCHEDULE = "schedule"
    SYSTEM = "system"
    RETRY = "retry"


class ClientColor(StrEnum):
    TEAL = "teal"
    AMBER = "amber"
    VIOLET = "violet"
    LIME = "lime"
    ROSE = "rose"
    SKY = "sky"


class Currency(StrEnum):
    USD = "USD"
    CNY = "CNY"
    EUR = "EUR"


class BillingCycle(StrEnum):
    MONTH = "month"
    QUARTER = "quarter"
    YEAR = "year"


class NotificationChannel(StrEnum):
    BARK = "bark"


class DeliveryStatus(StrEnum):
    PENDING = "pending"
    SENT = "sent"
    FAILED = "failed"
    SUPPRESSED = "suppressed"


class NotificationLevel(StrEnum):
    INFO = "info"
    SUCCESS = "success"
    WARNING = "warning"
    ERROR = "error"


class PublicationStatus(StrEnum):
    PENDING = "pending"
    APPLYING = "applying"
    UNKNOWN = "unknown"
    SUPERSEDED = "superseded"
    UNCONFIGURED = "unconfigured"
    CACHED = "cached"
    APPLIED = "applied"
    FAILED = "failed"
    RECOVERY_FAILED = "recovery_failed"


class AlertOperator(StrEnum):
    GT = "gt"
    GTE = "gte"
    LT = "lt"
    LTE = "lte"


class AlertStateStatus(StrEnum):
    PENDING = "pending"
    PAUSED = "paused"
    UNKNOWN = "unknown"
    FIRING = "firing"
    RECOVERING = "recovering"
    OK = "ok"


class AlertEventStatus(StrEnum):
    FIRING = "firing"
    CLOSED = "closed"
    RECOVERED = "recovered"


class DnsProvider(StrEnum):
    CLOUDFLARE = "cloudflare"
    ALIDNS = "alidns"
    TENCENTCLOUD = "tencentcloud"
    DNSPOD = "dnspod"


class CertificateSource(StrEnum):
    ACME = "acme"
    MANUAL = "manual"
    SELF_SIGNED = "self_signed"


class ReloadMode(StrEnum):
    NONE = "none"
    XRAY = "xray"


class ExecutionStatus(StrEnum):
    PENDING = "pending"
    RUNNING = "running"
    SUCCESS = "success"
    FAILED = "failed"
    PARTIAL = "partial"
    UNKNOWN = "unknown"
    SKIPPED = "skipped"
    ROLLED_BACK = "rolled_back"
    TIMEOUT = "timeout"


class WarpStatus(StrEnum):
    REGISTERED = "registered"
    UNREGISTERED = "unregistered"


class WarpOperationStatus(StrEnum):
    PENDING = "pending"
    RUNNING = "running"
    UNKNOWN = "unknown"
    SUCCESS = "success"
    FAILED = "failed"


class WarpAction(StrEnum):
    REGISTER = "register"
    REFRESH = "refresh"
    UNREGISTER = "unregister"
    LICENSE = "license"
