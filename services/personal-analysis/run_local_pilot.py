"""Start the CareLink personal-baseline local pilot (synthetic replay only).

    python run_local_pilot.py                       # uses config/local-pilot.json
    python run_local_pilot.py --config other.json --port 8787
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from carelink_personal_service.server import serve  # noqa: E402
from carelink_personal_service.settings import load_settings  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--config", default=str(ROOT / "config" / "local-pilot.json"))
    parser.add_argument("--port", type=int, default=None)
    args = parser.parse_args()
    serve(load_settings(args.config, port=args.port))


if __name__ == "__main__":
    main()
