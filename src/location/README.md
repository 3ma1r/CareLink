# Location tab

The existing map was already Leaflet with OpenStreetMap tiles, with a labelled illustrative fallback. The Location-only read now finds the latest valid uploaded GPS fix independently of the shared vitals history's 30-day/2,000-row cap. Shared providers, firmware, backend and schema are unchanged.

`source.ts` uses the existing authenticated client, immutable patient/caregiver snapshot filters and the currently paired device. Existing caregiver RLS remains authoritative. Pairing-date bounds prevent an old pairing's position reappearing after re-pairing. Results are ordered by original `gps_fix_at`, never by the time a non-GPS measurement arrives. Invalid/absent coordinates, 0,0, absent/invalid/future GPS timestamps are rejected. No browser geolocation is used. Existing sample data remains restricted to the project's test build.

`useLocation.ts` reads on entry, manual refresh, visibility/reconnection and every minute. Request results are discarded after scope changes/unmount. A failed refresh retains the same scope's last retrieved fix and shows an error. Fixes are held in memory only: after a browser reload offline, a previous location is not guaranteed available. There is no new persistent sensitive-location cache. GPS freshness uses the existing 15-minute convention independently of wearable connectivity.

The map has a real coordinate marker, recenter, attribution, resize handling and explicit tile/loading/offline failures. The unsupported 160-metre circle is removed. Coordinates and original timestamp remain visible when tiles fail. The labelled illustration is only a fallback, never a geographic position. Refresh checks uploaded records and cannot command a hardware fix. No accuracy, address or satellite count is inferred.

## Local verification

- `npm run typecheck`
- `npm run lint` (inherited firmware lint errors are outside this task)
- `npx eslint src/pages/Location.tsx src/components/LocationMap.tsx src/location tests/location.spec.ts`
- `npm test`
- `npx playwright test tests/location.spec.ts tests/carelink.spec.ts`
- `npm run build`
- `git diff --check`

Unit fixtures cover coordinate/time validation, empty results, original timestamp, age, ownership/query constraints, errors and offline-wearable display. Browser fixtures exercise actual Leaflet projection/marker placement, recenter keyboard control, attribution, failed tiles/browser offline, no-fix wording, themes and responsive accessibility. They do not prove live database RLS or physical GPS operation. Database ownership policies were inspected read-only; no production data is inserted or changed.

## Genuine outdoor verification (separate physical prerequisite)

1. Confirm separately that the physical wearable has the intended GPS-enabled firmware and verified GPS RX GPIO4/TX GPIO5 wiring. GPS restoration after `CARELINK_GPIO4_DIAGNOSTIC` has not been physically confirmed. This frontend task does not flash firmware or change wiring; do not short/press an unknown shared GPIO4/GPS-TX circuit.
2. With the already-paired wearable outdoors with a clear sky view, allow its normal GPS acquisition and authenticated measurement upload. Use existing device diagnostics to verify a genuine fix and capture timestamp. Do not create a sample measurement or SOS event.
3. Sign in as its caregiver in the local normal production-mode app. Open Location, select Refresh location, and compare coordinates/time with the actual uploaded GPS record. Confirm marker position and Open in Maps agree.
4. Allow a normal later measurement without GPS: the prior fix/time must remain. After 15 minutes it must be stale. Wearable offline status must not erase a recorded fix. Disable browser networking while the tab is open: the map should report offline while retaining retrieved coordinates/time.

No deployment, flashing, unpairing, queue clearing, credential changes, commits or pushes are included.
