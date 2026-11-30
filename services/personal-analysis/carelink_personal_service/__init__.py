"""CareLink personal-baseline analysis service (local pilot, Milestone 1).

Importing this package puts the pinned, vendored CareLink-ML-V2 modules on
``sys.path`` so that their original absolute imports (``from personal_quality
import ...``) resolve to the vendored copies, never to another checkout.
"""
from __future__ import annotations

import sys
from pathlib import Path

SERVICE_ROOT = Path(__file__).resolve().parents[1]
VENDOR_DIR = SERVICE_ROOT / "vendor" / "carelink_ml_v2"
SERVICE_NAME = "carelink-personal-analysis"
SERVICE_VERSION = "0.1.0-m1"
RESPONSE_CONTRACT = "carelink-personal-analysis-pilot-1"

if str(VENDOR_DIR) not in sys.path:
    sys.path.insert(0, str(VENDOR_DIR))
