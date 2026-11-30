"""Scenario expectations through the real V2 code (SYNTHETIC TEST - NOT REAL PATIENT DATA)."""
import json
from pathlib import Path

import pytest

from carelink_personal_service.analysis import run_v2, shape_response
from carelink_personal_service.settings import load_settings
from carelink_personal_service.trace import trace
from tests.fixtures.replay import ReplaySource
from tests.fixtures.scenarios import SCENARIOS

SETTINGS = load_settings(Path(__file__).resolve().parents[1] / "config" / "local-pilot.json")
EPISODE = "heart_rate:high:1903777200"


def analyse(scenario: str, replay_time: str) -> dict:
    source = ReplaySource(scenario, replay_time)
    state, replay, records, hidden = source.snapshot()
    dashboard = run_v2(records, replay, SETTINGS)
    return shape_response(dashboard, request_id="test", scope={"patientId": "p", "deviceId": "d"},
                          as_of=replay, settings=SETTINGS, run={"hidden": hidden}, source={})


def finding_states(result):
    return [(f["id"], f["state"], f["openedAt"], f["lastObservedAt"], f["resolvedAt"]) for f in result["findings"]]


def test_freshness_is_one_hour_and_the_only_change_from_v2_defaults():
    settings = analyse("gap_recovery", "2030-04-30T11:10:00Z")["settings"]
    assert settings["freshnessHours"] == {"heart_rate": 1.0, "spo2": 1.0, "temperature": 1.0}
    assert settings["changedFromV2Defaults"] == ["quality.freshness_hours"]
    assert settings["episodes"] == {"startBins": 3, "startDeviation": 3.0, "resolveBins": 3,
                                    "resolveDeviation": 2.0, "cooldownBins": 0}
    assert settings["baseline"]["minBins"] == 100 and settings["baseline"]["minDays"] == 7
    assert settings["analysisWindowDays"] == 7


@pytest.mark.parametrize("replay_time,expected", [
    ("2030-04-30T11:05:00Z", []),
    ("2030-04-30T11:10:00Z", [(EPISODE, "open", "2030-04-30T11:10:00Z", "2030-04-30T11:10:00Z", None)]),
    ("2030-04-30T11:20:00Z", [(EPISODE, "open", "2030-04-30T11:10:00Z", "2030-04-30T11:10:00Z", None)]),
    ("2030-04-30T11:30:00Z", [(EPISODE, "open", "2030-04-30T11:10:00Z", "2030-04-30T11:30:00Z", None)]),
    ("2030-04-30T11:40:00Z", [(EPISODE, "open", "2030-04-30T11:10:00Z", "2030-04-30T11:40:00Z", None)]),
    ("2030-04-30T11:45:00Z", [(EPISODE, "resolved", "2030-04-30T11:10:00Z", "2030-04-30T11:45:00Z",
                               "2030-04-30T11:45:00Z")]),
])
def test_gap_recovery_replay_opens_stays_open_across_gap_and_resolves(replay_time, expected):
    result = analyse("gap_recovery", replay_time)
    assert finding_states(result) == expected
    assert result["metrics"]["heart_rate"]["status"] == "ready"


def test_replay_hides_readings_after_the_replay_instant():
    source = ReplaySource("gap_recovery", "2030-04-30T11:20:00Z")
    _, replay, records, hidden = source.snapshot()
    assert hidden == 5 and all(row["measured_at"] <= "2030-04-30T11:20:00Z" for row in records)


def test_resolved_finding_keeps_evidence_values_not_recovery_values():
    finding = analyse("gap_recovery", "2030-04-30T11:45:00Z")["findings"][0]
    assert finding["value"] == 80.0 and finding["baseline"] == 70.0 and finding["signedDelta"] == 10.0
    assert finding["startTime"] == "2030-04-30T11:00:00Z" and finding["direction"] == "high"
    assert finding["bins"] == 5  # 11:00, 11:05, 11:10, 11:25, 11:30


def test_three_sustained_bins_open_exactly_one_finding():
    result = analyse("sustained", "2030-04-30T11:10:00Z")
    assert finding_states(result) == [(EPISODE, "open", "2030-04-30T11:10:00Z", "2030-04-30T11:10:00Z", None)]


def test_isolated_spike_opens_no_finding():
    result = analyse("transient_spike", "2030-04-30T12:00:00Z")
    assert result["findings"] == [] and result["metrics"]["heart_rate"]["status"] == "ready"


