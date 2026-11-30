"""Real-data mode against a fake PostgREST/Auth server (no hosted data is touched).

The fake serves V2's synthetic gap-and-recovery rows (SYNTHETIC TEST - NOT REAL PATIENT
DATA) so the real-data path can be checked against the Milestone 1 result."""
import base64
import io
import json
import threading
import urllib.error
import urllib.request
from contextlib import redirect_stderr
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qsl, urlsplit

import pytest

from carelink_personal_service.real_data import analyse_real
from carelink_personal_service.server import PilotServer
from carelink_personal_service.settings import load_settings
from carelink_personal_service.supabase_source import ReadWithheld, SupabaseReader, load_credentials
from tests.fixtures.scenarios import SCENARIOS

CONFIG = Path(__file__).resolve().parents[1] / "config" / "local-real-data.json"
SETTINGS = load_settings(CONFIG, port=0)
KEY = "sb_publishable_test_only"
TOKEN = "good-token"
PATIENT = "11111111-2222-4333-8444-555555555555"
DEVICE = "66666666-7777-4888-8999-aaaaaaaaaaaa"
OTHER = "99999999-9999-4999-8999-999999999999"
NOW = datetime(2030, 4, 30, 11, 45, tzinfo=timezone.utc)
ORIGIN = "http://localhost:3000"


def fixture_rows():
    rows = []
    for index, record in enumerate(SCENARIOS["gap_recovery"].records, start=1):
        rows.append({"id": index, "device_id": DEVICE, "created_at": record["measured_at"],
                     **{key: record.get(key) for key in (
                         "measured_at", "heart_rate", "spo2", "sensor_temperature", "movement", "quality",
                         "heart_rate_quality", "spo2_quality", "temperature_quality")}})
    return rows


