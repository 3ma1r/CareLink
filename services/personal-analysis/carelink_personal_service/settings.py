"""Run configuration for the local pilot.

Modes
  synthetic-replay  Milestone 1: V2's eight-day fixture behind a replay clock.
  real-data         Milestone 2: hosted Supabase, read-only, as the signed-in caregiver.
Both modes bind to loopback only and are never deployed.
"""
from __future__ import annotations

import hashlib
import ipaddress
import json
from dataclasses import dataclass
from pathlib import Path

SUPPORTED_MODES = ("synthetic-replay", "real-data")
METRICS = ("heart_rate", "spo2", "temperature")


@dataclass(frozen=True)
class RealDataSettings:
    supabase_env_file: str
    page_size: int
    max_rows: int
    timeout_seconds: float
    repeat_check: bool
    label: str


@dataclass(frozen=True)
class Settings:
    config_version: str
    mode: str
    host: str
    port: int
    allowed_origins: tuple[str, ...]
    analysis_window_days: int
    display_range_days: int
    freshness_hours: dict
    synthetic_label: str
    synthetic_patient_id: str
    synthetic_device_id: str
    default_scenario: str
    default_replay_time: str
    config_path: str
    config_sha256: str
    real_data: RealDataSettings | None = None

    def public_config(self) -> dict:
        """Configuration as recorded in responses and evidence. Holds no URL, key or token."""
        config = {
            "configVersion": self.config_version,
            "configFile": Path(self.config_path).name,
            "configSha256": self.config_sha256,
            "mode": self.mode,
            "bind": f"{self.host}:{self.port}",
            "allowedOrigins": list(self.allowed_origins),
            "analysisWindowDays": self.analysis_window_days,
            "displayRangeDays": self.display_range_days,
            "freshnessHours": dict(self.freshness_hours),
        }
        if self.real_data:
            config["realData"] = {
                "supabaseProject": "configured from the app's .env (URL and publishable key not recorded)",
                "pageSize": self.real_data.page_size,
                "maxRows": self.real_data.max_rows,
                "timeoutSeconds": self.real_data.timeout_seconds,
                "repeatCheck": self.real_data.repeat_check,
                "label": self.real_data.label,
                "syntheticFixturesAndReplayClock": "disabled",
            }
        return config


def _loopback(host: str) -> bool:
    if host == "localhost":
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def _positive_int(value, name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or value <= 0:
        raise ValueError(f"{name} must be a positive integer")
    return value


def load_settings(path: str | Path, *, port: int | None = None) -> Settings:
    path = Path(path).resolve()
    raw_bytes = path.read_bytes()
    raw = json.loads(raw_bytes)
    mode = raw.get("mode")
    if mode not in SUPPORTED_MODES:
        raise ValueError(f"mode must be one of {SUPPORTED_MODES}")
    host = raw.get("host", "127.0.0.1")
    if not _loopback(host):
        raise ValueError("the local pilot may only bind to a loopback address")
    analysis = raw["analysis"]
    window = analysis["analysisWindowDays"]
    if window != 7:
        raise ValueError("the pilot pins the V2 analysis window to 7 days")
    freshness = analysis["freshnessHours"]
    if set(freshness) != set(METRICS) or any(
        isinstance(value, bool) or not isinstance(value, (int, float)) or value <= 0
        for value in freshness.values()
    ):
        raise ValueError("freshnessHours must give a positive number for each vital metric")
    origins = tuple(raw.get("allowedOrigins", ()))
    if any(not isinstance(origin, str) or origin.endswith("/") for origin in origins):
        raise ValueError("allowedOrigins must be exact origins without a trailing slash")

    synthetic = raw.get("syntheticReplay") if mode == "synthetic-replay" else None
    if mode == "synthetic-replay" and not synthetic:
        raise ValueError("synthetic-replay mode needs a syntheticReplay section")
    real = None
    if mode == "real-data":
        if "syntheticReplay" in raw:
            raise ValueError("real-data mode must not carry synthetic replay settings")
        section = raw["realData"]
        env_file = (path.parent / section["supabaseEnvFile"]).resolve()
        timeout = section.get("timeoutSeconds", 15)
        if isinstance(timeout, bool) or not isinstance(timeout, (int, float)) or not 0 < timeout <= 60:
            raise ValueError("timeoutSeconds must be between 0 and 60")
        real = RealDataSettings(
            supabase_env_file=str(env_file),
            page_size=_positive_int(section.get("pageSize", 1000), "pageSize"),
            max_rows=_positive_int(section.get("maxRows", 80_000), "maxRows"),
            timeout_seconds=float(timeout),
            repeat_check=bool(section.get("repeatCheck", False)),
            label=section["label"],
        )
    return Settings(
        config_version=raw["configVersion"],
        mode=mode,
        host=host,
        port=raw.get("port", 8787) if port is None else port,
        allowed_origins=origins,
        analysis_window_days=window,
        display_range_days=analysis.get("displayRangeDays", 7),
        freshness_hours={metric: float(freshness[metric]) for metric in METRICS},
        synthetic_label=synthetic["label"] if synthetic else "",
        synthetic_patient_id=synthetic["patientId"] if synthetic else "",
        synthetic_device_id=synthetic["deviceId"] if synthetic else "",
        default_scenario=synthetic["defaultScenario"] if synthetic else "",
        default_replay_time=synthetic["defaultReplayTime"] if synthetic else "",
        config_path=str(path),
        config_sha256=hashlib.sha256(raw_bytes).hexdigest(),
        real_data=real,
    )
