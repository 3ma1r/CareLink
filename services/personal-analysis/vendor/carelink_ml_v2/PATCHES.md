# Patches applied to the vendored CareLink-ML-V2 modules

Source pin: `v2-src-6f3dc3a70bcd` (see `SOURCE_PIN.json`). The teammate's original
folder is a read-only reference and was not modified.

## 0001 - dashboard finding lifecycle

File: `personal_dashboard_adapter.py`, function `_findings_from`.
Patch: [`patches/0001-dashboard-finding-lifecycle.patch`](patches/0001-dashboard-finding-lifecycle.patch).

**Problem.** `personal_anomalies.detect_episodes` records each episode's lifecycle
(`state`, `startTime`, `openedAt`, `lastObservedTime`, `resolvedAt`). The dashboard
adapter built findings from those episodes but did not copy any lifecycle field. A
caregiver could therefore not tell an open finding from a resolved one, and the
resolution time was lost (`dashboard["analysis"]["findings"]` for the eight-day
`gap_recovery` example had no `state` or `resolvedAt`).

**Change.** Five keys are added to every finding, copied verbatim from the episode:

| Finding key | Episode key | Meaning |
|---|---|---|
| `state` | `state` | `"open"` or `"resolved"` |
| `startTime` | `startTime` | start of the first qualifying five-minute bin |
| `openedAt` | `openedAt` | bin on which the episode opened (third qualifying bin by default) |
| `lastObservedAt` | `lastObservedTime` | latest eligible bin evaluated while the episode was open |
| `resolvedAt` | `resolvedAt` | bin on which recovery completed; `null` while open |

**Not changed.** Baseline fitting, quality screening, scoring thresholds, recovery
rules, trend rules, the `summary` string and every existing finding key are unchanged.
V2's `summary` string ("Qualifying statistical departures were detected.") still does not
distinguish open from resolved findings; the CareLink app therefore builds its own
wording from `state` and does not display that string.

**Verification.** `tests/test_vendor_pin.py` checks that every vendored file matches
its pinned hash and that the patched adapter differs from the original only by this
patch. `tests/test_analysis.py` checks that the `gap_recovery` finding reports
`state == "resolved"` and `resolvedAt == "2030-04-30T11:45:00Z"`.