def ts(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


class FakeSupabase(ThreadingHTTPServer):
    def __init__(self, rows, *, cap=None, drop_rows=False):
        self.rows, self.cap, self.drop_rows, self.methods = rows, cap, drop_rows, []
        super().__init__(("127.0.0.1", 0), FakeHandler)


class FakeHandler(BaseHTTPRequestHandler):
    server: FakeSupabase

    def log_message(self, *args):
        return

    def _json(self, status, body, headers=None):
        payload = json.dumps(body).encode()
        self.send_response(status)
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_POST(self):
        self.server.methods.append("POST")
        self._json(405, {})

    def do_GET(self):
        self.server.methods.append("GET")
        url = urlsplit(self.path)
        query = parse_qsl(url.query)
        params = dict(query)
        if self.headers.get("apikey") != KEY or self.headers.get("Authorization") != f"Bearer {TOKEN}":
            return self._json(401, {"message": "JWT invalid"})
        if url.path == "/auth/v1/user":
            return self._json(200, {"id": "caregiver"})
        if url.path == "/rest/v1/patients":
            return self._json(200, [{"id": PATIENT}])
        if url.path == "/rest/v1/devices":
            ok = params.get("id") == f"eq.{DEVICE}" and params.get("paired_patient_id") == f"eq.{PATIENT}"
            return self._json(200, [{"id": DEVICE, "paired_patient_id": PATIENT}] if ok else [])
        if url.path != "/rest/v1/device_measurements":
            return self._json(404, {})
        rows = list(self.server.rows)
        for key, value in query:
            op, _, arg = value.partition(".")
            if key == "device_id":
                rows = [r for r in rows if r["device_id"] == arg]
            elif key in ("measured_at", "created_at"):
                bound = ts(arg)
                rows = [r for r in rows if (ts(r[key]) >= bound if op == "gte" else ts(r[key]) <= bound)]
        descending = "desc" in params.get("order", "")
        rows.sort(key=lambda r: (ts(r["measured_at"]), r["id"]), reverse=descending)
        total = len(rows)
        offset = int(params.get("offset", 0))
        limit = int(params.get("limit", total or 1))
        if self.server.cap:
            limit = min(limit, self.server.cap)
        page = rows[offset:offset + limit]
        if self.server.drop_rows and offset > 0 and page:
            page = page[:-1]  # silently loses a row per later page
        fields = params.get("select", "*").split(",")
        body = [{field: row[field] for field in fields} for row in page]
        headers = {}
        if self.headers.get("Prefer") == "count=exact":
            headers["Content-Range"] = f"{offset}-{offset + len(body) - 1}/{total}" if body else f"*/{total}"
        return self._json(200, body, headers)


@pytest.fixture()
def fake():
    servers = []

    def start(**kwargs):
        server = FakeSupabase(fixture_rows(), **kwargs)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        servers.append(server)
        return server, SupabaseReader(f"http://127.0.0.1:{server.server_port}", KEY, 5)

    yield start
    for server in servers:
        server.shutdown()
        server.server_close()


def run(reader, **kwargs):
    return analyse_real(reader, SETTINGS, kwargs.get("token", TOKEN), PATIENT, DEVICE, "req", {}, now=NOW)


def test_complete_paged_read_with_server_cap_reproduces_the_milestone_1_episode(fake):
    server, reader = fake(cap=50)  # server returns at most 50 rows although 1000 are requested
    body = run(reader)
    fetch = body["fetch"]
    assert fetch["complete"] and fetch["rowsFetched"] == fetch["uniqueRows"] == fetch["independentCount"] == 168
    assert fetch["serverPageCapObserved"] and fetch["largestPageReturned"] == 50 and fetch["pages"] == 5
    assert fetch["cutoff"] == "2030-04-30T11:45:00.000Z" and fetch["windowStart"] == "2030-03-25T11:45:00.000Z"
    assert body["findings"][0]["id"] == "heart_rate:high:1903777200" and body["findings"][0]["state"] == "resolved"
    assert body["run"] == {"mode": "real-data", "synthetic": False,
                           "label": "Recorded wearable readings analysed locally",
                           "cutoff": "2030-04-30T11:45:00Z", "latestMeasurementAt": "2030-04-30T11:45:00Z",
                           "visibleRecordCount": 168}
    assert body["verification"] == {"sameCutoffRepeatRead": {"rowsIdentical": True, "rows": 168},
                                    "sameCutoffRepeatAnalysis": {"resultIdentical": True}}
    hr = body["coverage"]["metrics"]["heart_rate"]
    assert (hr["eligibleBaselineBins"], hr["distinctEligibleDays"], hr["recentEligibleBins"]) == (160, 8, 8)
    assert hr["readings36d"] == {"good": 168, "unstable": 0, "missingInvalid": 0}
    assert hr["appStatus"] == "ready" and hr["recentEvidence"] == "fresh"
    assert set(server.methods) == {"GET"}
    assert {"accessMs", "countMs", "fetchMs", "repeatFetchMs", "analysisMs", "totalMs"} <= set(body["timing"])


def test_incomplete_read_is_withheld(fake):
    _, reader = fake(cap=50, drop_rows=True)
    with pytest.raises(ReadWithheld) as caught:
        run(reader)
    assert caught.value.reason == "incomplete_read"
    assert caught.value.details["uniqueRows"] < caught.value.details["independentCount"] == 168


def test_too_many_rows_is_withheld_before_paging(fake, monkeypatch):
    _, reader = fake()
    small = SETTINGS.real_data.__class__(**{**SETTINGS.real_data.__dict__, "max_rows": 100})
    with pytest.raises(ReadWithheld) as caught:
        analyse_real(reader, SETTINGS.__class__(**{**SETTINGS.__dict__, "real_data": small}),
                     TOKEN, PATIENT, DEVICE, "req", {}, now=NOW)
    assert caught.value.reason == "too_many_rows"


def test_stale_and_learning_are_distinguished_in_coverage(fake):
    _, reader = fake()
    later = datetime(2030, 5, 3, 12, 0, tzinfo=timezone.utc)  # watch silent for ~3 days
    body = analyse_real(reader, SETTINGS, TOKEN, PATIENT, DEVICE, "req", {}, now=later)
    hr = body["coverage"]["metrics"]["heart_rate"]
    assert hr["appStatus"] == "stale" and hr["recentEvidence"].startswith("stale")
    assert hr["baselineStatus"] == "ready"
    much_later = datetime(2030, 5, 20, 12, 0, tzinfo=timezone.utc)  # baseline days now outside the fit window
    body = analyse_real(reader, SETTINGS, TOKEN, PATIENT, DEVICE, "req", {}, now=much_later)
    hr = body["coverage"]["metrics"]["heart_rate"]
    assert hr["recentEvidence"].startswith("no eligible reading in the 7-day analysis window")
    assert hr["baselineHistory"].startswith("insufficient baseline history")


def test_credentials_refuse_privileged_keys(tmp_path):
    def env(key):
        path = tmp_path / ".env"
        path.write_text(f"VITE_SUPABASE_URL=https://example.invalid\nVITE_SUPABASE_PUBLISHABLE_KEY={key}\n")
        return str(path)

    assert load_credentials(env("sb_publishable_abc"))[1] == "sb_publishable_abc"
    with pytest.raises(ValueError):
        load_credentials(env("sb_secret_abc"))
    payload = base64.urlsafe_b64encode(json.dumps({"role": "service_role"}).encode()).decode().rstrip("=")
    with pytest.raises(ValueError):
        load_credentials(env(f"eyJhbGciOiJIUzI1NiJ9.{payload}.sig"))


@pytest.fixture()
def real_server(fake):
    supabase, reader = fake()
    server = PilotServer(SETTINGS, reader=reader)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_port}", supabase
    server.shutdown()
    server.server_close()


