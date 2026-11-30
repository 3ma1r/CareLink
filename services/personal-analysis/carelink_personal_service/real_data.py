"""Milestone 2 request handling: confirm scope, read the complete 36-day history at a fixed
cutoff, verify it against an independent count, then run the unchanged V2 policy."""
from __future__ import annotations

import hashlib
import json
import time
from datetime import datetime

from personal_quality import parse_timestamp  # noqa: E402  (vendored V2)

from .analysis import iso, run_v2, shape_response
from .coverage import coverage, history_span, utc_now_ms
from .settings import Settings
from .supabase_source import ReadWithheld, SupabaseReader, iso_ms


def _ms(start: float) -> int:
    return round((time.perf_counter() - start) * 1000)


def _rows_sha256(rows: list[dict]) -> str:
    return hashlib.sha256(json.dumps(rows, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def analyse_real(reader: SupabaseReader, settings: Settings, token: str, patient_id: str,
                 device_id: str, request_id: str, source: dict, now: datetime | None = None) -> dict:
    real = settings.real_data
    total = time.perf_counter()
    timing: dict[str, int] = {}

    started = time.perf_counter()
    reader.verify_user(token)
    access = reader.confirm_scope(token, patient_id, device_id)
    timing["accessMs"] = _ms(started)

    cutoff = now or utc_now_ms()  # fixed for every query in this request
    start = cutoff - history_span(settings)
    fetch = {"windowStart": iso_ms(start), "cutoff": iso_ms(cutoff), "orderBy": "measured_at.asc,id.asc",
             "snapshotRule": "measured_at in [windowStart, cutoff] and created_at <= cutoff"}

    started = time.perf_counter()
    independent = reader.count(token, device_id, start, cutoff)
    timing["countMs"] = _ms(started)
    fetch["independentCount"] = independent
    if independent > real.max_rows:
        raise ReadWithheld("too_many_rows", {**fetch, "maxRows": real.max_rows})

    started = time.perf_counter()
    rows, paging = reader.fetch_all(token, device_id, start, cutoff, real.page_size, real.max_rows)
    timing["fetchMs"] = _ms(started)
    ids = [row.get("id") for row in rows]
    unique = len(set(ids))
    outside = sum(1 for row in rows
                  if (ts := parse_timestamp(row.get("measured_at"))) is None or not start <= ts <= cutoff)
    fetch.update(paging)
    fetch.update({"rowsFetched": len(rows), "uniqueRows": unique, "rowsOutsideWindow": outside,
                  "rowsSha256": _rows_sha256(rows)})
    if unique != len(rows):
        raise ReadWithheld("duplicate_rows_across_pages", fetch)
    if outside:
        raise ReadWithheld("rows_outside_fixed_window", fetch)
    if unique != independent:
        raise ReadWithheld("incomplete_read", fetch)
    fetch["complete"] = True

    verification = {}
    if real.repeat_check:
        started = time.perf_counter()
        again, _ = reader.fetch_all(token, device_id, start, cutoff, real.page_size, real.max_rows)
        timing["repeatFetchMs"] = _ms(started)
        same_rows = _rows_sha256(again) == fetch["rowsSha256"]
        verification["sameCutoffRepeatRead"] = {"rowsIdentical": same_rows, "rows": len(again)}
        if not same_rows:
            raise ReadWithheld("unstable_read_at_fixed_cutoff", fetch)

    latest = reader.latest_measurement(token, device_id, cutoff)
    records = [{key: value for key, value in row.items() if key != "id"} for row in rows]

    started = time.perf_counter()
    dashboard = run_v2(records, cutoff, settings)
    timing["analysisMs"] = _ms(started)
    if real.repeat_check:
        repeat = run_v2(records, cutoff, settings)
        verification["sameCutoffRepeatAnalysis"] = {
            "resultIdentical": json.dumps(repeat, sort_keys=True) == json.dumps(dashboard, sort_keys=True)}

    run = {"mode": "real-data", "synthetic": False, "label": real.label, "cutoff": iso(cutoff),
           "latestMeasurementAt": latest, "visibleRecordCount": len(records)}
    body = shape_response(dashboard, request_id=request_id,
                          scope={"patientId": patient_id, "deviceId": device_id},
                          as_of=cutoff, settings=settings, run=run, source=source)
    body["access"] = access
    body["fetch"] = fetch
    body["coverage"] = coverage(records, cutoff, settings, dashboard)
    body["verification"] = verification
    timing["totalMs"] = _ms(total)
    body["timing"] = timing
    json.dumps(body, allow_nan=False)
    return body
