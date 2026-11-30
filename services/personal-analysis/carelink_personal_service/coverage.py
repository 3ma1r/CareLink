"""Per-metric coverage: what the readings allowed V2 to evaluate, computed with V2's own
quality screening, binning and baseline fit on exactly the records that were analysed."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from .analysis import iso
from .settings import METRICS, Settings

from personal_baseline import DEFAULTS as BASELINE_DEFAULTS, aggregate_bins, fit_personal_baselines  # noqa: E402
from personal_quality import parse_timestamp, screen_records  # noqa: E402


def history_span(settings: Settings) -> timedelta:
    """Analysis window + holdout + baseline lookback (7 d + 24 h + 28 d = 36 d)."""
    return (timedelta(days=settings.analysis_window_days)
            + timedelta(hours=BASELINE_DEFAULTS["holdout_hours"])
            + timedelta(days=BASELINE_DEFAULTS["lookback_days"]))


def _hours(delta: timedelta) -> float:
    return round(delta.total_seconds() / 3600, 2)


def coverage(records: list[dict], as_of: datetime, settings: Settings, dashboard: dict) -> dict:
    analysis_start = as_of - timedelta(days=settings.analysis_window_days)
    fit_end = analysis_start - timedelta(hours=BASELINE_DEFAULTS["holdout_hours"])
    fit_start = fit_end - timedelta(days=BASELINE_DEFAULTS["lookback_days"])
    baselines = fit_personal_baselines(records, as_of=as_of, inference_start=analysis_start,
                                       config={"freshness_hours": dict(settings.freshness_hours)})
    screened = screen_records(records, as_of=as_of, config={})
    recent_records = [row for row in records
                      if (ts := parse_timestamp(row.get("measured_at"))) is not None and analysis_start <= ts <= as_of]
    recent_bins = aggregate_bins(recent_records, config={}, as_of=as_of)
    metrics_out = {}
    for metric in METRICS:
        counts = {"good": 0, "unstable": 0, "missingInvalid": 0}
        recent_counts = {"good": 0, "unstable": 0, "missingInvalid": 0}
        latest_reading = latest_good = None
        for row in screened:
            item = row["quality"][metric]
            key = {"good": "good", "unstable": "unstable"}.get(item["quality"], "missingInvalid")
            counts[key] += 1
            ts = item["timestamp"]
            if ts is not None and analysis_start <= ts <= as_of:
                recent_counts[key] += 1
            if ts is not None and item["value"] is not None:
                latest_reading = ts if latest_reading is None or ts > latest_reading else latest_reading
            if ts is not None and item["quality"] == "good":
                latest_good = ts if latest_good is None or ts > latest_good else latest_good
        base = baselines[metric]
        limit = settings.freshness_hours[metric]
        baseline_ready = base["status"] == "ready"
        good_age = (as_of - latest_good) if latest_good else None
        if latest_good is None:
            recent = "no eligible reading in the 36-day history"
        elif latest_good < analysis_start:
            recent = f"no eligible reading in the 7-day analysis window (latest eligible {_hours(good_age)} h before analysis)"
        elif good_age > timedelta(hours=limit):
            recent = f"stale: latest eligible reading {_hours(good_age)} h before analysis (limit {limit:g} h)"
        else:
            recent = "fresh"
        history = ("baseline ready" if baseline_ready else
                   f"insufficient baseline history: {base['eligibleBins']} of {BASELINE_DEFAULTS['min_bins']} "
                   f"eligible bins on {base['distinctDays']} of {BASELINE_DEFAULTS['min_days']} UTC dates")
        metrics_out[metric] = {
            "appStatus": dashboard.get("metrics", {}).get(metric, {}).get("status", "empty"),
            "latestReadingAt": iso(latest_reading) if latest_reading else None,
            "latestEligibleAt": iso(latest_good) if latest_good else None,
            "readings36d": counts,
            "readings7d": recent_counts,
            "baselineStatus": base["status"],
            "baselineReasonCodes": list(base.get("reasonCodes", [])),
            "eligibleBaselineBins": base["eligibleBins"],
            "distinctEligibleDays": base["distinctDays"],
            "recentEligibleBins": len(recent_bins[metric]),
            "recentEvidence": recent,
            "baselineHistory": history,
        }
    return {
        "windows": {
            "baselineFit": {"start": iso(fit_start), "endExclusive": iso(fit_end)},
            "holdout": {"start": iso(fit_end), "endExclusive": iso(analysis_start)},
            "analysis": {"start": iso(analysis_start), "end": iso(as_of)},
        },
        "requirements": {"minBins": BASELINE_DEFAULTS["min_bins"], "minDays": BASELINE_DEFAULTS["min_days"],
                         "freshnessHours": dict(settings.freshness_hours)},
        "metrics": metrics_out,
    }


def utc_now_ms() -> datetime:
    now = datetime.now(timezone.utc)
    return now.replace(microsecond=(now.microsecond // 1000) * 1000)