def post(base, path, body, token=None, origin=ORIGIN):
    headers = {"Content-Type": "application/json"}
    if origin:
        headers["Origin"] = origin
    if token:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(base + path, data=json.dumps(body).encode(), method="POST", headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            return response.status, json.loads(response.read())
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read() or b"null")


def test_real_mode_http_access_rules(real_server):
    base, supabase = real_server
    scope = {"patientId": PATIENT, "deviceId": DEVICE}
    assert post(base, "/v1/personal-analysis", scope)[0] == 401  # signed out
    assert post(base, "/v1/personal-analysis", scope, token="not-a-session")[0] == 401
    assert post(base, "/v1/personal-analysis", {**scope, "deviceId": OTHER}, token=TOKEN)[0] == 404
    assert post(base, "/v1/personal-analysis", {**scope, "asOf": "2030-01-01T00:00:00Z"}, token=TOKEN)[0] == 400
    assert post(base, "/__replay/state", {"scenario": "gap_recovery"}, origin=None)[0] == 404
    with pytest.raises(urllib.error.HTTPError) as caught:
        urllib.request.urlopen(base + "/__replay/state", timeout=5)
    assert caught.value.code == 404
    buffer = io.StringIO()
    with redirect_stderr(buffer):
        status, body = post(base, "/v1/personal-analysis", scope, token=TOKEN)
    assert status == 200 and body["run"]["mode"] == "real-data" and body["fetch"]["complete"]
    assert TOKEN not in buffer.getvalue() and PATIENT not in buffer.getvalue()
    assert set(supabase.methods) == {"GET"}


def test_info_hides_supabase_url_and_key(real_server):
    base, _ = real_server
    with urllib.request.urlopen(base + "/__info", timeout=5) as response:
        text = response.read().decode()
    assert KEY not in text and "127.0.0.1:" + "" in text  # bind address only
    assert json.loads(text)["config"]["realData"]["syntheticFixturesAndReplayClock"] == "disabled"
