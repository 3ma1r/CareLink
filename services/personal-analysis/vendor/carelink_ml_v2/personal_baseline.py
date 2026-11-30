"""Causal, per-metric robust baselines with scoped validation for reuse."""
from __future__ import annotations

import math
import statistics
from datetime import timedelta
from collections.abc import Mapping

from personal_quality import METRICS, parse_timestamp, screen_records

BASELINE_VERSION = "personal-baseline-v1"
DEFAULTS = {"lookback_days": 28, "holdout_hours": 24, "min_days": 7, "min_bins": 100,
            "scale_floors": {"heart_rate": 1.0, "spo2": 0.5, "temperature": 0.1}}


def _positive_number(config, name, *, allow_zero=False):
    value = config.get(name)
    if isinstance(value, bool):
        raise ValueError(f"{name} must be a finite {'nonnegative' if allow_zero else 'positive'} number")
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        raise ValueError(f"{name} must be a finite {'nonnegative' if allow_zero else 'positive'} number") from None
    if not math.isfinite(number) or number < 0 or (not allow_zero and number == 0):
        raise ValueError(f"{name} must be a finite {'nonnegative' if allow_zero else 'positive'} number")
    return number


def _count(config, name):
    value = config.get(name)
    if isinstance(value, bool):
        raise ValueError(f"{name} must be a positive integer")
    try:
        count = int(value)
    except (TypeError, ValueError, OverflowError):
        raise ValueError(f"{name} must be a positive integer") from None
    if count <= 0 or count != value:
        raise ValueError(f"{name} must be a positive integer")
    return count


