"""Synthetic replay scenarios built from V2's eight-day production-defaults fixture.

SYNTHETIC TEST - NOT REAL PATIENT DATA. Every scenario starts from
``experiment.baseline_records()`` (eight UTC days, twenty five-minute readings a
day, heart rate 69-71 bpm) and adds an inference sequence after
``experiment.EVENT_START`` (2030-04-30 11:00 UTC). The three report cases use
``experiment.event_records`` unchanged; the extra cases vary one property each.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

import carelink_personal_service  # noqa: F401  (puts the pinned vendor modules on sys.path)
from .production_defaults_demo import experiment as demo

LABEL = demo.ARTIFACT_LABEL
EVENT_START = demo.EVENT_START


def at(minutes: int) -> datetime:
    return EVENT_START + timedelta(minutes=minutes)


def iso(value: datetime) -> str:
    return value.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def _row(bin_offset: int, hr, case: str, **overrides) -> dict:
    row = demo._record(at(5 * bin_offset), hr, case, "inference")
    row.update(overrides)
    return row


@dataclass(frozen=True)
class Scenario:
    name: str
    title: str
    description: str
    records: tuple
    replay_times: tuple
    expected: dict = field(default_factory=dict)


def _baseline(days: int | None = None) -> list[dict]:
    rows = demo.baseline_records()
    return rows if days is None else rows[: 20 * days]


def build_scenarios() -> dict[str, Scenario]:
    s = {}

    def add(name, title, description, events, times, expected, baseline_days=None):
        records = tuple(_baseline(baseline_days) + list(events))
        s[name] = Scenario(name, title, description, records, tuple(iso(t) for t in times), expected)

    add("gap_recovery", "Gap and recovery (main report run)",
        "V2 event_records('gap_recovery'): 80 bpm at 11:00, 11:05, 11:10; bins 11:15 and 11:20 "
        "missing; 80 bpm at 11:25, 11:30; 70 bpm at 11:35, 11:40, 11:45.",
        demo.event_records("gap_recovery"),
        [at(5), at(10), at(20), at(30), at(40), at(45), at(60)],
        {"episodeId": "heart_rate:high:1903777200", "openedAt": "2030-04-30T11:10:00Z",
         "resolvedAt": "2030-04-30T11:45:00Z"})
    add("sustained", "Three sustained elevated bins",
        "V2 event_records('sustained'): 80 bpm at 11:00, 11:05, 11:10.",
        demo.event_records("sustained"), [at(10), at(60)],
        {"findings": 1, "state": "open"})
    add("transient_spike", "Isolated spike",
        "V2 event_records('transient_spike'): one 80 bpm reading at 11:00.",
        demo.event_records("transient_spike"), [at(60)],
        {"findings": 0, "heart_rate": "ready"})
    add("unstable_hr_with_temperature", "Unstable heart rate with usable temperature",
        "80 bpm at 11:00, 11:05, 11:10 with heart_rate_quality='unstable'; SpO2 and temperature good.",
        [_row(i, 80, "unstable_hr_with_temperature", heart_rate_quality="unstable") for i in range(3)],
        [at(10)],
        {"findings": 0, "heart_rate": "insufficient_signal", "temperature": "ready"})
    add("insufficient_history", "Insufficient history (learning)",
        "Only the first five of the eight baseline days (100 bins, 5 UTC days); 70 bpm at 11:00-11:10.",
        [_row(i, 70, "insufficient_history") for i in range(3)], [at(10)],
        {"findings": 0, "heart_rate": "warming_up", "reason": "insufficient_distinct_days"},
        baseline_days=5)
    add("insufficient_recent_signal", "Insufficient recent signal",
        "Baseline ready; readings at 11:00-11:10 carry no vital values (all flags 'missing').",
        [_row(i, None, "insufficient_recent_signal", spo2=None, sensor_temperature=None,
              quality="missing", heart_rate_quality="missing", spo2_quality="missing",
              temperature_quality="missing") for i in range(3)],
        [at(10)],
        {"findings": 0, "status": "insufficient_signal"})
    add("ready_no_findings", "Ready with zero findings",
        "Baseline ready; 70 bpm (the baseline median) at 11:00-11:25.",
        [_row(i, 70, "ready_no_findings") for i in range(6)], [at(25)],
        {"findings": 0, "status": "ready"})
    add("stale_evidence", "Stale evidence",
        "V2 event_records('sustained') replayed at 12:15, 65 minutes after the last reading "
        "(freshness limit 1 hour).",
        demo.event_records("sustained"), [at(75)],
        {"findings": 1, "state": "open", "heart_rate": "stale"})
    add("trend_low_coverage", "Trend with too little coverage",
        "Baseline ready; 70 bpm in 14 contiguous bins 11:00-12:05 (12 bins needed, but only "
        "65 minutes of the 2 hours of coverage the trend needs).",
        [_row(i, 70, "trend_low_coverage") for i in range(14)], [at(65)],
        {"findings": 0, "trendReason": "insufficient_timestamp_coverage"})
    return s


SCENARIOS = build_scenarios()
