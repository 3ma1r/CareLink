"""Reproducible production-defaults experiment using synthetic records only."""
from __future__ import annotations

import json
import math
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
PROJECT_ROOT = HERE.parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))
from personal_baseline import DEFAULTS as BASELINE_DEFAULTS, fit_personal_baselines, aggregate_bins
from personal_insights import analyze_personal_history
from personal_dashboard_adapter import build_personal_dashboard
from personal_quality import METRICS, screen_records
ARTIFACT_LABEL = "SYNTHETIC TEST - NOT REAL PATIENT DATA"
AS_OF = datetime(2030, 4, 30, 12, 0, tzinfo=timezone.utc)
RANGE_START = AS_OF - timedelta(days=7)
HOLDOUT_END = RANGE_START - timedelta(hours=24)
FIT_START = HOLDOUT_END - timedelta(days=28)
EVENT_START = AS_OF - timedelta(minutes=60)
EPISODE_DEFAULTS = {"start_bins": 3, "start_deviation": 3.0,
                    "resolve_bins": 3, "resolve_deviation": 2.0, "cooldown_bins": 0}


def iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def baseline_records() -> list[dict]:
    """Eight eligible UTC dates, twenty bins per date, all before the cutoff."""
    rows = []
    pattern = (69, 70, 71, 70) * 5
    first_day = (HOLDOUT_END - timedelta(days=12)).replace(hour=8, minute=0, second=0)
    for day_offset in range(8):
        day_start = first_day + timedelta(days=day_offset)
        for index, hr in enumerate(pattern):
            ts = day_start + timedelta(minutes=5 * index)
            rows.append(_record(ts, hr, "shared_baseline", "baseline"))
    return rows


def event_records(case: str) -> list[dict]:
    """Return only the isolated inference sequence for one experiment case."""
    if case == "sustained":
        timeline = [(0, 80), (1, 80), (2, 80)]
    elif case == "transient_spike":
        timeline = [(0, 80)]
    elif case == "gap_recovery":
        # Missing bins 3 and 4 are intentionally absent as records.
        timeline = [(0, 80), (1, 80), (2, 80), (5, 80), (6, 80),
                    (7, 70), (8, 70), (9, 70)]
    else:
        raise ValueError(f"unknown experiment case: {case}")
    return [_record(EVENT_START + timedelta(minutes=5 * offset), hr, case, "inference")
            for offset, hr in timeline]


def _record(ts: datetime, hr: float, case: str, record_kind: str) -> dict:
    # No patient/device/caregiver identifiers, GPS, or scenario features enter the analysis.
    return {
        "measured_at": iso(ts), "heart_rate": hr, "spo2": 97.0,
        "sensor_temperature": 33.0, "movement": 10.0,
        "quality": "good", "heart_rate_quality": "good",
        "spo2_quality": "good", "temperature_quality": "good",
        "experiment_case": case, "record_kind": record_kind,
    }


def _analysis_for(case: str, history: list[dict] | None = None) -> dict:
    records = list(history if history is not None else baseline_records()) + event_records(case)
    return analyze_personal_history(records, as_of=iso(AS_OF), range_days=7)


def _fit(history: list[dict] | None = None) -> dict:
    records = list(history if history is not None else baseline_records())
    return fit_personal_baselines(records, as_of=iso(AS_OF), inference_start=iso(RANGE_START))


