"""Versioned JSON dashboard contract over personal statistical analysis."""
from __future__ import annotations

import json
import math
from collections.abc import Mapping
from datetime import date, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from personal_insights import analyze_personal_history, ALLOWED_WINDOWS, DEFAULT_ANALYSIS_WINDOW_DAYS
from personal_quality import METRICS, assess_measurement, parse_timestamp, screen_records

CONTRACT_VERSION = "carelink-personal-dashboard-v2"
METRIC_UNITS = {"heart_rate": "bpm", "spo2": "%", "temperature": "\u00B0C", "movement": None}
FINDING_UNITS = {"heart_rate": "bpm", "spo2": "percentage_points", "temperature": "\u00B0C"}


def _movement_value(row, quality_config):
    raw = row.get("movement")
    if raw is None or isinstance(raw, bool):
        return None
    try:
        value = float(raw)
    except (TypeError, ValueError, OverflowError):
        return None
    if not math.isfinite(value):
        return None
    try:
        sentinels = quality_config.get("invalid_sentinels", {}).get("movement", ())
        if any(not isinstance(item, bool) and value == float(item) for item in sentinels):
            return None
    except (TypeError, ValueError, OverflowError):
        return None
    return value


def _iso(value):
    return value.isoformat().replace("+00:00", "Z") if value else None


def _daily_dates(start, end, zone):
    first = start.astimezone(zone).date()
    last = end.astimezone(zone).date()
    result = []
    current = first
    while current <= last:
        result.append(current.isoformat())
        current += timedelta(days=1)
    return result


def _findings_from(result, baseline_ids, analysis_id):
    findings = []
    baseline_ids = baseline_ids if isinstance(baseline_ids, dict) else {}
    for metric, info in result["metrics"].items():
        for episode in info.get("episodes", []):
            values = episode.get("anomalousValues", [])
            timestamps = episode.get("anomalyTimestamps", [])
            deviations = episode.get("anomalousDeviations", [])
            if not values or not timestamps or len(values) != len(timestamps):
                continue
            if len(deviations) == len(values):
                index = max(range(len(values)), key=lambda item: abs(deviations[item]))
            else:
                index = len(values) - 1
            value = float(values[index])
            baseline = float(episode["baselineValue"])
            findings.append({
                "id": episode["episodeId"],
                "metric": metric,
                "reason": f"sustained_{episode['direction']}_departure",
                "windowStart": timestamps[0],
                "windowEnd": timestamps[-1],
                "value": value,
                "unit": FINDING_UNITS[metric],
                "baseline": baseline,
                "delta": value - baseline,
                "signedDelta": value - baseline,
                "context": "activity_context_unavailable",
                "bins": episode.get("qualifyingBins", len(values)),
                "baselineId": baseline_ids.get(metric),
                # CareLink patch 0001: carry the detector's episode lifecycle into the finding.
                "state": episode.get("state"),
                "startTime": episode.get("startTime"),
                "openedAt": episode.get("openedAt"),
                "lastObservedAt": episode.get("lastObservedTime"),
                "resolvedAt": episode.get("resolvedAt"),
            })
    return findings


