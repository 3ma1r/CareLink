"""Causal personal analysis over an explicit, display-independent replay window."""
from __future__ import annotations

from datetime import timedelta
import json
import math
from collections.abc import Mapping

from personal_quality import METRICS, parse_timestamp, screen_records
from personal_baseline import fit_personal_baselines, aggregate_bins
from personal_anomalies import detect_episodes
from personal_trends import analyze_trends

DEFAULT_ANALYSIS_WINDOW_DAYS = 7
ALLOWED_WINDOWS = (7, 30, 90)


def analyze_personal_history(records, *, as_of, range_days=DEFAULT_ANALYSIS_WINDOW_DAYS,
                             config=None, baseline_state=None, baseline_scope_id=None):
    """Analyze a historical replay window; dashboard display ranges are separate.

    The default analysis window is seven days. A caller may choose 7, 30, or 90
    explicitly for replay, but dashboard display selection must not be forwarded
    here. Baseline reuse requires a matching opaque caller-owned scope token.
    """
    if not isinstance(records, (list, tuple)) or any(not isinstance(row, dict) for row in records):
        raise TypeError("records must be a sequence of mappings")
    if range_days not in ALLOWED_WINDOWS:
        raise ValueError("analysis range_days must be 7, 30, or 90")
    asof = parse_timestamp(as_of)
    if asof is None:
        raise ValueError("as_of must be a timezone-aware timestamp")
    patient_ids = {row.get("patient_id") for row in records if row.get("patient_id") is not None}
    if len(patient_ids) > 1:
        raise ValueError("records contain multiple patient identifiers")

    cfg = config or {}
    if not isinstance(cfg, Mapping):
        raise ValueError("config must be a mapping")
    quality_cfg = cfg.get("quality", {})
    if not isinstance(quality_cfg, Mapping):
        raise ValueError("quality config must be a mapping")
    if not isinstance(cfg.get("baseline", {}), Mapping):
        raise ValueError("baseline config must be a mapping")
    if not isinstance(cfg.get("trends", {}), Mapping):
        raise ValueError("trend config must be a mapping")
    if not isinstance(cfg.get("episodes", {}), Mapping):
        raise ValueError("episode config must be a mapping")
    analysis_start = asof - timedelta(days=range_days)
    baseline_cfg = {**quality_cfg, **cfg.get("baseline", {})}
    baselines = fit_personal_baselines(
        records, as_of=asof, inference_start=analysis_start, config=baseline_cfg,
        allow_update=cfg.get("allow_baseline_update", True), existing_baselines=baseline_state,
        baseline_scope_id=baseline_scope_id)

    analysis_records = [row for row in records
                        if (timestamp := parse_timestamp(row.get("measured_at", row.get("timestamp")))) is not None
                        and analysis_start <= timestamp <= asof]
    historical_quality = {key: value for key, value in quality_cfg.items() if key != "freshness_hours"}
    screened = screen_records(analysis_records, as_of=asof, config=historical_quality)
    descriptive = aggregate_bins(analysis_records, config=historical_quality, as_of=asof)
    # Freshness gates current status only. It does not erase valid historical bins
    # from trend/episode analysis or reinterpret a gap as recovery.
    episodes = detect_episodes(descriptive, baselines, config=cfg.get("episodes"))
    trends = analyze_trends(descriptive, as_of=asof,
                            config={**quality_cfg, **cfg.get("trends", {}), "freshness_hours": {}})

    latest_eligible = {metric: None for metric in METRICS}
    for row in screened:
        for metric, item in row["quality"].items():
            if item["quality"] == "good":
                timestamp = item["timestamp"]
                if latest_eligible[metric] is None or timestamp > latest_eligible[metric]:
                    latest_eligible[metric] = timestamp

    metric_results = {}
    baseline_reasons = {}
    freshness_cfg = quality_cfg.get("freshness_hours", {})
    for metric in METRICS:
        baseline_info = baselines[metric]
        baseline = baseline_info.get("baseline")
        data = descriptive[metric]
        latest_bin = max(data) if data else None
        latest_actual = latest_eligible[metric]
        limit = freshness_cfg.get(metric)
        stale = False
        if limit is not None and latest_actual is not None:
            if isinstance(limit, bool):
                raise ValueError(f"freshness limit for {metric} must be finite and nonnegative")
            try:
                limit = float(limit)
            except (TypeError, ValueError, OverflowError):
                raise ValueError(f"freshness limit for {metric} must be finite and nonnegative") from None
            if not math.isfinite(limit) or limit < 0:
                raise ValueError(f"freshness limit for {metric} must be finite and nonnegative")
            stale = (asof - latest_actual).total_seconds() > limit * 3600

        reasons = []
        if stale:
            metric_status = "stale"
            reasons.append("stale_latest_observation")
        elif latest_bin is None:
            metric_status = "insufficient_signal"
            reasons.append("no_eligible_observations")
        elif baseline_info["status"] != "ready":
            metric_status = baseline_info["status"]
            reasons.extend(baseline_info.get("reasonCodes", []))
        else:
            metric_status = "ready"
        if latest_bin is not None and limit is not None and latest_actual is None:
            metric_status = "insufficient_signal"
            reasons = ["no_fresh_eligible_observation"]

        baseline_reasons[metric] = list(baseline_info.get("reasonCodes", []))
        trend = trends[metric]
        if stale:
            trend = {**trend, "direction": "unavailable", "slopePerHour": None,
                     "status": "stale", "reasonCodes": ["stale_latest_observation"]}
        metric_results[metric] = {
            "status": metric_status, "reasonCodes": list(dict.fromkeys(reasons)),
            "baselineStatus": baseline_info["status"], "baseline": baseline,
            "latestValue": data[latest_bin] if latest_bin is not None else None,
            "latestAt": _iso(latest_actual),
            "signedDifference": data[latest_bin] - baseline["median"] if latest_bin is not None and baseline else None,
            "deviation": ((data[latest_bin] - baseline["median"]) / baseline["robustScale"]
                          if latest_bin is not None and baseline else None),
            "trend": trend, "episodes": episodes[metric],
        }

    available_timestamps = [parse_timestamp(row.get("measured_at", row.get("timestamp"))) for row in records]
    available_timestamps = [timestamp for timestamp in available_timestamps
                            if timestamp is not None and timestamp <= asof]
    data_asof = max(available_timestamps) if available_timestamps else None
    statuses = [metric_results[metric]["status"] for metric in METRICS]
    if not records:
        status = "empty"
    elif "ready" in statuses:
        status = "ready"
    elif "warming_up" in statuses:
        status = "warming_up"
    elif "stale" in statuses and all(value in {"stale", "insufficient_signal"} for value in statuses):
        status = "stale"
    else:
        status = "insufficient_signal"

    result = {"range": f"{range_days}d", "analysisWindowDays": range_days,
              "status": status, "dataAsOf": _iso_dt(data_asof), "generatedAt": _iso_dt(asof),
              "analysis": {"baselineVersion": "personal-baseline-v1",
                           "baselineFit": "28-day fit before the fixed analysis window with a 24-hour holdout",
                           "episodes": episodes, "trends": trends,
                           "baselineReasonCodes": baseline_reasons},
              "metrics": metric_results,
              "reliability": {"recordCount": len(records),
                              "eligibleBins": {metric: len(descriptive[metric]) for metric in METRICS},
                              "latestAvailableAt": _iso_dt(data_asof),
                              "limitations": ["movement excluded: sensor meaning and reliability are unverified"]}}
    json.dumps(result, allow_nan=False)
    return result


def _iso(epoch):
    from datetime import datetime, timezone
    if epoch is None:
        return None
    value = epoch if isinstance(epoch, datetime) else datetime.fromtimestamp(epoch, timezone.utc)
    return value.isoformat().replace("+00:00", "Z")


def _iso_dt(value):
    return value.isoformat().replace("+00:00", "Z") if value else None
