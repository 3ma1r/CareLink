"""Thin wrapper around CareLink-ML-V2's ``build_personal_dashboard``.

Only V2 decides baselines, scores, episodes and recovery. This module passes the
pinned settings, then reshapes V2's dashboard output into the small response the
CareLink app renders. It adds no statistics of its own.
"""
from __future__ import annotations

import json
import math
from datetime import datetime, timezone

from . import RESPONSE_CONTRACT, SERVICE_NAME, SERVICE_VERSION  # also puts vendor/ on sys.path
from .settings import METRICS, Settings

import personal_anomalies  # noqa: E402  (vendored, pinned)
import personal_baseline  # noqa: E402
import personal_trends  # noqa: E402
from personal_dashboard_adapter import CONTRACT_VERSION, build_personal_dashboard  # noqa: E402


def iso(value: datetime) -> str:
    return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def v2_config(settings: Settings) -> dict:
    """The exact config passed to V2. Freshness is the only non-default value."""
    return {
        "analysis_window_days": settings.analysis_window_days,
        "quality": {"freshness_hours": dict(settings.freshness_hours)},
    }


def effective_settings(settings: Settings) -> dict:
    baseline = personal_baseline.DEFAULTS
    trends = personal_trends.DEFAULTS
    return {
        "analysisWindowDays": settings.analysis_window_days,
        "displayRangeDays": settings.display_range_days,
        "binMinutes": 5,
        "freshnessHours": dict(settings.freshness_hours),
        "baseline": {
            "lookbackDays": baseline["lookback_days"],
            "holdoutHours": baseline["holdout_hours"],
            "minDays": baseline["min_days"],
            "minBins": baseline["min_bins"],
            "scaleFloors": dict(baseline["scale_floors"]),
        },
        "episodes": {
            "startBins": personal_anomalies.DEFAULTS["start_bins"],
            "startDeviation": personal_anomalies.DEFAULTS["start_deviation"],
            "resolveBins": personal_anomalies.DEFAULTS["resolve_bins"],
            "resolveDeviation": personal_anomalies.DEFAULTS["resolve_deviation"],
            "cooldownBins": personal_anomalies.DEFAULTS["cooldown_bins"],
        },
        "trends": {
            "windowHours": trends["window_hours"],
            "minBins": trends["min_bins"],
            "minCoverageHours": trends["min_coverage_hours"],
        },
        "changedFromV2Defaults": ["quality.freshness_hours"],
        "v2Config": v2_config(settings),
    }


def run_v2(records: list[dict], as_of: datetime, settings: Settings) -> dict:
    return build_personal_dashboard(
        records,
        as_of=as_of,
        range_days=settings.display_range_days,
        config=v2_config(settings),
    )


def _finite(value):
    return value if isinstance(value, (int, float)) and math.isfinite(value) else None


def _metric(dashboard: dict, metric: str) -> dict:
    item = dashboard.get("metrics", {}).get(metric)
    if not item:
        return {"status": "empty", "reasonCodes": ["no_records"], "latest": None, "unit": None,
                "quality": "missing_invalid", "measuredAt": None,
                "trend": {"status": "unavailable", "direction": "unavailable", "slopePerHour": None,
                          "eligibleBins": 0, "coverageHours": 0, "windowStart": None,
                          "windowEnd": None, "reasonCodes": ["no_records"]}}
    trend = item.get("trend") or {}
    return {
        "status": item["status"],
        "reasonCodes": list(item.get("reasonCodes", [])),
        "latest": _finite(item.get("latest")),
        "unit": item.get("unit"),
        "quality": item.get("quality"),
        "measuredAt": item.get("measuredAt"),
        "trend": {
            "status": trend.get("status"),
            "direction": trend.get("direction"),
            "slopePerHour": _finite(trend.get("slopePerHour")),
            "eligibleBins": trend.get("eligibleBins", 0),
            "coverageHours": _finite(trend.get("coverage")) or 0,
            "windowStart": trend.get("windowStart"),
            "windowEnd": trend.get("windowEnd"),
            "reasonCodes": list(trend.get("reasonCodes", [])),
        },
    }


def _finding(raw: dict) -> dict:
    if raw.get("state") not in ("open", "resolved"):
        raise ValueError("V2 finding has no lifecycle state; vendored patch 0001 is missing")
    reason = raw.get("reason", "")
    direction = "high" if "_high_" in reason else "low" if "_low_" in reason else None
    return {
        "id": raw["id"],
        "metric": raw["metric"],
        "direction": direction,
        "state": raw["state"],
        "startTime": raw.get("startTime") or raw.get("windowStart"),
        "openedAt": raw.get("openedAt"),
        "lastObservedAt": raw.get("lastObservedAt"),
        "resolvedAt": raw.get("resolvedAt"),
        "value": raw["value"],
        "baseline": raw["baseline"],
        "signedDelta": raw["signedDelta"],
        "unit": raw["unit"],
        "bins": raw["bins"],
        "reason": reason,
    }


def shape_response(dashboard: dict, *, request_id: str, scope: dict, as_of: datetime,
                   settings: Settings, run: dict, source: dict) -> dict:
    analysis = dashboard.get("analysis") or {}
    findings = sorted((_finding(item) for item in analysis.get("findings", [])),
                      key=lambda item: (item["state"] != "open", item["openedAt"] or "", item["id"]))
    body = {
        "contractVersion": RESPONSE_CONTRACT,
        "requestId": request_id,
        "scope": dict(scope),
        "asOf": iso(as_of),
        "generatedAt": dashboard.get("generatedAt"),
        "dataAsOf": dashboard.get("dataAsOf"),
        "status": dashboard.get("status"),
        "metrics": {metric: _metric(dashboard, metric) for metric in METRICS},
        "findings": findings,
        "settings": effective_settings(settings),
        "source": {
            "service": f"{SERVICE_NAME} {SERVICE_VERSION}",
            **source,
            "v2Contract": dashboard.get("contractVersion", CONTRACT_VERSION),
            "modelVersion": analysis.get("modelVersion"),
            "v2Status": analysis.get("status"),
            "v2Summary": analysis.get("summary"),
        },
        "run": dict(run),
    }
    json.dumps(body, allow_nan=False)
    return body
