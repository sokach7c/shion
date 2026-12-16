"""Controlled metric definitions, catalog names, and three-network probe targets."""

import json
from dataclasses import asdict, dataclass
from pathlib import Path
from types import MappingProxyType
from typing import Literal

from app.schemas.ids import canonical_id

MetricGroup = Literal["system", "network", "probe", "xray", "user_inbound"]


@dataclass(frozen=True)
class MetricDefinition:
    name: str
    group: MetricGroup
    unit: str
    kind: Literal["gauge", "counter"] = "gauge"
    tags: tuple[str, ...] = ()
    retention_days: int = 7
    delta_name: str | None = None
    sample_clock: Literal["speed", "system", "probe"] = "speed"
    minimum_interval_seconds: int = 0


def _definitions():
    yield MetricDefinition("cpu.usage", "system", "%", sample_clock="system")
    for group in ("memory", "swap", "disk"):
        for field in ("used", "total", "usage"):
            yield MetricDefinition(
                f"{group}.{field}",
                "system",
                "%" if field == "usage" else "bytes",
                tags=("filesystem_id",) if group == "disk" else (),
                sample_clock="system",
                minimum_interval_seconds=60 if group == "disk" else 0,
            )
    yield MetricDefinition("system.load", "system", "", tags=("window",), sample_clock="system")
    yield MetricDefinition("system.uptime", "system", "seconds", sample_clock="system")
    yield MetricDefinition("system.processes", "system", "count", sample_clock="system")
    traffic: tuple[tuple[str, MetricGroup, tuple[str, ...]], ...] = (
        ("network", "network", ("interface_id",)),
        ("xray.inbound", "xray", ("object_id",)),
        ("xray.user_inbound", "user_inbound", ("object_id", "user_id")),
    )
    for prefix, group, tags in traffic:
        for direction in ("rx", "tx") if group == "network" else ("uplink", "downlink"):
            name = f"{prefix}.{direction}"
            yield MetricDefinition(
                f"{name}.total", group, "bytes", "counter", tags, retention_days=0, delta_name=f"{name}.delta"
            )
            yield MetricDefinition(f"{name}.rate", group, "bytes/s", tags=tags)
            yield MetricDefinition(
                f"{name}.delta", group, "bytes", tags=tags, retention_days=35 if group == "network" else 7
            )
        if group != "network":
            yield MetricDefinition(f"{prefix}.connections", group, "count", tags=tags)
    for name in ("sent", "received", "rtt"):
        yield MetricDefinition(
            f"probe.{name}",
            "probe",
            "ms" if name == "rtt" else "count",
            tags=("province", "operator", "engine", "target_revision"),
            sample_clock="probe",
        )


METRICS = MappingProxyType({item.name: item for item in _definitions()})
DERIVED_METRICS = frozenset(item.delta_name for item in METRICS.values() if item.delta_name)


def definition(name: str) -> MetricDefinition:
    try:
        return METRICS[name]
    except KeyError:
        raise ValueError("unknown_metric") from None


def catalog() -> list[dict]:
    return [asdict(item) for item in METRICS.values()]


def validate_tags(name: str, tags: dict[str, str]) -> None:
    spec = definition(name)
    if set(tags) != set(spec.tags):
        raise ValueError("invalid_metric_tags")
    if any(not value or len(value) > 192 for value in tags.values()):
        raise ValueError("invalid_metric_tag_value")
    if "window" in tags and tags["window"] not in {"1", "5", "15"}:
        raise ValueError("invalid_load_window")
    if "operator" in tags and tags["operator"] not in {"ct", "cu", "cm"}:
        raise ValueError("invalid_probe_operator")
    if "engine" in tags and tags["engine"] not in {"tcp_connect", "icmp_echo"}:
        raise ValueError("invalid_probe_engine")
    for key in ("object_id", "user_id", "target_revision"):
        if key in tags:
            if canonical_id(tags[key]) != tags[key]:
                raise ValueError("invalid_metric_identity")


# Derived only while evaluating alerts. The wire protocol and storage catalog contain the source counts.
PROBE_RATE_ENGINES = {"probe.loss_rate": "icmp_echo", "probe.failure_rate": "tcp_connect"}


def alert_definition(name: str) -> MetricDefinition:
    if name in PROBE_RATE_ENGINES:
        return MetricDefinition(name, "probe", "%", tags=METRICS["probe.sent"].tags, sample_clock="probe")
    return definition(name)


def interval_seconds(settings, name):
    spec = alert_definition(name)
    return max(
        settings["report_interval_seconds"],
        settings[spec.sample_clock + "_interval_seconds"],
        spec.minimum_interval_seconds,
    )


_PROVINCE_ENTRIES = json.loads((Path(__file__).resolve().parents[2] / "resources/network_provinces.json").read_text())[
    "provinces"
]
PROVINCES = [{"code": item["code"], "name": item["name"]} for item in _PROVINCE_ENTRIES]
PROVINCE_LOCATIONS = {
    item["code"]: {
        "province": item["code"],
        "province_name": item["name"],
        "country": "中国",
        "city": item["city"],
        "latitude": item["latitude"],
        "longitude": item["longitude"],
    }
    for item in _PROVINCE_ENTRIES
}
CATALOG = tuple(METRICS)


def targets(settings):
    province = settings["province"]
    return (
        [
            {
                "host": f"{province}-{operator}-v4.ip.zstaticcdn.com",
                "port": 80,
                "tags": {
                    "province": province,
                    "operator": operator,
                    "engine": settings["engine"],
                    "target_revision": settings["revision"],
                },
            }
            for operator in ("ct", "cu", "cm")
        ]
        if province
        else []
    )