def build_personal_dashboard(records, *, as_of, range_days=7, config=None,
                             baseline_state=None, baseline_scope_id=None,
                             baseline_ids=None, analysis_id=None):
    """Build v2 dashboard data; range_days affects display only, not replay policy.

    Analysis uses ``config.analysis_window_days`` (default 7) independently of the
    selected 7/30/90-day display range. Baseline scope tokens and authoritative
    database identifiers are caller-owned and are never inferred from patient IDs.
    """
    if not isinstance(records, (list, tuple)) or any(not isinstance(row, dict) for row in records):
        raise TypeError("records must be a sequence of mappings")
    if range_days not in ALLOWED_WINDOWS:
        raise ValueError("range_days must be 7, 30, or 90")
    ref = parse_timestamp(as_of)
    if ref is None:
        raise ValueError("as_of must be a timezone-aware timestamp")
    cfg = config or {}
    if not isinstance(cfg, Mapping):
        raise ValueError("config must be a mapping")
    analysis_window = cfg.get("analysis_window_days", DEFAULT_ANALYSIS_WINDOW_DAYS)
    if analysis_window not in ALLOWED_WINDOWS:
        raise ValueError("analysis_window_days must be 7, 30, or 90")
    quality_config = cfg.get("quality", {})
    if not isinstance(quality_config, Mapping):
        raise ValueError("quality config must be a mapping")
    historical_quality = {key: value for key, value in quality_config.items() if key != "freshness_hours"}
    try:
        zone = ZoneInfo(cfg.get("display_timezone", "UTC"))
    except (ZoneInfoNotFoundError, TypeError):
        raise ValueError("display_timezone must be a valid IANA timezone") from None

    if not records:
        output = {"contractVersion": CONTRACT_VERSION, "range": f"{range_days}d",
                  "status": "empty", "dataAsOf": None, "generatedAt": _iso(ref),
                  "analysis": None, "metrics": {}, "story": {},
                  "reliability": {"available": 0, "expected": 0, "records": 0,
                                  "goodVitals": 0, "unstableVitals": 0,
                                  "missingInvalid": 0, "latestAvailableAt": None}}
        json.dumps(output, allow_nan=False)
        return output

    result = analyze_personal_history(
        records, as_of=ref, range_days=analysis_window, config=cfg,
        baseline_state=baseline_state, baseline_scope_id=baseline_scope_id)
    start = ref - timedelta(days=range_days)
    display_records = []
    visible_records = []
    latest_actual = None
    for index, row in enumerate(records):
        timestamp = parse_timestamp(row.get("measured_at", row.get("timestamp")))
        if timestamp is None or timestamp > ref:
            continue
        visible_records.append((index, row, timestamp))
        latest_actual = timestamp if latest_actual is None or timestamp > latest_actual else latest_actual
        if start <= timestamp <= ref:
            display_records.append((index, row, timestamp))

    screened_all = screen_records(records, as_of=ref, config=historical_quality)
    day_dates = _daily_dates(start, ref, zone)
    daily_values = {metric: {day: [] for day in day_dates} for metric in (*METRICS, "movement")}
    entries = {metric: [] for metric in METRICS}
    latest_entries = {metric: [] for metric in METRICS}
    movement_entries = []
    movement_latest_entries = []
    available = good_vitals = unstable_vitals = 0
    expected = len(display_records) * 4

    for index, row, timestamp in visible_records:
        screened_row = screened_all[index]
        for metric in METRICS:
            latest_entries[metric].append((timestamp, screened_row["quality"][metric]))
        movement_latest_entries.append((timestamp, _movement_value(row, quality_config)))

    for index, row, timestamp in display_records:
        screened_row = screened_all[index]
        local_day = timestamp.astimezone(zone).date().isoformat()
        for metric in METRICS:
            item = screened_row["quality"][metric]
            if item["value"] is not None:
                available += 1
                entries[metric].append((timestamp, item))
                daily_values[metric][local_day].append(item["value"])
                if item["quality"] == "good":
                    good_vitals += 1
                else:
                    unstable_vitals += 1
        movement = _movement_value(row, quality_config)
        if movement is not None:
            available += 1
            movement_entries.append((timestamp, movement))
            daily_values["movement"][local_day].append(movement)
    missing_invalid = expected - available

    metric_results = {}
    for metric in METRICS:
        seen = sorted(entries[metric], key=lambda item: item[0])
        latest_seen = sorted(latest_entries[metric], key=lambda item: item[0])
        latest_item = latest_seen[-1][1] if latest_seen else None
        latest_conflicted = bool(latest_item and "conflicting_duplicate_timestamp" in latest_item["reasons"])
        raw = result["metrics"][metric]
        reasons = list(raw.get("reasonCodes", []))
        if latest_item:
            reasons.extend(latest_item["reasons"])
        elif not reasons:
            reasons.append("no_valid_observation_in_display_range")
        metric_results[metric] = {
            "latest": None if latest_conflicted else latest_item["value"] if latest_item else None,
            "average": (sum(item["value"] for _, item in seen) / len(seen)) if seen else None,
            "unit": METRIC_UNITS[metric],
            "quality": latest_item["quality"] if latest_item else "missing_invalid",
            "status": raw["status"],
            "reasonCodes": list(dict.fromkeys(reasons)),
            "measuredAt": _iso(latest_item["timestamp"]) if latest_item else None,
            "trend": raw["trend"],
        }

    movement_seen = sorted(movement_entries, key=lambda item: item[0])
    movement_all = sorted(movement_latest_entries, key=lambda item: item[0])
    metric_results["movement"] = {
        "latest": movement_all[-1][1] if movement_all else None,
        "average": sum(value for _, value in movement_seen) / len(movement_seen) if movement_seen else None,
        "unit": None, "quality": "unverified", "status": "descriptive_only",
        "reasonCodes": ["movement_sensor_semantics_unverified"],
        "measuredAt": _iso(movement_all[-1][0]) if movement_all else None,
        "trend": {"direction": "unavailable", "slopePerHour": None,
                  "status": "unavailable", "reasonCodes": ["movement_excluded_from_ml"]},
    }

    story = {metric: [{"date": day, "value": (sum(daily_values[metric][day]) / len(daily_values[metric][day])
                                                  if daily_values[metric][day] else None)}
                       for day in day_dates]
             for metric in (*METRICS, "movement")}
    findings = _findings_from(result, baseline_ids, analysis_id)
    status = result["status"]
    summary = ("Qualifying statistical departures were detected." if findings else
               "No qualifying statistical departure was detected in evaluated windows." if status == "ready" else
               "Insufficient eligible data for a reliable summary.")
    analysis = {"id": analysis_id, "status": status, "modelVersion": "personal-baseline-v1",
                "generatedAt": _iso(ref), "summary": summary, "findings": findings,
                "analysisWindowDays": analysis_window}
    reliability = {"available": available, "expected": expected, "records": len(display_records),
                  "goodVitals": good_vitals, "unstableVitals": unstable_vitals,
                  "missingInvalid": missing_invalid, "latestAvailableAt": _iso(latest_actual)}
    output = {"contractVersion": CONTRACT_VERSION, "range": f"{range_days}d", "status": status,
              "dataAsOf": _iso(latest_actual), "generatedAt": _iso(ref), "analysis": analysis,
              "metrics": metric_results, "story": story, "reliability": reliability}
    json.dumps(output, allow_nan=False)
    return output