def aggregate_bins(records, *, config=None, as_of=None):
    """Create five-minute UTC medians from unique, quality-good metric readings."""
    screened = screen_records(records, as_of=as_of, config=config)
    values = {metric: {} for metric in METRICS}
    for row in screened:
        for metric, item in row["quality"].items():
            if item["quality"] != "good":
                continue
            epoch = int(item["timestamp"].timestamp() // 300) * 300
            values[metric].setdefault(epoch, []).append(item["value"])
    return {metric: {epoch: float(statistics.median(samples))
                     for epoch, samples in sorted(metric_bins.items())}
            for metric, metric_bins in values.items()}


def fit_personal_baselines(records, *, as_of, inference_start=None, config=None, allow_update=True,
                           existing_baselines=None, baseline_scope_id=None):
    """Fit [inference_start-holdout-lookback, inference_start-holdout).

    Reuse requires an opaque caller-provided scope token both on the state envelope
    and this call. The caller must keep that token patient/device scoped and must not
    update a baseline during an open anomaly, device transition, or suspected drift.
    """
    supplied = config or {}
    if not isinstance(supplied, Mapping):
        raise ValueError("baseline config must be a mapping")
    supplied_floors = supplied.get("scale_floors", {})
    if not isinstance(supplied_floors, Mapping):
        raise ValueError("scale_floors must be a mapping")
    if not isinstance(allow_update, bool):
        raise ValueError("allow_update must be boolean")
    cfg = {**DEFAULTS, **supplied,
           "scale_floors": {**DEFAULTS["scale_floors"], **supplied_floors}}
    lookback = _positive_number(cfg, "lookback_days")
    holdout = _positive_number(cfg, "holdout_hours", allow_zero=True)
    minimum_bins = _count(cfg, "min_bins")
    minimum_days = _count(cfg, "min_days")
    floors = {}
    for metric in METRICS:
        floor = cfg["scale_floors"].get(metric)
        try:
            floor = float(floor)
        except (TypeError, ValueError, OverflowError):
            raise ValueError(f"scale floor for {metric} must be positive and finite") from None
        if isinstance(cfg["scale_floors"].get(metric), bool) or not math.isfinite(floor) or floor <= 0:
            raise ValueError(f"scale floor for {metric} must be positive and finite")
        floors[metric] = floor

    asof = parse_timestamp(as_of)
    if asof is None:
        raise ValueError("as_of must be a timezone-aware timestamp")
    inference = parse_timestamp(inference_start) if inference_start is not None else asof
    if inference is None or inference > asof:
        raise ValueError("inference_start must be timezone-aware and no later than as_of")

    try:
        end = inference - timedelta(hours=holdout)
        start = end - timedelta(days=lookback)
    except OverflowError:
        raise ValueError("baseline fit interval exceeds supported timestamp bounds") from None
    source = [row for row in records
              if (ts := parse_timestamp(row.get("measured_at", row.get("timestamp")))) is not None
              and start <= ts < end]
    # Baseline history is not stale just because it is old enough to be in-window.
    history_quality = {key: value for key, value in cfg.items() if key != "freshness_hours"}
    bins = aggregate_bins(source, config=history_quality, as_of=end)

    state_metrics = None
    scope_matches = (isinstance(baseline_scope_id, str) and bool(baseline_scope_id)
                     and isinstance(existing_baselines, dict)
                     and existing_baselines.get("scope_id") == baseline_scope_id)
    if scope_matches:
        state_metrics = existing_baselines.get("metrics")
        if not isinstance(state_metrics, dict):
            scope_matches = False

    result = {}
    for metric in METRICS:
        data = bins[metric]
        values = list(data.values())
        days = len({int(epoch // 86400) for epoch in data})
        if not allow_update:
            prior_entry = state_metrics.get(metric) if scope_matches else None
            prior = prior_entry.get("baseline") if isinstance(prior_entry, dict) and "baseline" in prior_entry else prior_entry
            if _trusted_baseline(prior, metric, cutoff=end, lookback_start=start,
                                 min_bins=minimum_bins, min_days=minimum_days,
                                 expected_floor=floors[metric]):
                result[metric] = {"status": "ready", "eligibleBins": prior["eligibleBinCount"],
                                  "distinctDays": prior["distinctEligibleDays"],
                                  "reasonCodes": ["baseline_reused"], "baseline": dict(prior),
                                  "source": "reused"}
            else:
                code = "baseline_scope_mismatch" if isinstance(existing_baselines, dict) and not scope_matches else "baseline_update_prevented_no_trusted_baseline"
                result[metric] = {"status": "unavailable", "eligibleBins": len(values),
                                  "distinctDays": days, "reasonCodes": [code], "baseline": None}
            continue

        insufficient = []
        if len(values) < minimum_bins:
            insufficient.append("insufficient_eligible_bins")
        if days < minimum_days:
            insufficient.append("insufficient_distinct_days")
        if insufficient:
            result[metric] = {"status": "warming_up", "eligibleBins": len(values),
                              "distinctDays": days, "reasonCodes": insufficient, "baseline": None}
            continue

        median = float(statistics.median(values))
        mad = float(statistics.median(abs(value - median) for value in values))
        scale = max(1.4826 * mad, floors[metric])
        result[metric] = {"status": "ready", "eligibleBins": len(values), "distinctDays": days,
                          "baseline": {"metric": metric, "median": median, "mad": mad,
                                       "robustScale": scale, "scaleFloor": floors[metric],
                                       "eligibleBinCount": len(values), "distinctEligibleDays": days,
                                       "fitStart": start.isoformat().replace("+00:00", "Z"),
                                       "fitEnd": end.isoformat().replace("+00:00", "Z"),
                                       "baselineVersion": BASELINE_VERSION,
                                       "baselineContext": "general; no activity/time-of-day stratification"}}
    return result


def _trusted_baseline(value, metric, *, cutoff, lookback_start, min_bins, min_days, expected_floor):
    if not isinstance(value, dict) or value.get("metric") != metric or value.get("baselineVersion") != BASELINE_VERSION:
        return False
    try:
        median, mad, scale, floor = (float(value[key]) for key in ("median", "mad", "robustScale", "scaleFloor"))
        bins, days = value["eligibleBinCount"], value["distinctEligibleDays"]
        fit_start, fit_end = parse_timestamp(value["fitStart"]), parse_timestamp(value["fitEnd"])
        context = value["baselineContext"]
    except (KeyError, TypeError, ValueError, OverflowError):
        return False
    if any(isinstance(value[key], bool) for key in ("median", "mad", "robustScale", "scaleFloor", "eligibleBinCount", "distinctEligibleDays")):
        return False
    if not all(math.isfinite(number) for number in (median, mad, scale, floor)):
        return False
    if mad < 0 or scale <= 0 or floor <= 0 or not math.isclose(floor, expected_floor, rel_tol=1e-12, abs_tol=1e-12):
        return False
    if not math.isclose(scale, max(1.4826 * mad, floor), rel_tol=1e-9, abs_tol=1e-12):
        return False
    if (not isinstance(bins, int) or isinstance(bins, bool) or bins < min_bins
            or not isinstance(days, int) or isinstance(days, bool) or days < min_days):
        return False
    if not isinstance(context, str) or not context or fit_start is None or fit_end is None:
        return False
    if fit_start < lookback_start or fit_start >= fit_end or fit_end > cutoff:
        return False
    return True
