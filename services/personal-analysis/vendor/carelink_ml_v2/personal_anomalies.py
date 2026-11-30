"""Sustained statistical departures from per-metric personal baselines."""
from __future__ import annotations

import math
from collections.abc import Mapping
from datetime import datetime, timezone

from personal_quality import METRICS

DEFAULTS = {"start_bins": 3, "start_deviation": 3.0, "resolve_bins": 3,
            "resolve_deviation": 2.0, "cooldown_bins": 0}


def _count(config, name, *, allow_zero=False):
    value = config[name]
    if isinstance(value, bool):
        raise ValueError(f"{name} must be an {'nonnegative' if allow_zero else 'positive'} integer")
    try:
        parsed = int(value)
    except (TypeError, ValueError, OverflowError):
        raise ValueError(f"{name} must be an {'nonnegative' if allow_zero else 'positive'} integer") from None
    if parsed != value or parsed < (0 if allow_zero else 1):
        raise ValueError(f"{name} must be an {'nonnegative' if allow_zero else 'positive'} integer")
    return parsed


def _threshold(config, name):
    value = config[name]
    if isinstance(value, bool):
        raise ValueError(f"{name} must be positive and finite")
    try:
        parsed = float(value)
    except (TypeError, ValueError, OverflowError):
        raise ValueError(f"{name} must be positive and finite") from None
    if not math.isfinite(parsed) or parsed <= 0:
        raise ValueError(f"{name} must be positive and finite")
    return parsed


def detect_episodes(bins, baselines, *, config=None):
    supplied = config or {}
    if not isinstance(supplied, Mapping):
        raise ValueError("episode config must be a mapping")
    cfg = {**DEFAULTS, **supplied}
    start_bins = _count(cfg, "start_bins")
    resolve_bins = _count(cfg, "resolve_bins")
    cooldown_bins = _count(cfg, "cooldown_bins", allow_zero=True)
    start_deviation = _threshold(cfg, "start_deviation")
    resolve_deviation = _threshold(cfg, "resolve_deviation")
    if start_deviation < resolve_deviation:
        raise ValueError("start_deviation must be at least resolve_deviation")
    if not isinstance(bins, Mapping) or not isinstance(baselines, Mapping):
        raise ValueError("bins and baselines must be mappings")

    output = {}
    for metric in METRICS:
        bin_values = bins.get(metric, {})
        baseline_entry = baselines.get(metric, {})
        base = baseline_entry.get("baseline") if isinstance(baseline_entry, Mapping) else None
        if not isinstance(bin_values, Mapping) or not isinstance(base, Mapping):
            output[metric] = []
            continue
        try:
            median, scale = float(base["median"]), float(base["robustScale"])
            baseline_version = base["baselineVersion"]
        except (KeyError, TypeError, ValueError, OverflowError):
            output[metric] = []
            continue
        if not math.isfinite(median) or not math.isfinite(scale) or scale <= 0:
            output[metric] = []
            continue
        clean_bins = {}
        for epoch, value in bin_values.items():
            if isinstance(epoch, bool) or isinstance(value, bool):
                continue
            try:
                timestamp, number = int(epoch), float(value)
            except (TypeError, ValueError, OverflowError):
                continue
            if timestamp != epoch or not math.isfinite(number):
                continue
            try:
                datetime.fromtimestamp(timestamp, timezone.utc)
            except (OverflowError, OSError, ValueError):
                continue
            clean_bins[timestamp] = number

        episodes, active, run = [], None, []
        recovery = 0
        cooldown_until = None
        previous_epoch = None
        for epoch in sorted(clean_bins):
            value = clean_bins[epoch]
            deviation = (value - median) / scale
            direction = "high" if deviation > 0 else "low"
            if previous_epoch is not None and epoch - previous_epoch != 300:
                run = []
                if active:
                    recovery = 0
            previous_epoch = epoch
            if cooldown_until is not None and epoch < cooldown_until:
                continue

            if active:
                active["lastObservedTime"] = _iso(epoch)
                active["observedValues"].append(value)
                active["deviationValues"].append(deviation)
                active["evidenceTimestamps"].append(_iso(epoch))
                if abs(deviation) >= start_deviation and direction == active["direction"]:
                    active["qualifyingBins"] += 1
                    active["anomalousValues"].append(value)
                    active["anomalyTimestamps"].append(_iso(epoch))
                    active["anomalousDeviations"].append(deviation)
                if abs(deviation) < resolve_deviation:
                    recovery += 1
                else:
                    recovery = 0
                if recovery >= resolve_bins:
                    active["state"] = "resolved"
                    active["resolvedAt"] = _iso(epoch)
                    episodes.append(active)
                    active, recovery = None, 0
                    cooldown_until = epoch + 300 * cooldown_bins
                continue

            if abs(deviation) >= start_deviation:
                if run and (epoch - run[-1][0] != 300 or
                            ("high" if run[-1][1] > 0 else "low") != direction):
                    run = []
                run.append((epoch, deviation, value))
                if len(run) >= start_bins:
                    qualifying = run[-start_bins:]
                    active = {"episodeId": f"{metric}:{direction}:{qualifying[0][0]}",
                              "metric": metric, "direction": direction,
                              "startTime": _iso(qualifying[0][0]), "openedAt": _iso(epoch),
                              "lastObservedTime": _iso(epoch), "state": "open",
                              "baselineValue": median,
                              "observedValues": [item[2] for item in qualifying],
                              "deviationValues": [item[1] for item in qualifying],
                              "qualifyingBins": len(qualifying),
                              "evidenceTimestamps": [_iso(item[0]) for item in qualifying],
                              "anomalousValues": [item[2] for item in qualifying],
                              "anomalyTimestamps": [_iso(item[0]) for item in qualifying],
                              "anomalousDeviations": [item[1] for item in qualifying],
                              "baselineVersion": baseline_version}
                    run = []
            else:
                run = []

        if active:
            episodes.append(active)
        output[metric] = episodes
    return output


def _iso(epoch):
    return datetime.fromtimestamp(epoch, timezone.utc).isoformat().replace("+00:00", "Z")
