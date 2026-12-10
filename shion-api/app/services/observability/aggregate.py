"""Mergeable exact moments and bounded t-digest quantiles."""

import json
import math
from decimal import Decimal, localcontext
from typing import Any


def digest_merge(blobs, values=()):
    points = []
    for blob in blobs:
        if blob:
            points.extend(json.loads(blob))
    points.extend((float(value), 1.0) for value in values)
    if not points:
        return None
    points.sort(key=lambda point: point[0])
    total = sum(weight for _, weight in points)
    merged = []
    before = 0.0
    for mean, weight in points:
        if merged:
            old, mass = merged[-1]
            quantile = (before + (mass + weight) / 2) / total
            limit = max(1.0, 4 * total * quantile * (1 - quantile) / 30)
            if mass + weight <= limit:
                merged[-1] = ((old * mass + mean * weight) / (mass + weight), mass + weight)
                continue
            before += mass
        merged.append((mean, weight))
    return json.dumps(merged, separators=(",", ":"), allow_nan=False).encode()


def percentile(blob, quantile, low, high):
    if not blob:
        return None
    points = json.loads(blob)
    if quantile <= 0:
        return low
    if quantile >= 1:
        return high
    count = sum(weight for _, weight in points)
    rank, previous_rank, previous_value = quantile * count, 0.0, float(low)
    consumed = 0.0
    for mean, weight in points:
        center = consumed + weight / 2
        if rank <= center:
            fraction = (rank - previous_rank) / (center - previous_rank) if center > previous_rank else 0
            return Decimal(str(previous_value + fraction * (mean - previous_value)))
        previous_rank, previous_value = center, mean
        consumed += weight
    fraction = (rank - previous_rank) / (count - previous_rank) if count > previous_rank else 0
    return Decimal(str(previous_value + fraction * (float(high) - previous_value)))


def empty() -> dict[str, Any]:
    return dict(
        count=0,
        sum=Decimal(0),
        sum_sq=Decimal(0),
        min_value=None,
        max_value=None,
        first_value=None,
        last_value=None,
        first_sample_at=None,
        last_sample_at=None,
        digest=None,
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
            for key in ("count", "sum", "sum_sq", "coverage_ms", "gap_count", "error_count", "reset_count"):
                result[key] += getattr(row, key)
            result["estimated"] |= row.estimated
            if row.count:
                for key, operation in (("min_value", min), ("max_value", max)):
                    result[key] = (
                        operation(result[key], getattr(row, key)) if result[key] is not None else getattr(row, key)
                    )
                if result["first_sample_at"] is None or row.first_sample_at < result["first_sample_at"]:
                    result["first_sample_at"], result["first_value"] = row.first_sample_at, row.first_value
                if result["last_sample_at"] is None or row.last_sample_at > result["last_sample_at"]:
                    result["last_sample_at"], result["last_value"] = row.last_sample_at, row.last_value
        result["digest"] = digest_merge([row.digest for row in rows])
    return result


def value(stats, operation):
    if not stats["count"]:
        return None
    with localcontext() as ctx:
        ctx.prec = 100
        if operation == "avg":
            return stats["sum"] / stats["count"]
        if operation == "stddev":
            return max(Decimal(0), stats["sum_sq"] / stats["count"] - (stats["sum"] / stats["count"]) ** 2).sqrt()
        if operation.startswith("p"):
            q = float(operation[1:]) / 100
            if not math.isfinite(q) or not 0 <= q <= 1:
                raise ValueError("invalid_percentile")
            return percentile(stats["digest"], q, stats["min_value"], stats["max_value"])
        return stats[
            {"min": "min_value", "max": "max_value", "first": "first_value", "last": "last_value"}.get(
                operation, operation
            )
        ]
