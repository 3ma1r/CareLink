"""Theil-Sen direction estimates over validated, quality-screened time bins."""
from __future__ import annotations

import math
import statistics
from datetime import datetime, timezone
from collections.abc import Mapping

from personal_quality import METRICS, parse_timestamp

DEFAULTS = {"window_hours": 6, "min_bins": 12, "min_coverage_hours": 2,
            "flat_thresholds": {"heart_rate": 0.1, "spo2": 0.05, "temperature": 0.01}}


def _finite(config, key, *, positive=False):
    value = config[key]
    if isinstance(value, bool):
        raise ValueError(f"{key} must be finite and {'positive' if positive else 'nonnegative'}")
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        raise ValueError(f"{key} must be finite and {'positive' if positive else 'nonnegative'}") from None
    if not math.isfinite(number) or number < 0 or (positive and number == 0):
        raise ValueError(f"{key} must be finite and {'positive' if positive else 'nonnegative'}")
    return number


def analyze_trends(bins, *, as_of=None, config=None):
    supplied = config or {}
    if not isinstance(supplied, Mapping):
        raise ValueError("trend config must be a mapping")
    supplied_thresholds = supplied.get("flat_thresholds", {})
    if not isinstance(supplied_thresholds, Mapping):
        raise ValueError("flat_thresholds must be a mapping")
    freshness_limits = supplied.get("freshness_hours", {})
    if not isinstance(freshness_limits, Mapping):
        raise ValueError("freshness_hours must be a mapping")
    cfg = {**DEFAULTS, **supplied,
           "flat_thresholds": {**DEFAULTS["flat_thresholds"], **supplied_thresholds}}
    window_hours = _finite(cfg, "window_hours", positive=True)
    coverage_required = _finite(cfg, "min_coverage_hours")
    if coverage_required > window_hours:
        raise ValueError("min_coverage_hours cannot exceed window_hours")
    min_bins_value = cfg.get("min_bins")
    if isinstance(min_bins_value, bool):
        raise ValueError("min_bins must be an integer of at least two")
    try:
        min_bins = int(min_bins_value)
    except (TypeError, ValueError, OverflowError):
        raise ValueError("min_bins must be an integer of at least two") from None
    if min_bins < 2 or min_bins != min_bins_value:
        raise ValueError("min_bins must be an integer of at least two")
    thresholds = {metric: _finite(cfg["flat_thresholds"], metric) for metric in METRICS}
    freshness_limits = cfg.get("freshness_hours", {})
    for metric, value in freshness_limits.items():
        _finite({metric: value}, metric)

    ref = parse_timestamp(as_of) if as_of is not None else None
    if as_of is not None and ref is None:
        raise ValueError("as_of must be a timezone-aware timestamp")
    result = {}
    for metric in METRICS:
        source = bins.get(metric, {}) if isinstance(bins, Mapping) else {}
        if not isinstance(source, Mapping):
            source = {}
        data = []
        for epoch, value in source.items():
            if isinstance(epoch, bool) or isinstance(value, bool):
                continue
            try:
                timestamp, number = int(epoch), float(value)
            except (TypeError, ValueError, OverflowError):
                continue
            if timestamp != epoch or not math.isfinite(number) or (ref is not None and timestamp > ref.timestamp()):
                continue
            data.append((timestamp, number))
        data.sort()
        latest = data[-1][0] if data else None
        freshness = freshness_limits.get(metric)
        stale = bool(freshness is not None and ref is not None and latest is not None
                     and ref.timestamp() - latest > float(freshness) * 3600)
        end = int(ref.timestamp()) if ref is not None else latest
        start = end - int(window_hours * 3600) if end is not None else None
        points = [(epoch, value) for epoch, value in data if start is not None and epoch >= start]
        coverage = (points[-1][0] - points[0][0]) / 3600 if len(points) > 1 else 0
        reasons = []
        if stale:
            result[metric] = {"direction": "unavailable", "slopePerHour": None,
                              "windowStart": _iso(start) if start is not None else None,
                              "windowEnd": _iso(end) if end is not None else None,
                              "eligibleBins": len(points), "coverage": coverage,
                              "status": "stale", "reasonCodes": ["stale_latest_observation"]}
            continue
        if len(points) < min_bins:
            reasons.append("insufficient_eligible_bins")
        if coverage < coverage_required:
            reasons.append("insufficient_timestamp_coverage")
        if reasons:
            result[metric] = {"direction": "unavailable", "slopePerHour": None,
                              "windowStart": _iso(start) if start is not None else None,
                              "windowEnd": _iso(end) if end is not None else None,
                              "eligibleBins": len(points), "coverage": coverage,
                              "status": "unavailable", "reasonCodes": reasons}
            continue
        slopes = [(v2 - v1) / ((t2 - t1) / 3600)
                  for index, (t1, v1) in enumerate(points)
                  for t2, v2 in points[index + 1:] if t2 > t1]
        slope = float(statistics.median(slopes))
        threshold = thresholds[metric]
        direction = "flat" if abs(slope) <= threshold else "rising" if slope > 0 else "falling"
        result[metric] = {"direction": direction, "slopePerHour": slope,
                          "windowStart": _iso(points[0][0]), "windowEnd": _iso(points[-1][0]),
                          "eligibleBins": len(points), "coverage": coverage,
                          "status": "available", "reasonCodes": []}
    return result


def _iso(epoch):
    try:
        return datetime.fromtimestamp(epoch, timezone.utc).isoformat().replace("+00:00", "Z")
    except (OverflowError, OSError, ValueError):
        return None
