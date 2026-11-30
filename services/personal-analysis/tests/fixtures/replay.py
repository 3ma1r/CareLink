"""Replay clock over a synthetic scenario. Only readings at or before the replay
instant are visible to the analysis, exactly as if the wearable had just sent them."""
from __future__ import annotations

import re
import threading
from datetime import datetime

from personal_quality import parse_timestamp  # vendored V2 parser

from .scenarios import LABEL, SCENARIOS

RUN_REF = re.compile(r"^[A-Za-z0-9._-]{1,80}$")


class ReplaySource:
    label = LABEL

    def __init__(self, scenario: str, replay_time: str):
        self._lock = threading.Lock()
        self._state = {"scenario": None, "replayTime": None, "runRef": None,
                       "disabled": False, "delayMs": 0}
        self.update({"scenario": scenario, "replayTime": replay_time})

    @staticmethod
    def scenarios() -> list[dict]:
        return [{"name": s.name, "title": s.title, "description": s.description,
                 "replayTimes": list(s.replay_times), "recordCount": len(s.records),
                 "expected": s.expected} for s in SCENARIOS.values()]

    def update(self, fields: dict) -> dict:
        allowed = {"scenario", "replayTime", "runRef", "disabled", "delayMs"}
        unknown = set(fields) - allowed
        if unknown:
            raise ValueError(f"unknown replay fields: {sorted(unknown)}")
        next_state = dict(self._state)
        if "scenario" in fields:
            if fields["scenario"] not in SCENARIOS:
                raise ValueError("unknown scenario")
            next_state["scenario"] = fields["scenario"]
        if "replayTime" in fields:
            parsed = parse_timestamp(fields["replayTime"])
            if parsed is None:
                raise ValueError("replayTime must be a timezone-aware ISO timestamp")
            next_state["replayTime"] = parsed
        if "runRef" in fields:
            ref = fields["runRef"]
            if ref is not None and (not isinstance(ref, str) or not RUN_REF.match(ref)):
                raise ValueError("runRef must match [A-Za-z0-9._-]{1,80}")
            next_state["runRef"] = ref
        if "disabled" in fields:
            if not isinstance(fields["disabled"], bool):
                raise ValueError("disabled must be boolean")
            next_state["disabled"] = fields["disabled"]
        if "delayMs" in fields:
            delay = fields["delayMs"]
            if isinstance(delay, bool) or not isinstance(delay, int) or not 0 <= delay <= 5000:
                raise ValueError("delayMs must be an integer from 0 to 5000")
            next_state["delayMs"] = delay
        with self._lock:
            self._state = next_state
        return self.state()

    def state(self) -> dict:
        with self._lock:
            state = dict(self._state)
        replay = state["replayTime"]
        state["replayTime"] = replay.isoformat().replace("+00:00", "Z")
        return state

    def snapshot(self) -> tuple[dict, datetime, list[dict], int]:
        """Return (state, replay instant, visible records, hidden future record count)."""
        with self._lock:
            state = dict(self._state)
        replay = state["replayTime"]
        scenario = SCENARIOS[state["scenario"]]
        visible, hidden = [], 0
        for row in scenario.records:
            ts = parse_timestamp(row.get("measured_at"))
            if ts is not None and ts <= replay:
                visible.append(dict(row))
            else:
                hidden += 1
        state["replayTime"] = replay.isoformat().replace("+00:00", "Z")
        state["scenarioTitle"] = scenario.title
        state["scenarioDescription"] = scenario.description
        return state, replay, visible, hidden
