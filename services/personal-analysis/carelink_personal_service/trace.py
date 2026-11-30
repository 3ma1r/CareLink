"""Evidence trace: baseline, per-reading quality decisions and per-bin scores.

Everything here is recomputed with the same vendored V2 functions and the same
inputs that ``analyze_personal_history`` uses, so the trace explains the result
that was served rather than re-implementing it.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from .analysis import iso, run_v2
from .settings import METRICS, Settings

from personal_anomalies import DEFAULTS as EPISODE_DEFAULTS, detect_episodes  # noqa: E402
from personal_baseline import aggregate_bins, fit_personal_baselines  # noqa: E402
from personal_quality import parse_timestamp, screen_records  # noqa: E402

GST = timezone(timedelta(hours=4))
MAX_TRACE_BINS = 2016  # seven days of five-minute bins


def _gst(epoch: int) -> str:
    return datetime.fromtimestamp(epoch, GST).strftime("%Y-%m-%d %H:%M GST")


def trace(records: list[dict], as_of: datetime, settings: Settings, metric: str = "heart_rate") -> dict:
    if metric not in METRICS:
        raise ValueError("unsupported metric")
    quality_cfg = {"freshness_hours": dict(settings.freshness_hours)}
    historical_quality = {}
    analysis_start = as_of - timedelta(days=settings.analysis_window_days)
    baselines = fit_personal_baselines(records, as_of=as_of, inference_start=analysis_start,
                                       config=quality_cfg)
    window = [row for row in records
              if (ts := parse_timestamp(row.get("measured_at"))) is not None
              and analysis_start <= ts <= as_of]
    screened = screen_records(window, as_of=as_of, config=historical_quality)
    bins = aggregate_bins(window, config=historical_quality, as_of=as_of)

    readings = []
    by_bin: dict[int, list[dict]] = {}
    for row, checked in zip(window, screened):
        item = checked["quality"][metric]
        entry = {
            "measuredAt": row.get("measured_at"),
            "value": item["value"],
            "quality": item["quality"],
            "reasons": list(item["reasons"]),
            "eligibleForBin": item["quality"] == "good",
            "allMetrics": {name: {"value": checked["quality"][name]["value"],
                                  "quality": checked["quality"][name]["quality"],
                                  "reasons": list(checked["quality"][name]["reasons"])}
                           for name in METRICS},
        }
        readings.append(entry)
        if checked["timestamp"] is not None:
            epoch = int(checked["timestamp"].timestamp() // 300) * 300
            by_bin.setdefault(epoch, []).append(entry)

    base_entry = baselines[metric]
    base = base_entry.get("baseline")
    metric_bins = bins[metric]
    start_dev = EPISODE_DEFAULTS["start_deviation"]
    resolve_dev = EPISODE_DEFAULTS["resolve_deviation"]
    rows = []
    observed = sorted(set(metric_bins) | set(by_bin))
    if observed:
        last = int(as_of.timestamp() // 300) * 300
        first = max(observed[0], last - (MAX_TRACE_BINS - 1) * 300)
        for epoch in range(first, last + 300, 300):
            in_bin = by_bin.get(epoch, [])
            value = metric_bins.get(epoch)
            if not in_bin:
                decision = "missing bin: no readings; interrupts evidence and never counts as recovery"
            elif value is None:
                reasons = sorted({reason for entry in in_bin for reason in entry["reasons"]})
                decision = "no eligible reading in bin: " + ", ".join(reasons or ["not good quality"])
            else:
                decision = "eligible: median of good-quality readings"
            deviation = None
            if value is not None and base:
                deviation = (value - base["median"]) / base["robustScale"]
            truncated = {e: v for e, v in metric_bins.items() if e <= epoch}
            episodes = detect_episodes({metric: truncated}, baselines)[metric] if base else []
            latest_episode = episodes[-1] if episodes else None
            rows.append({
                "binStartUtc": iso(datetime.fromtimestamp(epoch, timezone.utc)),
                "binStartGst": _gst(epoch),
                "readingsInBin": len(in_bin),
                "eligibleReadings": sum(1 for entry in in_bin if entry["eligibleForBin"]),
                "observedMedian": value,
                "qualityDecision": decision,
                "baselineMedian": base["median"] if base else None,
                "robustScale": base["robustScale"] if base else None,
                "signedDeviation": deviation,
                "qualifiesTowardOpening": deviation is not None and abs(deviation) >= start_dev,
                "qualifiesTowardRecovery": deviation is not None and abs(deviation) < resolve_dev,
                "episodeIdAfterBin": latest_episode["episodeId"] if latest_episode else None,
                "episodeStateAfterBin": latest_episode["state"] if latest_episode else "none",
            })

    return {
        "metric": metric,
        "asOf": iso(as_of),
        "analysisWindowStart": iso(analysis_start),
        "thresholds": {"openingAbsDeviation": start_dev, "openingBins": EPISODE_DEFAULTS["start_bins"],
                       "recoveryAbsDeviationBelow": resolve_dev,
                       "recoveryBins": EPISODE_DEFAULTS["resolve_bins"]},
        "baselines": baselines,
        "bins": rows,
        "readings": readings,
        "episodes": detect_episodes(bins, baselines),
        "v2Dashboard": run_v2(records, as_of, settings),
    }