def _bin_rows(case: str, baseline: dict, events: list[dict], episodes: list[dict]) -> list[dict]:
    binned = aggregate_bins(events, as_of=iso(AS_OF))
    bins = binned["heart_rate"]
    base = baseline["heart_rate"]["baseline"]
    episode = episodes[0] if episodes else None
    event_by_epoch = {}
    screened = screen_records(events, as_of=iso(AS_OF))
    for row, checked in zip(events, screened):
        item = checked["quality"]["heart_rate"]
        if item["timestamp"] is not None:
            epoch = int(item["timestamp"].timestamp() // 300) * 300
            event_by_epoch.setdefault(epoch, []).append((row, item))
    out = []
    run = 0
    previous_epoch = None
    active = False
    recovery_run = 0
    first_epoch = min(bins) if bins else int(EVENT_START.timestamp())
    last_epoch = max(bins) if bins else first_epoch
    all_epochs = list(range(first_epoch, last_epoch + 300, 300))
    opened_at = datetime.fromisoformat(episode["openedAt"].replace("Z", "+00:00")) if episode else None
    started_at = datetime.fromisoformat(episode["startTime"].replace("Z", "+00:00")) if episode else None
    resolved_at = datetime.fromisoformat(episode["resolvedAt"].replace("Z", "+00:00")) if episode and episode.get("resolvedAt") else None
    for epoch in all_epochs:
        timestamp = datetime.fromtimestamp(epoch, timezone.utc)
        if episode and opened_at and timestamp >= opened_at:
            state_at_time = "resolved" if resolved_at and timestamp >= resolved_at else "open"
            id_at_time = episode["episodeId"]
        elif episode and started_at and timestamp >= started_at:
            state_at_time = "opening_candidate"
            id_at_time = ""
        else:
            state_at_time = "none"
            id_at_time = ""
        has_bin = epoch in bins
        value = bins.get(epoch)
        if not has_bin:
            run = 0
            if active:
                recovery_run = 0
            out.append({"artifact_label": ARTIFACT_LABEL, "scenario": case,
                "bin_start_utc": iso(timestamp), "observed_bin_median": "",
                "eligible": "false", "quality_status": "missing_gap",
                "baseline_median": base["median"], "signed_difference": "",
                "signed_deviation": "", "opening_threshold_deviation": EPISODE_DEFAULTS["start_deviation"],
                "persistence_decision": "missing bin interrupts evidence; missing data is not recovery",
                "episode_id": id_at_time,
                "episode_state": state_at_time,
                "episode_opened_at": episode.get("openedAt", "") if episode else ""})
            previous_epoch = epoch
            continue
        qrows = event_by_epoch[epoch]
        quality = "good" if all(item["quality"] == "good" for _, item in qrows) else "unstable"
        difference = value - base["median"]
        deviation = difference / base["robustScale"]
        direction = 1 if deviation > 0 else -1
        contiguous = previous_epoch is None or epoch - previous_epoch == 300
        if not active:
            if abs(deviation) >= EPISODE_DEFAULTS["start_deviation"] and quality == "good":
                run = run + 1 if contiguous else 1
                decision = f"qualifying bin {run}/{EPISODE_DEFAULTS['start_bins']}"
                if run >= EPISODE_DEFAULTS["start_bins"]:
                    active = True
                    decision = "episode opened by actual detector on this bin"
            else:
                run = 0
                decision = "does not qualify toward episode opening"
        else:
            if abs(deviation) < EPISODE_DEFAULTS["resolve_deviation"] and quality == "good":
                recovery_run += 1
                decision = f"recovery bin {recovery_run}/{EPISODE_DEFAULTS['resolve_bins']}"
            else:
                recovery_run = 0
                decision = "episode remains active; recovery run reset"
            if recovery_run >= EPISODE_DEFAULTS["resolve_bins"]:
                active = False
                decision = "episode resolved by actual detector on this bin"
        out.append({"artifact_label": ARTIFACT_LABEL, "scenario": case,
            "bin_start_utc": iso(timestamp), "observed_bin_median": value,
            "eligible": "true" if quality == "good" else "false", "quality_status": quality,
            "baseline_median": base["median"], "signed_difference": difference,
            "signed_deviation": deviation, "opening_threshold_deviation": EPISODE_DEFAULTS["start_deviation"],
            "persistence_decision": decision,
            "episode_id": id_at_time,
            "episode_state": state_at_time,
            "episode_opened_at": episode.get("openedAt", "") if episode else ""})
        previous_epoch = epoch
    return out


def execute() -> dict:
    history = baseline_records()
    cases = {name: event_records(name) for name in ("sustained", "transient_spike", "gap_recovery")}
    records_by_case = {name: history + events for name, events in cases.items()}
    baseline_fit = _fit(history)
    analyses = {name: analyze_personal_history(rows, as_of=iso(AS_OF), range_days=7)
                for name, rows in records_by_case.items()}
    baseline = baseline_fit["heart_rate"]["baseline"]
    spike_episodes = analyses["transient_spike"]["analysis"]["episodes"]["heart_rate"]
    sustained_episodes = analyses["sustained"]["analysis"]["episodes"]["heart_rate"]
    recovery_episodes = analyses["gap_recovery"]["analysis"]["episodes"]["heart_rate"]
    dashboard = build_personal_dashboard(records_by_case["gap_recovery"], as_of=iso(AS_OF), range_days=7)
    expected_fit_end = RANGE_START - timedelta(hours=24)
    baseline_observations = [r for r in history if FIT_START <= datetime.fromisoformat(r["measured_at"].replace("Z", "+00:00")) < expected_fit_end]
    baseline_bins = aggregate_bins(baseline_observations, as_of=iso(expected_fit_end))
    scored_rows = []
    for name, events in cases.items():
        eps = analyses[name]["analysis"]["episodes"]["heart_rate"]
        scored_rows.extend(_bin_rows(name, baseline_fit, events, eps))
    # Add the independent recovery sequence's gap and status timeline to the scored export.
    baseline_payload = {"artifact_label": ARTIFACT_LABEL, "as_of": iso(AS_OF),
        "range_start_inference": iso(RANGE_START), "baseline_fit_start": baseline["fitStart"],
        "baseline_fit_end_exclusive": baseline["fitEnd"],
        "holdout_interval": {"start_inclusive": baseline["fitEnd"], "end_exclusive": iso(RANGE_START)},
        "production_defaults": {"baseline": {**BASELINE_DEFAULTS, "scale_floors": dict(BASELINE_DEFAULTS["scale_floors"])},
                                "episodes": EPISODE_DEFAULTS},
        "metrics": {metric: baseline_fit[metric] for metric in METRICS},
        "heart_rate_fit_observation_count": len(baseline_observations),
        "fit_data_latest_timestamp": max(r["measured_at"] for r in baseline_observations),
        "fit_bins_recomputed_inside_interval": {metric: len(baseline_bins[metric]) for metric in METRICS}}
    episode_payload = {"artifact_label": ARTIFACT_LABEL, "as_of": iso(AS_OF),
        "results_from_actual_detect_episodes": {name: analyses[name]["analysis"]["episodes"]["heart_rate"]
                                                 for name in cases},
        "analysis_status": {name: analyses[name]["status"] for name in cases},
        "gap_recovery_observation_timeline": [
            {"measured_at": r["measured_at"], "heart_rate": r["heart_rate"], "quality_status": "good"}
            for r in cases["gap_recovery"]],
        "missing_bins_utc": [iso(EVENT_START + timedelta(minutes=5*i)) for i in (3, 4)],
        "interpretation": "local statistical episode result from the unchanged detector; not durable backend idempotency"}
    dashboard_check = ([finding["id"] for finding in dashboard["analysis"]["findings"]]
                       == [episode["episodeId"] for episode in recovery_episodes])
    dashboard_export = {**dashboard, "artifact_label": ARTIFACT_LABEL}
    summary = {"artifact_label": ARTIFACT_LABEL, "as_of": iso(AS_OF), "range_days": 7,
        "fit_start": baseline["fitStart"], "fit_end": baseline["fitEnd"],
        "baseline_status": baseline_fit["heart_rate"]["status"],
        "eligible_bins": baseline_fit["heart_rate"]["eligibleBins"],
        "distinct_eligible_days": baseline_fit["heart_rate"]["distinctDays"],
        "median": baseline["median"], "mad": baseline["mad"], "scale_floor": baseline["scaleFloor"],
        "robust_scale": baseline["robustScale"], "baseline_version": baseline["baselineVersion"],
        "opening_threshold": EPISODE_DEFAULTS["start_deviation"],
        "sustained_episode": sustained_episodes, "transient_spike_episodes": spike_episodes,
        "gap_recovery_episodes": recovery_episodes, "dashboard_matches_analysis": dashboard_check,
        "all_metric_baselines_ready": all(baseline_fit[m]["status"] == "ready" for m in METRICS),
        "deterministic_fixture": True}
    result = {"history": history, "cases": cases, "baseline_fit": baseline_fit,
        "analyses": analyses, "dashboard": dashboard_export, "baseline_payload": baseline_payload,
        "episode_payload": episode_payload, "summary": summary, "scored_rows": scored_rows}
    return result


if __name__ == "__main__":
    print(json.dumps(execute()["summary"], indent=2, allow_nan=False))
