"""Independent per-metric measurement validation for personal time series."""
from __future__ import annotations

import math
from datetime import datetime, timezone
from collections.abc import Mapping

METRICS = ("heart_rate", "spo2", "temperature")
SOURCES = {"heart_rate": ("heart_rate",), "spo2": ("spo2",),
           "temperature": ("sensor_temperature", "wrist_temperature")}
DEFAULT_RANGES = {"heart_rate": (25, 240), "spo2": (50, 100), "temperature": (15, 45)}
GOOD = {"good", "stable", "valid", "ok", "1", "true"}
BAD = {"bad", "unstable", "invalid", "poor", "0", "false", "error"}


def parse_timestamp(value):
    """Parse an aware datetime/ISO timestamp safely; naive and malformed values fail closed."""
    try:
        if isinstance(value, datetime):
            dt = value
        elif isinstance(value, str):
            dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        else:
            return None
        if dt.tzinfo is None or dt.utcoffset() is None:
            return None
        return dt.astimezone(timezone.utc)
    except (ValueError, OverflowError, OSError, TypeError):
        return None


def _numeric_value(raw):
    if isinstance(raw, bool):
        return None, "boolean_measurement_value"
    if raw is None:
        return None, "missing_value"
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return None, "missing_or_non_numeric_value"
    except OverflowError:
        return None, "numeric_overflow"
    return (value, None) if math.isfinite(value) else (None, "non_finite_value")


def _read_value(record, metric):
    fields = SOURCES[metric]
    present = [(field, record.get(field)) for field in fields if field in record and record.get(field) is not None]
    if not present:
        return None, "missing_or_non_numeric_value"
    parsed = [(name, *_numeric_value(raw)) for name, raw in present]
    errors = [reason for _, value, reason in parsed if value is None]
    if errors:
        return None, errors[0]
    values = {value for _, value, _ in parsed}
    if len(values) > 1:
        return None, "conflicting_temperature_aliases"
    return parsed[0][1], None


def assess_measurement(record, metric, *, as_of=None, config=None):
    """Return a quality decision; freshness is reported separately from validity."""
    if metric not in METRICS:
        raise ValueError(f"unsupported metric: {metric}")
    if not isinstance(record, Mapping):
        record = {}
    config = config or {}
    if not isinstance(config, Mapping):
        raise ValueError("quality config must be a mapping")
    for key in ("invalid_sentinels", "plausibility_ranges", "freshness_hours"):
        if key in config and not isinstance(config[key], Mapping):
            raise ValueError(f"{key} must be a mapping")
    reasons = []
    value, value_error = _read_value(record, metric)
    if value_error:
        reasons.append(value_error)

    sentinels = config.get("invalid_sentinels", {}).get(metric, ())
    if not isinstance(sentinels, (list, tuple, set, frozenset)):
        raise ValueError(f"invalid_sentinels for {metric} must be a sequence")
    if value is not None:
        try:
            invalid_sentinel = any(not isinstance(item, bool) and value == float(item) for item in sentinels)
        except (TypeError, ValueError, OverflowError):
            invalid_sentinel = False
        if invalid_sentinel:
            value = None
            reasons.append("invalid_sentinel")

    bounds = config.get("plausibility_ranges", {}).get(metric, DEFAULT_RANGES[metric])
    try:
        if (not isinstance(bounds, (list, tuple)) or len(bounds) != 2
                or any(isinstance(bound, bool) or not math.isfinite(float(bound)) for bound in bounds)
                or float(bounds[0]) > float(bounds[1])):
            raise ValueError
        if value is not None and not float(bounds[0]) <= value <= float(bounds[1]):
            value = None
            reasons.append("outside_engineering_range")
    except (TypeError, ValueError, OverflowError):
        raise ValueError(f"invalid plausibility range for {metric}") from None

    raw_ts = record.get("measured_at", record.get("timestamp"))
    ts = parse_timestamp(raw_ts)
    if ts is None:
        reasons.append("missing_or_invalid_timestamp")

    flags = {"heart_rate": ("heart_rate_quality",), "spo2": ("spo2_quality",),
             "temperature": ("temperature_quality", "wrist_temperature_quality")}[metric]
    supplied = [(key, record[key]) for key in flags
                if key in record and record[key] is not None and str(record[key]).strip()]
    row_quality = record.get("quality")
    if supplied:
        for _, flag in supplied:
            normalized = str(flag).strip().lower()
            if normalized not in GOOD:
                reasons.append("sensor_quality_flag_bad" if normalized in BAD else "sensor_quality_flag_unknown")
    elif row_quality is None or not str(row_quality).strip():
        reasons.append("quality_metadata_missing")
    elif str(row_quality).strip().lower() not in GOOD:
        reasons.append("row_quality_not_good")

    ref = parse_timestamp(as_of) if as_of is not None else None
    if as_of is not None and ref is None:
        reasons.append("invalid_as_of_timestamp")
    if ts is not None and ref is not None and ts > ref:
        reasons.append("timestamp_after_as_of")

    freshness = None
    limit = config.get("freshness_hours", {}).get(metric)
    if limit is not None:
        try:
            limit = float(limit)
        except (TypeError, ValueError, OverflowError):
            raise ValueError(f"invalid freshness limit for {metric}") from None
        if not math.isfinite(limit) or limit < 0:
            raise ValueError(f"invalid freshness limit for {metric}")
        if ts is not None and ref is not None:
            freshness = "stale" if (ref - ts).total_seconds() > limit * 3600 else "fresh"

    invalid = value is None or ts is None or (ref is None and as_of is not None) or (ts is not None and ref is not None and ts > ref)
    quality = "missing_invalid" if invalid else "good" if not reasons else "unstable"
    return {"metric": metric, "quality": quality, "reasons": reasons, "value": value,
            "timestamp": ts, "freshness": freshness}


def screen_records(records, *, as_of=None, config=None):
    """Screen each metric and mark every repeated timestamp in linear time."""
    output = []
    groups = {metric: {} for metric in METRICS}
    for record in records:
        row = {"timestamp": parse_timestamp(record.get("measured_at", record.get("timestamp")))
               if isinstance(record, Mapping) else None, "quality": {}}
        for metric in METRICS:
            item = assess_measurement(record, metric, as_of=as_of, config=config)
            row["quality"][metric] = item
            if item["timestamp"] is not None:
                groups[metric].setdefault(item["timestamp"], []).append(item)
        output.append(row)

    for metric_groups in groups.values():
        for items in metric_groups.values():
            if len(items) < 2:
                continue
            unique_values = {item["value"] for item in items}
            reason = "conflicting_duplicate_timestamp" if len(unique_values) > 1 else "repeated_timestamp"
            for item in items:
                if reason not in item["reasons"]:
                    item["reasons"].append(reason)
                # An invalid/missing reading remains invalid even when duplicated.
                if item["quality"] != "missing_invalid":
                    item["quality"] = "unstable"
    return output
