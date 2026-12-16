from decimal import Decimal, InvalidOperation
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.models.enums import AlertOperator
from app.schemas.ids import ID
from app.services.observability.alert_templates import validate_templates
from app.services.observability.registry import alert_definition


class AlertTemplates(BaseModel):
    model_config = ConfigDict(extra="forbid")
    trigger_title: str = Field(default="", max_length=500)
    trigger_body: str = Field(default="", max_length=8000)
    recovery_title: str = Field(default="", max_length=500)
    recovery_body: str = Field(default="", max_length=8000)

    @model_validator(mode="after")
    def valid(self):
        for field in type(self).model_fields:
            setattr(self, field, getattr(self, field).strip())
        validate_templates(self.model_dump())
        return self


class TemplatePreview(BaseModel):
    model_config = ConfigDict(extra="forbid")
    templates: AlertTemplates = Field(default_factory=AlertTemplates)
    phase: Literal["trigger", "recovery"] = "trigger"


METRICS = {
    "offline": "客户端离线",
    "cpu.usage": "CPU 使用率",
    "memory.usage": "内存使用率",
    "swap.usage": "交换空间使用率",
    "disk.usage": "磁盘使用率",
    "system.load": "1 分钟负载",
    "network.rx.rate": "网卡下载（B/s）",
    "network.tx.rate": "网卡上传（B/s）",
    "probe.rtt": "三网 RTT（ms）",
    "probe.loss_rate": "三网 ICMP 丢包率（%）",
    "probe.failure_rate": "三网 TCP 连接失败率（%）",
    "xray.inbound.uplink.rate": "Xray 入站上传（B/s）",
    "xray.inbound.downlink.rate": "Xray 入站下载（B/s）",
}


class RuleInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=100)
    revision: ID | None = None
    enabled: bool = False
    metric: str
    client_ids: list[ID] = Field(default_factory=list, max_length=100)
    operator: AlertOperator = AlertOperator.GT
    threshold: str = Field(default="0", max_length=50)
    duration: Literal[0, 60, 180, 300, 600] = 180
    recovery: Literal[0, 60, 180, 300, 600] = 60
    notification_templates: AlertTemplates | None = None

    @model_validator(mode="after")
    def valid(self):
        if self.metric not in METRICS:
            raise ValueError("不支持的告警指标")
        try:
            value = Decimal(self.threshold)
        except InvalidOperation:
            raise ValueError("阈值必须为数字") from None
        if not value.is_finite() or not 0 <= value <= Decimal("1e24"):
            raise ValueError("阈值无效")
        if self.metric != "offline" and alert_definition(self.metric).unit == "%" and value > 100:
            raise ValueError("百分比阈值范围为 0–100")
        rounded = value.quantize(Decimal("0.01"))
        if rounded != value:
            raise ValueError("阈值最多两位小数")
        self.threshold = format(rounded, "f")
        self.client_ids = list(dict.fromkeys(self.client_ids))
        return self


class RuleRecord(RuleInput):
    id: ID
    created_at: str
    updated_at: str
    active_count: int = 0
    evaluation_status: str = "pending"


class AlertDelivery(BaseModel):
    status: Literal["pending", "sent", "failed", "suppressed", "unknown", "not_applicable"]
    reason: str | None
    sent_at: str | None


class EventRecord(BaseModel):
    id: ID
    created_at: str
    updated_at: str
    rule_id: ID
    client_id: ID
    rule_name: str
    client_name: str
    metric: str
    dimension: str
    value: str
    recovery_value: str | None
    condition: str
    status: Literal["firing", "closed", "recovered"]
    close_reason: str | None = None
    closed_at: str | None
    evaluation_status: str | None
    trigger_delivery: AlertDelivery
    recovery_delivery: AlertDelivery


class Page[T](BaseModel):
    items: list[T]
    total: int


class TemplateMetadata(BaseModel):
    defaults: AlertTemplates
    variables: dict[str, str]


class TemplateResult(BaseModel):
    title: str
    body: str
