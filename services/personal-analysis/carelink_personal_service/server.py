"""Local pilot HTTP server (standard library only).

Routes (both modes)
  POST /v1/personal-analysis   app request: {"patientId", "deviceId"} -> analysis response
  GET  /healthz                liveness
  GET  /__info                 versions, source pin, settings (no secrets)
Synthetic-replay mode only (404 in real-data mode)
  GET  /__replay/info | /__replay/state | /__replay/evidence ; POST /__replay/state

Real-data mode requires the caregiver's Supabase session token as a Bearer token and reads
hosted Supabase with it (GET only). Control/info routes never send CORS headers, so a
browser page cannot call them. Request bodies, tokens and Supabase URLs are never logged.
"""
from __future__ import annotations

import hashlib
import json
import platform
import sys
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from importlib import metadata
from urllib.parse import parse_qs, urlsplit

from . import RESPONSE_CONTRACT, SERVICE_NAME, SERVICE_VERSION, VENDOR_DIR
from .analysis import effective_settings, run_v2, shape_response
from .settings import METRICS, Settings
from .supabase_source import UUID, AccessDenied, NotFound, ReadWithheld, SupabaseReader, UpstreamError, load_credentials

MAX_BODY_BYTES = 4096
ANALYSIS_PATH = "/v1/personal-analysis"
ALLOWED_BODY_FIELDS = {"patientId", "deviceId"}


def _vendor_fingerprint() -> dict:
    pin = json.loads((VENDOR_DIR / "SOURCE_PIN.json").read_text(encoding="utf-8"))
    live = {}
    for item in pin["files"]:
        path = VENDOR_DIR.parents[1] / item["vendoredAs"]
        live[item["path"]] = hashlib.sha256(path.read_bytes()).hexdigest()
    matches = all(live[item["path"]] == item["vendoredSha256"] for item in pin["files"])
    return {"pinId": pin["pinId"], "pinSha256": pin["pinSha256"], "patches": [p["id"] for p in pin["patches"]],
            "vendoredFilesMatchPin": matches, "liveSha256": live, "pin": pin}


class PilotServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, settings: Settings, *, quiet: bool = False, reader: SupabaseReader | None = None):
        self.settings = settings
        self.quiet = quiet
        self.replay = None
        self.reader = None
        if settings.mode == "synthetic-replay":
            # Synthetic fixtures live in the test path and are imported only in this mode.
            from tests.fixtures.replay import ReplaySource

            self.replay = ReplaySource(settings.default_scenario, settings.default_replay_time)
        elif settings.mode == "real-data":
            if reader is None:
                url, key = load_credentials(settings.real_data.supabase_env_file)
                reader = SupabaseReader(url, key, settings.real_data.timeout_seconds)
            self.reader = reader
        else:
            raise ValueError("unsupported mode")
        self.fingerprint = _vendor_fingerprint()
        if not self.fingerprint["vendoredFilesMatchPin"]:
            raise RuntimeError("vendored V2 files do not match SOURCE_PIN.json")
        super().__init__((settings.host, settings.port), Handler)

    def source_meta(self) -> dict:
        return {"vendorPinId": self.fingerprint["pinId"], "vendorPatches": self.fingerprint["patches"]}

    def info(self) -> dict:
        try:
            tzdata_version = metadata.version("tzdata")
        except metadata.PackageNotFoundError:
            tzdata_version = None
        body = {
            "service": SERVICE_NAME, "serviceVersion": SERVICE_VERSION,
            "responseContract": RESPONSE_CONTRACT,
            "python": sys.version.split()[0], "platform": platform.platform(terse=True),
            "tzdata": tzdata_version,
            "config": self.settings.public_config(),
            "settings": effective_settings(self.settings),
            "vendor": self.fingerprint,
        }
        if self.replay is not None:
            body.update({"syntheticLabel": self.settings.synthetic_label,
                         "scenarios": self.replay.scenarios(), "replayState": self.replay.state()})
        return body


