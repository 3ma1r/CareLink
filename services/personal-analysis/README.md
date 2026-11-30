# CareLink personal-baseline analysis - local pilot (Milestone 1)

**Scope: local synthetic replay only. SYNTHETIC TEST - NOT REAL PATIENT DATA.**
This service runs CareLink-ML-V2's personal-baseline analysis behind the existing
**Generate AI Analysis** button. In Milestone 1 it reads only V2's eight-day synthetic
fixture. It has no database mode, holds no credentials, refuses to bind to a
non-loopback address, and is not deployed anywhere. The Supabase/RLS data path
(Milestone 2) and hosting (Milestone 3) are not implemented.

## Layout

| Path | What it is |
|---|---|
| `vendor/carelink_ml_v2/` | The six `personal_*` modules copied from the teammate's folder, pinned by SHA-256 (`SOURCE_PIN.json`, pin `v2-src-6f3dc3a70bcd`). One additive patch: `PATCHES.md`, `patches/0001-dashboard-finding-lifecycle.patch`. |
| `carelink_personal_service/` | Thin HTTP layer (`server.py`), V2 wrapper and response shaping (`analysis.py`), evidence trace (`trace.py`), settings loader. Adds no statistics. |
| `config/local-pilot.json` | Run configuration. Freshness limit **1 hour** per vital (the only change from V2 defaults); 7-day analysis window; allowed app origins. |
| `tests/fixtures/` | Synthetic data only: V2's unmodified `experiment.py` plus nine replay scenarios (`scenarios.py`) and the replay clock (`replay.py`). Imported only in synthetic-replay mode. |
| `tests/` | Pin/patch checks, scenario expectations, HTTP behaviour. |
| `run_local_pilot.py` / `replay.py` | Start the service / move the replay clock from a terminal. |

## Setup (once)

```powershell
cd services\personal-analysis
py -3.13 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt   # tzdata (+ pytest for tests)
```

`tzdata` is required on Windows: V2's dashboard adapter always constructs a `ZoneInfo`,
and Windows Python has no bundled time-zone database.

## Local demo

Three terminals. The frontend runs in CareLink's **test mode** (fixed test user,
patient and device; sample charts), which is what lets the synthetic patient's request
pass the service's scope check without touching Supabase.

```powershell
# A - service (from services\personal-analysis)
.\.venv\Scripts\python.exe -B run_local_pilot.py

# B - app with the pilot enabled (from the repository root)
$env:VITE_PERSONAL_ANALYSIS_URL = 'http://127.0.0.1:8787'
npm run dev -- --mode test          # then open http://localhost:3000

# C - replay clock (from services\personal-analysis)
.\.venv\Scripts\python.exe replay.py set gap_recovery 2030-04-30T11:10:00Z
```

On the Dashboard, scroll to **CareLink AI Insights** and press **Generate AI Analysis**.
Then step the clock in terminal C and press the button again after each step:

| Replay time (UTC) | GST | Expected on screen |
|---|---|---|
| `2030-04-30T11:05:00Z` | 15:05 | No finding (two elevated bins only) |
| `2030-04-30T11:10:00Z` | 15:10 | **Current** finding `heart_rate:high:1903777200`; opened 15:10, last evidence 15:10 |
| `2030-04-30T11:20:00Z` | 15:20 | Still current; last evidence 15:10 (bins 15:15 and 15:20 missing - not recovery) |
| `2030-04-30T11:30:00Z` | 15:30 | Still current; last evidence 15:30 |
| `2030-04-30T11:40:00Z` | 15:40 | Still current (two recovery bins) |
| `2030-04-30T11:45:00Z` | 15:45 | **Resolved · historical**, resolved 15:45, same episode ID |

`replay.py scenarios` lists the other cases (`transient_spike`, `unstable_hr_with_temperature`,
`insufficient_history`, `insufficient_recent_signal`, `ready_no_findings`, `stale_evidence`
at 12:15, `trend_low_coverage` at 12:05, `sustained`).

## Milestone 2: recorded wearable readings (real-data mode)

`config/local-real-data.json` switches the service to `real-data` mode. It reads
`VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` from the app's `.env` (refusing
secret/service-role keys) and never logs or returns them. Each request must carry the
signed-in caregiver's session token; the service then, with that token only:

1. checks the session (`auth/v1/user`) and that the patient and paired device are visible
   through row-level security;
2. fixes the cutoff at the request time and reads `device_measurements` for the 36 days
   before it (28-day lookback + 24-hour holdout + 7-day window), ordered by
   `measured_at, id`, offset-paged, with `created_at <= cutoff`;
3. compares the unique rows with an independent `count=exact` under the same filters, and
   repeats the read at the same cutoff; any mismatch returns **409 Analysis withheld**;
4. runs the unchanged V2 policy and returns per-metric coverage.

Synthetic scenarios and the replay clock are disabled (`/__replay/*` returns 404) and any
extra request field, such as a cutoff, is rejected. Only GET requests reach Supabase.

```powershell
# A - service
.\.venv\Scripts\python.exe -B run_local_pilot.py --config config/local-real-data.json
# B - app, normal sign-in (repository root)
$env:VITE_PERSONAL_ANALYSIS_URL = 'http://127.0.0.1:8787'
npx vite --host localhost --port 3000 --strictPort      # sign in at http://localhost:3000
# optional evidence capture (opens Chrome; you sign in yourself)
$env:M2_PROFILE_DIR = '<throwaway folder outside the repo>'
node --experimental-strip-types tests/real-data/m2-capture.ts
```

Delete the throwaway browser profile afterwards; it holds the session.

## Turning the pilot off

- **Frontend (restores the existing screen exactly):** build or run without
  `VITE_PERSONAL_ANALYSIS_URL` (blank or unset). The button again shows "AI analysis is
  coming later. No model was called…" and sends no request; the "Existing CareLink
  rules" label on Personalized Insights disappears. Verified by the unchanged
  `tests/ai-insights.spec.ts`.
- **Service-side switch:** `replay.py disable` makes the endpoint return 503; the app
  shows "Personal baseline analysis is switched off. Health alerts and SOS continue to
  work independently." `replay.py enable` reverses it. Stopping the service gives the
  equivalent "unavailable" notice.
- Nothing is written to any database, so there is nothing to roll back.

## Tests

```powershell
.\.venv\Scripts\python.exe -B -m pytest -p no:cacheprovider -q tests        # 33 tests
# from the repository root (starts the service and a pilot test build itself):
npx playwright test --config playwright.personal-pilot.config.ts            # 5 tests + evidence
```

The Playwright run writes Chapter 4 evidence to
`qa/chapter4/v2-personal-baseline/<run reference>/` (git-ignored).

## API (local)

`POST /v1/personal-analysis` with `{"patientId", "deviceId"}` returns contract
`carelink-personal-analysis-pilot-1`: per-metric status (`ready`, `warming_up`, `stale`,
`insufficient_signal`), latest value/quality, trend, findings with `state`, `startTime`,
`openedAt`, `lastObservedAt`, `resolvedAt`, plus the effective settings, source pin and
synthetic run label. `Cache-Control: no-store`. Request bodies and Authorization headers
are never logged. Replay-control routes (`/__replay/*`) send no CORS headers, so a
browser page cannot call them.
