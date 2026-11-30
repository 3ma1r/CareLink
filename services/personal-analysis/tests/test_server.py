"""HTTP behaviour of the local pilot (SYNTHETIC TEST - NOT REAL PATIENT DATA)."""
import io
import json
import threading
import urllib.error
import urllib.request
from contextlib import redirect_stderr
from pathlib import Path

import pytest

from carelink_personal_service.server import PilotServer
from carelink_personal_service.settings import load_settings

CONFIG = Path(__file__).resolve().parents[1] / "config" / "local-pilot.json"
SCOPE = {"patientId": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "deviceId": "dddddddd-dddd-4ddd-8ddd-dddddddddddd"}
ORIGIN = "http://127.0.0.1:4174"


@pytest.fixture()
def server():
    instance = PilotServer(load_settings(CONFIG, port=0))
    thread = threading.Thread(target=instance.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{instance.server_port}", instance
    instance.shutdown()
    instance.server_close()


def call(base, method, path, body=None, headers=None):
    data = None if body is None else (body if isinstance(body, bytes) else json.dumps(body).encode())
    request = urllib.request.Request(base + path, data=data, method=method, headers=headers or {})
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            raw = response.read()
            return response.status, dict(response.headers), json.loads(raw) if raw else None
    except urllib.error.HTTPError as error:
        raw = error.read()
        return error.code, dict(error.headers), json.loads(raw) if raw else None


def analyse(base, origin=ORIGIN, body=SCOPE):
    return call(base, "POST", "/v1/personal-analysis", body,
                {"Content-Type": "application/json", "Origin": origin, "Authorization": "Bearer secret-token"})


def test_analysis_request_returns_synthetic_labelled_result_with_cors(server):
    base, _ = server
    call(base, "POST", "/__replay/state", {"scenario": "gap_recovery", "replayTime": "2030-04-30T11:10:00Z",
                                           "runRef": "pytest-1"}, {"Content-Type": "application/json"})
    status, headers, body = analyse(base)
    assert status == 200
    assert headers["Access-Control-Allow-Origin"] == ORIGIN and headers["Cache-Control"] == "no-store"
    assert body["run"]["synthetic"] is True and body["run"]["label"] == "SYNTHETIC TEST - NOT REAL PATIENT DATA"
    assert body["run"]["runRef"] == "pytest-1" and body["requestId"] == headers["X-Request-Id"]
    assert body["findings"][0]["id"] == "heart_rate:high:1903777200" and body["findings"][0]["state"] == "open"
    assert body["source"]["vendorPinId"] == "v2-src-6f3dc3a70bcd" and body["source"]["vendorPatches"] == ["0001"]


def test_disallowed_origin_and_unknown_scope_are_refused(server):
    base, _ = server
    assert analyse(base, origin="https://evil.example")[0] == 403
    status, _, body = analyse(base, body={**SCOPE, "deviceId": "dddddddd-0000-4ddd-8ddd-dddddddddddd"})
    assert status == 404 and body == {"error": "Not found"}


def test_preflight_allows_the_app_origin_but_never_the_replay_controls(server):
    base, _ = server
    status, headers, _ = call(base, "OPTIONS", "/v1/personal-analysis", headers={
        "Origin": ORIGIN, "Access-Control-Request-Method": "POST"})
    assert status == 204 and headers["Access-Control-Allow-Origin"] == ORIGIN
    assert call(base, "OPTIONS", "/__replay/state", headers={"Origin": ORIGIN})[0] == 403
    assert call(base, "POST", "/__replay/state", {"disabled": True},
                {"Content-Type": "application/json", "Origin": ORIGIN})[0] == 403


def test_request_validation(server):
    base, _ = server
    assert call(base, "POST", "/v1/personal-analysis", b"x", {"Content-Type": "text/plain"})[0] == 415
    assert call(base, "POST", "/v1/personal-analysis", b"{" + b" " * 5000 + b"}",
                {"Content-Type": "application/json"})[0] == 413
    assert call(base, "POST", "/v1/personal-analysis", [1], {"Content-Type": "application/json"})[0] == 400


def test_service_side_off_switch_returns_503(server):
    base, _ = server
    call(base, "POST", "/__replay/state", {"disabled": True}, {"Content-Type": "application/json"})
    status, headers, body = analyse(base)
    assert status == 503 and headers["Access-Control-Allow-Origin"] == ORIGIN
    call(base, "POST", "/__replay/state", {"disabled": False}, {"Content-Type": "application/json"})
    assert analyse(base)[0] == 200


def test_repeated_request_same_replay_time_same_episode_and_result(server):
    base, _ = server
    call(base, "POST", "/__replay/state", {"scenario": "gap_recovery", "replayTime": "2030-04-30T11:30:00Z"},
         {"Content-Type": "application/json"})
    first, second = analyse(base)[2], analyse(base)[2]
    assert first["requestId"] != second["requestId"]
    first.pop("requestId"), second.pop("requestId")
    assert first == second and first["findings"][0]["id"] == "heart_rate:high:1903777200"


def test_logs_contain_neither_bodies_nor_tokens(server):
    base, instance = server
    buffer = io.StringIO()
    with redirect_stderr(buffer):
        analyse(base)
    log = buffer.getvalue()
    assert "/v1/personal-analysis" in log
    assert "secret-token" not in log and SCOPE["patientId"] not in log


def test_evidence_and_info_endpoints(server):
    base, _ = server
    status, _, info = call(base, "GET", "/__replay/info")
    assert status == 200 and info["vendor"]["vendoredFilesMatchPin"] is True
    assert info["config"]["freshnessHours"] == {"heart_rate": 1.0, "spo2": 1.0, "temperature": 1.0}
    status, _, evidence = call(base, "GET", "/__replay/evidence?metric=heart_rate")
    assert status == 200 and evidence["label"].startswith("SYNTHETIC TEST")
    assert evidence["trace"]["baselines"]["heart_rate"]["status"] == "ready"


def test_non_loopback_and_database_modes_are_rejected(tmp_path):
    raw = json.loads(CONFIG.read_text(encoding="utf-8"))
    for change in ({"host": "0.0.0.0"}, {"mode": "supabase"}):
        path = tmp_path / "bad.json"
        path.write_text(json.dumps({**raw, **change}), encoding="utf-8")
        with pytest.raises(ValueError):
            load_settings(path)