class Handler(BaseHTTPRequestHandler):
    server: PilotServer
    server_version = f"CareLinkPersonalAnalysis/{SERVICE_VERSION}"
    sys_version = ""

    # --- logging: method, path and status only -----------------------------------
    def log_message(self, fmt, *args):  # noqa: D401 - BaseHTTPRequestHandler API
        return

    def log_request(self, code="-", size="-"):
        if not self.server.quiet:
            path = urlsplit(self.path).path
            sys.stderr.write(f"{self.log_date_time_string()} {self.command} {path} {code}\n")

    # --- helpers --------------------------------------------------------------------
    def _origin_headers(self) -> dict | None:
        origin = self.headers.get("Origin")
        if origin is None:
            return {}
        if origin not in self.server.settings.allowed_origins:
            return None
        return {"Access-Control-Allow-Origin": origin, "Vary": "Origin",
                "Access-Control-Allow-Headers": "authorization, content-type",
                "Access-Control-Allow-Methods": "POST, OPTIONS",
                "Access-Control-Expose-Headers": "X-Request-Id",
                "Access-Control-Max-Age": "600"}

    def _send(self, status: int, body: dict | None, headers: dict | None = None):
        payload = b"" if body is None else json.dumps(body, allow_nan=False, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        if body is not None:
            self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        if payload:
            self.wfile.write(payload)

    def _read_json(self) -> dict:
        if (self.headers.get("Content-Type") or "").split(";")[0].strip() != "application/json":
            raise _HttpError(415, "JSON required")
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            raise _HttpError(400, "Invalid request") from None
        if length > MAX_BODY_BYTES:
            raise _HttpError(413, "Request too large")
        try:
            body = json.loads(self.rfile.read(length) or b"{}")
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise _HttpError(400, "Invalid request") from None
        if not isinstance(body, dict):
            raise _HttpError(400, "Invalid request")
        return body

    def _replay_enabled(self) -> bool:
        return self.server.replay is not None

    # --- verbs ----------------------------------------------------------------------
    def do_OPTIONS(self):
        path = urlsplit(self.path).path
        cors = self._origin_headers()
        if path != ANALYSIS_PATH or not cors:
            self._send(403, {"error": "Not allowed"})
            return
        self._send(204, None, cors)

    def do_GET(self):
        url = urlsplit(self.path)
        if url.path == "/healthz":
            self._send(200, {"ok": True, "service": SERVICE_NAME, "mode": self.server.settings.mode})
        elif url.path == "/__info" and self.headers.get("Origin") is None:
            self._send(200, self.server.info())
        elif url.path.startswith("/__replay/") and not self._replay_enabled():
            self._send(404, {"error": "Not found"})
        elif url.path == "/__replay/info":
            self._send(200, self.server.info())
        elif url.path == "/__replay/state":
            self._send(200, self.server.replay.state())
        elif url.path == "/__replay/evidence":
            from .trace import trace

            metric = parse_qs(url.query).get("metric", ["heart_rate"])[0]
            if metric not in METRICS:
                self._send(400, {"error": "Unsupported metric"})
                return
            state, replay, records, hidden = self.server.replay.snapshot()
            self._send(200, {"label": self.server.settings.synthetic_label, "replay": state,
                             "visibleRecordCount": len(records), "hiddenFutureRecordCount": hidden,
                             "trace": trace(records, replay, self.server.settings, metric)})
        else:
            self._send(404, {"error": "Not found"})

    def do_POST(self):
        path = urlsplit(self.path).path
        try:
            if path == ANALYSIS_PATH:
                self._analysis()
            elif path == "/__replay/state" and self._replay_enabled():
                if self.headers.get("Origin") is not None:
                    raise _HttpError(403, "Not allowed")
                body = self._read_json()
                try:
                    self._send(200, self.server.replay.update(body))
                except ValueError as error:
                    raise _HttpError(400, str(error)) from None
            else:
                raise _HttpError(404, "Not found")
        except _HttpError as error:
            cors = self._origin_headers() if path == ANALYSIS_PATH else {}
            self._send(error.status, error.body, cors or {})

    def _analysis(self):
        cors = self._origin_headers()
        if cors is None:
            raise _HttpError(403, "Origin not allowed")
        body = self._read_json()
        if set(body) - ALLOWED_BODY_FIELDS:
            # No cutoff, scenario or clock override is accepted from a request.
            raise _HttpError(400, "Invalid request")
        patient_id, device_id = body.get("patientId"), body.get("deviceId")
        if not isinstance(patient_id, str) or not isinstance(device_id, str):
            raise _HttpError(400, "Invalid request")
        request_id = str(uuid.uuid4())
        if self.server.reader is not None:
            response = self._real(patient_id, device_id, request_id)
        else:
            response = self._synthetic(patient_id, device_id, request_id)
        self._send(200, response, {**cors, "X-Request-Id": request_id})

    def _real(self, patient_id: str, device_id: str, request_id: str) -> dict:
        from .real_data import analyse_real

        authorization = self.headers.get("Authorization") or ""
        token = authorization[7:].strip() if authorization.startswith("Bearer ") else ""
        if not token:
            raise _HttpError(401, "Sign-in required")
        if not UUID.match(patient_id) or not UUID.match(device_id):
            raise _HttpError(400, "Invalid request")
        try:
            return analyse_real(self.server.reader, self.server.settings, token, patient_id, device_id,
                                request_id, self.server.source_meta())
        except AccessDenied:
            raise _HttpError(401, "Sign-in required") from None
        except NotFound:
            raise _HttpError(404, "Not found") from None
        except ReadWithheld as withheld:
            raise _HttpError(409, "Analysis withheld",
                             {"reason": withheld.reason, "fetch": withheld.details, "requestId": request_id}) from None
        except UpstreamError as error:
            sys.stderr.write(f"upstream error: {error}\n")
            raise _HttpError(502, "Wearable readings could not be read") from None
        except Exception as error:  # noqa: BLE001 - never leak internals to the client
            sys.stderr.write(f"analysis failed: {type(error).__name__}\n")
            raise _HttpError(500, "Analysis failed") from None

    def _synthetic(self, patient_id: str, device_id: str, request_id: str) -> dict:
        settings = self.server.settings
        state, replay, records, hidden = self.server.replay.snapshot()
        if state["disabled"]:
            raise _HttpError(503, "Personal baseline analysis is disabled")
        # Synthetic stand-in for the ownership check: only the one synthetic pair exists.
        if patient_id != settings.synthetic_patient_id or device_id != settings.synthetic_device_id:
            raise _HttpError(404, "Not found")
        if state["delayMs"]:
            time.sleep(state["delayMs"] / 1000)
        run = {"mode": settings.mode, "synthetic": True, "label": settings.synthetic_label,
               "scenario": state["scenario"], "scenarioTitle": state["scenarioTitle"],
               "replayTime": state["replayTime"], "runRef": state["runRef"],
               "visibleRecordCount": len(records), "hiddenFutureRecordCount": hidden,
               "authorization": "not used in synthetic replay"}
        try:
            dashboard = run_v2(records, replay, settings)
            return shape_response(dashboard, request_id=request_id,
                                  scope={"patientId": patient_id, "deviceId": device_id},
                                  as_of=replay, settings=settings, run=run, source=self.server.source_meta())
        except Exception as error:  # noqa: BLE001 - never leak internals to the client
            sys.stderr.write(f"analysis failed: {type(error).__name__}\n")
            raise _HttpError(500, "Analysis failed") from None


class _HttpError(Exception):
    def __init__(self, status: int, message: str, extra: dict | None = None):
        super().__init__(message)
        self.status = status
        self.body = {"error": message, **(extra or {})}


def serve(settings: Settings) -> None:
    server = PilotServer(settings)
    label = settings.real_data.label if settings.real_data else settings.synthetic_label
    sys.stderr.write(
        f"{SERVICE_NAME} {SERVICE_VERSION} listening on http://{settings.host}:{server.server_port} "
        f"mode={settings.mode} pin={server.fingerprint['pinId']} label='{label}'\n")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
