"""Exact numeric and coverage statistics for mergeable time buckets."""

from decimal import Decimal, localcontext
from typing import Any


def empty() -> dict[str, Any]:
    return dict(
        count=0,
        sum=Decimal(0),
        min_value=None,
        max_value=None,
        first_sample_at=None,
        last_sample_at=None,
        coverage_ms=0,
        gap_count=0,
        error_count=0,
        reset_count=0,
        estimated=False,
    )


def combine(rows):
    result = empty()
    with localcontext() as ctx:
        ctx.prec = 100
        for row in rows:
            for key in ("count", "sum", "coverage_ms", "gap_count", "error_count", "reset_count"):
                result[key] += getattr(row, key)
            result["estimated"] |= row.estimated
            if row.count:
                for key, operation in (("min_value", min), ("max_value", max)):
                    result[key] = (
                        operation(result[key], getattr(row, key)) if result[key] is not None else getattr(row, key)
                    )
                if result["first_sample_at"] is None or row.first_sample_at < result["first_sample_at"]:
                    result["first_sample_at"] = row.first_sample_at
                if result["last_sample_at"] is None or row.last_sample_at > result["last_sample_at"]:
                    result["last_sample_at"] = row.last_sample_at
    return result


def value(stats, operation):
    if not stats["count"]:
        return None
    with localcontext() as ctx:
        ctx.prec = 100
        if operation == "avg":
            return stats["sum"] / stats["count"]
        return stats[{"min": "min_value", "max": "max_value"}.get(operation, operation)]