def test_unstable_heart_rate_is_withheld_while_temperature_is_analysed():
    result = analyse("unstable_hr_with_temperature", "2030-04-30T11:10:00Z")
    hr, temperature = result["metrics"]["heart_rate"], result["metrics"]["temperature"]
    assert result["findings"] == []
    assert hr["status"] == "insufficient_signal" and hr["quality"] == "unstable"
    assert "sensor_quality_flag_bad" in hr["reasonCodes"] and "no_eligible_observations" in hr["reasonCodes"]
    assert hr["latest"] == 80.0  # still displayed, labelled unstable
    assert temperature["status"] == "ready" and temperature["quality"] == "good" and temperature["latest"] == 33.0


def test_insufficient_history_reports_learning_with_reason():
    result = analyse("insufficient_history", "2030-04-30T11:10:00Z")
    assert result["status"] == "warming_up" and result["findings"] == []
    for metric in ("heart_rate", "spo2", "temperature"):
        assert result["metrics"][metric]["status"] == "warming_up"
        assert result["metrics"][metric]["reasonCodes"][0] == "insufficient_distinct_days"


def test_insufficient_recent_signal():
    result = analyse("insufficient_recent_signal", "2030-04-30T11:10:00Z")
    assert result["status"] == "insufficient_signal" and result["findings"] == []
    for metric in ("heart_rate", "spo2", "temperature"):
        assert result["metrics"][metric]["status"] == "insufficient_signal"
        assert "no_eligible_observations" in result["metrics"][metric]["reasonCodes"]


def test_ready_with_zero_findings():
    result = analyse("ready_no_findings", "2030-04-30T11:25:00Z")
    assert result["status"] == "ready" and result["findings"] == []
    assert {m["status"] for m in result["metrics"].values()} == {"ready"}


def test_stale_evidence_keeps_the_open_finding_but_marks_metrics_stale():
    result = analyse("stale_evidence", "2030-04-30T12:15:00Z")
    assert result["status"] == "stale"
    assert finding_states(result) == [(EPISODE, "open", "2030-04-30T11:10:00Z", "2030-04-30T11:10:00Z", None)]
    assert result["metrics"]["heart_rate"]["status"] == "stale"
    assert result["metrics"]["heart_rate"]["trend"]["status"] == "stale"


def test_one_hour_freshness_boundary_is_still_fresh():
    assert analyse("stale_evidence", "2030-04-30T12:10:00Z")["metrics"]["heart_rate"]["status"] == "ready"


def test_trend_with_too_little_coverage():
    trend = analyse("trend_low_coverage", "2030-04-30T12:05:00Z")["metrics"]["heart_rate"]["trend"]
    assert trend["status"] == "unavailable" and trend["reasonCodes"] == ["insufficient_timestamp_coverage"]
    assert trend["eligibleBins"] == 14 and round(trend["coverageHours"], 3) == 1.083


def test_repeated_processing_is_deterministic():
    first = analyse("gap_recovery", "2030-04-30T11:30:00Z")
    second = analyse("gap_recovery", "2030-04-30T11:30:00Z")
    assert json.dumps(first, sort_keys=True) == json.dumps(second, sort_keys=True)
    assert first["findings"][0]["id"] == EPISODE


def test_trace_bins_explain_the_served_result():
    source = ReplaySource("gap_recovery", "2030-04-30T11:45:00Z")
    _, replay, records, _ = source.snapshot()
    result = trace(records, replay, SETTINGS)
    rows = {row["binStartUtc"][11:16]: row for row in result["bins"]}
    assert result["baselines"]["heart_rate"]["baseline"]["median"] == 70.0
    assert result["baselines"]["heart_rate"]["baseline"]["robustScale"] == 1.0
    assert rows["11:10"]["episodeStateAfterBin"] == "open" and rows["11:10"]["signedDeviation"] == 10.0
    assert rows["11:15"]["readingsInBin"] == 0 and "never counts as recovery" in rows["11:15"]["qualityDecision"]
    assert rows["11:20"]["episodeStateAfterBin"] == "open"
    assert rows["11:40"]["qualifiesTowardRecovery"] and rows["11:40"]["episodeStateAfterBin"] == "open"
    assert rows["11:45"]["episodeStateAfterBin"] == "resolved" and rows["11:45"]["episodeIdAfterBin"] == EPISODE
    json.dumps(result, allow_nan=False)
