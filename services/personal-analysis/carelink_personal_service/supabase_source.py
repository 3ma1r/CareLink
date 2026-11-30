"""Read-only access to hosted Supabase as the signed-in caregiver (Milestone 2).

Every request carries the project's publishable key plus the caregiver's own session
token, so Supabase row-level security decides what is visible. Only GET requests are
made. Secret or service-role keys are refused. Neither the project URL, the key nor the
token is ever logged or returned.
"""
from __future__ import annotations

import base64
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

FIELDS = ("id", "measured_at", "heart_rate", "spo2", "sensor_temperature", "movement",
          "quality", "heart_rate_quality", "spo2_quality", "temperature_quality")
UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.IGNORECASE)


class AccessDenied(Exception):
    """No valid caregiver session (HTTP 401)."""


class NotFound(Exception):
    """Patient or device is not visible to this caregiver (HTTP 404)."""


class UpstreamError(Exception):
    """Supabase could not be reached or answered unexpectedly (HTTP 502)."""


class ReadWithheld(Exception):
    """The complete history could not be proven, so no analysis is returned (HTTP 409)."""

    def __init__(self, reason: str, details: dict):
        super().__init__(reason)
        self.reason = reason
        self.details = details


def iso_ms(value: datetime) -> str:
    return value.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _jwt_role(token: str) -> str | None:
    try:
        payload = token.split(".")[1]
        payload += "=" * (-len(payload) % 4)
        return json.loads(base64.urlsafe_b64decode(payload)).get("role")
    except (IndexError, ValueError, json.JSONDecodeError):
        return None


def load_credentials(env_file: str) -> tuple[str, str]:
    """Return (project URL, publishable key) from the app's .env without echoing them."""
    values: dict[str, str] = {}
    path = Path(env_file)
    if path.exists():
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            values[key.strip()] = value.strip().strip('"').strip("'")
    url = os.environ.get("CARELINK_SUPABASE_URL") or values.get("VITE_SUPABASE_URL", "")
    key = os.environ.get("CARELINK_SUPABASE_PUBLISHABLE_KEY") or values.get("VITE_SUPABASE_PUBLISHABLE_KEY", "")
    if not url.startswith("https://") or not key:
        raise ValueError("Supabase URL or publishable key is missing from the app's .env")
    if key.startswith("sb_secret_") or _jwt_role(key) == "service_role":
        raise ValueError("refusing a secret/service-role key: the pilot reads only as the caregiver")
    if not (key.startswith("sb_publishable_") or _jwt_role(key) == "anon"):
        raise ValueError("expected a publishable (or legacy anon) key")
    return url.rstrip("/"), key


class SupabaseReader:
    def __init__(self, url: str, key: str, timeout: float):
        self._url = url
        self._key = key
        self._timeout = timeout

    def _get(self, path: str, token: str, params: list[tuple[str, str]] | None = None,
             headers: dict | None = None):
        query = f"?{urllib.parse.urlencode(params)}" if params else ""
        request = urllib.request.Request(
            f"{self._url}{path}{query}", method="GET",
            headers={"apikey": self._key, "Authorization": f"Bearer {token}",
                     "Accept": "application/json", **(headers or {})})
        try:
            with urllib.request.urlopen(request, timeout=self._timeout) as response:
                body = response.read()
                return ({key.lower(): value for key, value in response.headers.items()},
                        json.loads(body) if body else None)
        except urllib.error.HTTPError as error:
            if error.code in (401, 403):
                raise AccessDenied() from None
            raise UpstreamError(f"HTTP {error.code}") from None
        except (urllib.error.URLError, TimeoutError, OSError):
            raise UpstreamError("network") from None

    # --- access -----------------------------------------------------------------------
    def verify_user(self, token: str) -> None:
        _, user = self._get("/auth/v1/user", token)
        if not isinstance(user, dict) or not user.get("id"):
            raise AccessDenied()

    def confirm_scope(self, token: str, patient_id: str, device_id: str) -> dict:
        _, patients = self._get("/rest/v1/patients", token, [("select", "id")])
        visible = [row.get("id") for row in patients or []]
        if patient_id not in visible:
            raise NotFound()
        _, devices = self._get("/rest/v1/devices", token, [
            ("select", "id,paired_patient_id"), ("id", f"eq.{device_id}"),
            ("paired_patient_id", f"eq.{patient_id}")])
        if not isinstance(devices, list) or len(devices) != 1:
            raise NotFound()
        return {"patientConfirmed": True, "deviceConfirmed": True,
                "patientsVisibleToCaregiver": len(visible),
                "method": "patients and devices read with the caregiver's own session (row-level security)"}

    # --- readings ---------------------------------------------------------------------
    @staticmethod
    def _filters(device_id: str, start: datetime, cutoff: datetime) -> list[tuple[str, str]]:
        # Fixed snapshot: measured in [start, cutoff] and already stored at the cutoff, so a
        # reading arriving while pages are read cannot shift the pagination.
        return [("device_id", f"eq.{device_id}"),
                ("measured_at", f"gte.{iso_ms(start)}"),
                ("measured_at", f"lte.{iso_ms(cutoff)}"),
                ("created_at", f"lte.{iso_ms(cutoff)}")]

    def count(self, token: str, device_id: str, start: datetime, cutoff: datetime) -> int:
        headers, _ = self._get("/rest/v1/device_measurements", token,
                               [("select", "id"), *self._filters(device_id, start, cutoff), ("limit", "1")],
                               {"Prefer": "count=exact"})
        content_range = headers.get("content-range", "")
        try:
            return int(content_range.rsplit("/", 1)[1])
        except (IndexError, ValueError):
            raise UpstreamError("count unavailable") from None

    def fetch_all(self, token: str, device_id: str, start: datetime, cutoff: datetime,
                  page_size: int, max_rows: int) -> tuple[list[dict], dict]:
        rows: list[dict] = []
        pages = largest = 0
        while True:
            params = [("select", ",".join(FIELDS)), *self._filters(device_id, start, cutoff),
                      ("order", "measured_at.asc,id.asc"), ("limit", str(page_size)),
                      ("offset", str(len(rows)))]
            _, page = self._get("/rest/v1/device_measurements", token, params)
            if not isinstance(page, list):
                raise UpstreamError("unexpected page")
            pages += 1
            largest = max(largest, len(page))
            if not page:
                break
            rows.extend(page)
            if len(rows) > max_rows:
                raise ReadWithheld("too_many_rows", {"rowsFetched": len(rows), "maxRows": max_rows})
        return rows, {"pages": pages, "pageSizeRequested": page_size, "largestPageReturned": largest,
                      "serverPageCapObserved": largest < page_size and pages > 2}

    def latest_measurement(self, token: str, device_id: str, cutoff: datetime) -> str | None:
        _, rows = self._get("/rest/v1/device_measurements", token, [
            ("select", "measured_at"), ("device_id", f"eq.{device_id}"),
            ("measured_at", f"lte.{iso_ms(cutoff)}"), ("created_at", f"lte.{iso_ms(cutoff)}"),
            ("order", "measured_at.desc,id.desc"), ("limit", "1")])
        return rows[0]["measured_at"] if rows else None
