"""Drive the local pilot's replay clock from a terminal (synthetic replay only).

    python replay.py scenarios                         # list scenarios and suggested times
    python replay.py set gap_recovery 2030-04-30T11:10:00Z [--run-ref DEMO-1]
    python replay.py state
    python replay.py disable | enable                  # service-side off switch (returns 503)

After each `set`, press Generate AI Analysis in the app to analyse the readings that
were available at that replay instant.
"""
from __future__ import annotations

import argparse
import json
import urllib.request

SERVICE = "http://127.0.0.1:8787"


def call(method: str, path: str, body: dict | None = None) -> dict:
    data = None if body is None else json.dumps(body).encode("utf-8")
    request = urllib.request.Request(SERVICE + path, data=data, method=method,
                                     headers={"Content-Type": "application/json"} if data else {})
    with urllib.request.urlopen(request, timeout=10) as response:
        return json.loads(response.read())


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("scenarios")
    sub.add_parser("state")
    sub.add_parser("disable")
    sub.add_parser("enable")
    setter = sub.add_parser("set")
    setter.add_argument("scenario")
    setter.add_argument("replay_time")
    setter.add_argument("--run-ref", default=None)
    args = parser.parse_args()
    if args.command == "scenarios":
        for item in call("GET", "/__replay/info")["scenarios"]:
            print(f"{item['name']:<30} {item['title']}\n{'':<30} times: {', '.join(item['replayTimes'])}")
    elif args.command == "state":
        print(json.dumps(call("GET", "/__replay/state"), indent=2))
    elif args.command in ("disable", "enable"):
        print(json.dumps(call("POST", "/__replay/state", {"disabled": args.command == "disable"}), indent=2))
    else:
        body = {"scenario": args.scenario, "replayTime": args.replay_time}
        if args.run_ref:
            body["runRef"] = args.run_ref
        print(json.dumps(call("POST", "/__replay/state", body), indent=2))


if __name__ == "__main__":
    main()
