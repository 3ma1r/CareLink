# CareLink · Personalized Insights

## Physical SOS - backend deployed, 9 November 2026

User-approved production backend deployment completed: SOS migration, device-sos v1 and push-worker v3 only. Post-deployment security and synthetic rollback checks passed; no real SOS or test notification was sent. Frontend deployment and firmware flashing have not occurred. See [CARELINK_SOS_IMPLEMENTATION.md](CARELINK_SOS_IMPLEMENTATION.md) for exact scope, hashes, checks, limitations and the remaining user-only flash steps.

## Approved ingestion/contact deployment — 12 October 2026

The user explicitly approved exactly migration `20261012154632_ingest_atomic_diagnostics_authenticated_contact` and device-ingest deployment to `tztulntdpuhtnhwuzzvb`. Both are now deployed. The CLI dry run listed that migration alone; push used the explicit project ref and `--skip-vault`, with no seeds/roles. The ledger contains the exact approved version/name, and a subsequent dry run reports up to date/no pending migrations. No migration was renamed or repaired. The historical predeployment notes below record the earlier approval gate, not current deployment state.

Only device-ingest advanced **v8 -> v9**, ACTIVE, at **16:35 UTC / 20:35 GST**. Bundle SHA-256: `3248c6af6e06e3e94b486169af68d94cbe0909fc52102918dca9eab855f659dc`. Retrieved deployed source matches all six approved files. Custom Device authentication and existing `verify_jwt=false` are preserved. Device-pairing-state stays v1, pair-device v6, push functions v2; metadata comparison confirms unrelated functions were untouched. Both deployed RPC bodies match the approved SQL exactly. Pre/post comparisons confirm unchanged function owners/ACLs/security settings, table grants/RLS/forced-RLS, and real watch ownership/credential fingerprints, paired active status, generation 4 and disabled legacy ingestion. State RPC code changed through the approved migration only; its Edge Function was not redeployed.

Post-deployment verification passed against the **actual public deployed RPCs**, not temporary clones: all eight focused ingest/contact regression groups, Stage 3 security and OLED Part A lifecycle/RLS suites, each synthetic-only and rolled back. These verify one/five rows, retry idempotency, null/low/unstable metric preservation, fractional rounding, whole-batch rollback for invalid later rows, generation/owner isolation, successful paired/unpaired contact, authentication/generation/rate failures not advancing contact, no manufactured measurement freshness and denied browser contact writes. Diagnostic fixture devices/users were absent afterward. Deno entrypoint check and `git diff --check` passed. Advisors retain only the previously documented findings; no unrelated advisor remediation was performed. Earlier full build/application/firmware test results below still apply because approved source was deployed without edits.

Non-mutating live smoke checks also passed: unauthenticated GET returns 405/METHOD_NOT_ALLOWED; unauthenticated POST returns 401/DEVICE_AUTH_FAILED. Neither included device credentials, identifiers or measurements, and neither reached ingestion. No synthetic HTTP 400 event was generated that could be confused with a physical watch rejection.

### Inspect natural retries safely

1. Keep the real watch paired and connected normally; do not manually replay ingestion or pairing-state requests, clear queues, unpair, change credentials or flash firmware.
2. Open [the project's Edge Functions](https://supabase.com/dashboard/project/tztulntdpuhtnhwuzzvb/functions), select **device-ingest**, then **Logs** (custom logs, not request/response bodies). Select a time range after **12 October 2026 16:35 UTC / 20:35 GST** and search for `ingest_rejection`. See [Supabase logging guidance](https://supabase.com/docs/guides/functions/logging).
3. Record only `error_code`, `stage`, `field`, `reason`, `row_index` (zero-based), `batch_count` and `capture_generation` when present. `stage=edge` means pre-RPC validation; `stage=database` means authenticated RPC rejection. Some envelope failures have no row/index/count. Never export full invocation headers, bodies, identifiers or credential data. An old firmware's generic Serial HTTP 400 is expected; backend diagnostics do not require a reflash.
4. Use Invocations only to check status/time/version without copying sensitive details. HTTP 400 should correlate with an `ingest_rejection` custom log; HTTP 503 is a backend/service fault, not proof of a bad reading. No rejection event can also mean no retry happened or logs have not arrived yet. Do not infer successful ingestion from absence of an error.
5. Confirm Last contact advances following natural authenticated state checks, while Last measured stays tied to a real accepted capture. Successful ingestion still requires natural acknowledgements/decreasing queue count and once-only actual measurement arrival. Online status alone does not prove it.

The physical HTTP 400 cause remains unproven until an actual natural-retry diagnostic is observed; deployment is not a claim that it has been cured. No real ingestion/state request was sent by tools, no real queue accessed/cleared, records deleted, device unpaired/reprovisioned/rotated, firmware flashed, frontend deployed, or commit/push performed. Existing 64-row overflow remains a risk during prolonged ingestion failure; destructive or quarantine recovery requires separate approval.

## Predeployment ingestion/contact investigation — 12 October 2026

**Approval gate: local candidate only. Nothing from this investigation has been deployed or flashed.** Earlier dated verification records below are historical; the checks in this section supersede their environment-blocked results. Production remains `device-ingest` v8, `device-pairing-state` v1, `pair-device` v6 and push functions v2 on `tztulntdpuhtnhwuzzvb`. Candidate migration `20261012154632_ingest_atomic_diagnostics_authenticated_contact.sql` is intentionally unapplied pending explicit approval; do not run a blanket database push.

### Proven findings, and what is still unknown

- **The physical HTTP 400 root cause is NOT yet proven.** The deployed API returns a generic payload error, and its RPC catches every SQL exception as `invalid_payload`, so existing logs do not identify a field/row or distinguish a database fault. A synthetic generation-4 row matching the reported missing-HR/missing-SpO2/finite-low-temperature pattern was accepted by the deployed RPC and deduplicated on retry inside a rolled-back transaction. Nulls and low temperatures therefore must not be replaced or rejected. Last-day aggregate logs showed 187 ingest HTTP 400s, one 200 and one 409, while state checks had 120 HTTP 200s; request bodies/headers were not inspected or printed.
- **Stale online status is proven:** the frontend correctly uses `devices.last_contact_at`, a two-minute cutoff and visible/online one-minute refresh. Deployed state checks update only the private request-rate clock, not `last_contact_at`; ingestion updates contact only on success. A read-only snapshot showed successful private state activity about 25 minutes after the last public contact/measurement. Successful authenticated device contact should count as contact; it must not imply a fresh reading.
- **An independent batch-atomicity defect is proven:** deployed ingestion inserted a valid first row, then returned `invalid_payload` for an expired second row without rolling the first insert back. This was demonstrated only on a synthetic device and the enclosing transaction rolled back. It is not evidence that the physical oldest row is expired. The candidate raises into the existing exception subtransaction for late validation failures, rolling back the entire batch before returning safe diagnostics.

### Local changes proposed for approval

The candidate migration replaces only the two existing RPC definitions, preserving their ACLs, SECURITY DEFINER/empty search paths, authentication, locks, generation preflight, timestamp limits, idempotency, numeric ranges/rounding, ownership snapshots and analysis. Successful paired/unpaired state returns update contact monotonically; authentication, generation and rate errors do not. No measurements are created or refreshed by state checks. Late row errors return an allow-listed field/reason and zero-based index; unrelated backend faults return `INGEST_UNAVAILABLE` rather than a fabricated bad-reading result.

`device-ingest/handler.ts` preserves the bounded request/auth/envelope rules and validates the complete batch before the RPC. Responses and `ingest_rejection` logs include static error/stage/field/reason labels, bounded row index, batch count and integer capture generation only. No raw SQL messages, payloads, health values, credentials, codes, headers or private identifiers are logged. The firmware's optional diagnostic addition consumes only these compiled-in labels from the existing bounded response reader; HTTP failures retain the queue. The existing UTC Z/+00:00 parser and verified TLS are untouched.

Production frontend behaviour is unchanged; DeviceProvider changes add test-mode-only fresh-contact/no-reading/stale-reading fixtures. No frontend redeployment is needed for this fix. A **user-only, erase-disabled firmware reflash** would be needed to install Serial diagnostics, but is not needed to obtain backend rejection diagnostics after the approved Edge deployment. No reflash is authorized/performed here.

### Verification completed

- TypeScript, ESLint and all **97 Vitest tests / 17 files** passed. Four relevant Playwright device tests passed, including fresh contact with no readings, a ten-minute-old reading whose timestamp remains distinct, awaiting/offline states and synthetic pairing safety.
- Normal production build passed, including the PWA service worker. Intermittent Windows `spawn EPERM` was resolved for build/Playwright/Vitest by using an authorized clean process; no application workaround/config/dependency change was introduced.
- Deno entrypoint checks passed for device-ingest and device-pairing-state with isolated QA cache, `--no-lock --node-modules-dir=none`. No application dependency or lockfile update is required.
- **Normal complete NodeMCU-32S build passed** with Arduino CLI 1.5.1, ESP32 core 2.0.17 and pinned existing libraries: program 1,080,373 / 1,310,720 bytes (82%); globals 50,608 / 327,680 (15%). Application, bootloader and partition `.bin` files were generated. Sources match the sanitized staging copy. Unlike earlier ELF-only checks, conversion was not skipped. QA binaries contain placeholder configuration and MUST NOT be flashed; a real private build is a separate user step.
- 56 actual native C++ parser/body/protocol/diagnostic checks passed using pinned HTTP transfer methods and mocked sockets; four payload and ten pairing contract tests plus the firmware secret scan passed. Source/production-bundle scan reported no secret matches.
- Focused ingestion/contact regression, Stage 3 security and OLED Part A lifecycle/RLS suites passed with temporary candidate-function clones on the dedicated hosted project, synthetic fixtures only, and full rollback. Coverage includes generation-4 single/five rows, nulls, low temperature, finite unstable values, HR rounding, duplicates, spoofed owner fields, expired/future/mixed-quality/range/malformed/old-or-missing-generation atomic rejection, authenticated paired/unpaired contact, failed/rate-limited checks, no invented measurement freshness, RPC ACLs and cross-caregiver RLS/browser-write denial. No public candidate function was installed. Zero diagnostic devices remain afterward.
- Local PostgreSQL startup remained blocked by Windows socket `Permission denied` (both loopback families); hosted rollback checks were the alternative. The general Stage 5A script was not run against production because it deletes all alerts before rollback; no real alerts were touched. Focused synthetic tests verify unstable metrics do not create alerts.
- Security/performance advisors retain three intentional private forced-RLS/no-policy INFO notices, an inherited [leaked-password-protection warning](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection), six [unindexed-FK INFO findings](https://supabase.com/docs/guides/database/database-linter?lint=0001_unindexed_foreign_keys) and one unused push-index INFO. No unrelated remediation. `git diff --check` passed.

### Safe retest after explicit deployment approval

1. Keep the current real watch paired/active at generation 4 with the existing credential. Do not Unpair, reprovision, activate enforcement, erase/clear LittleFS, retag rows or manually replay a real batch. Apply only the reviewed candidate migration and deploy only device-ingest to the dedicated project after approval; verify production definitions/ACLs and version receipts afterward. State Edge code and unrelated functions need no deployment.
2. Let the existing watch make its **natural** state/upload attempts. Check sanitized `ingest_rejection` logs for stage, field, zero-based row and reason. Capture only those labels/counts/generation; never copy raw payloads/headers. If the source is still unknown, stop and investigate rather than changing ranges or forcing acceptance.
3. Confirm contact advances on authenticated state checks and the app becomes online on its next refresh (about a minute when visible/online). Confirm Last measured stays unchanged until an actual accepted measurement arrives. Online alone does not prove ingestion is fixed.
4. If retries succeed, verify oldest-first acknowledgements, queue count decreasing, original UUID/time/generation and once-only patient-history insertion. Do not manufacture a test reading through tools. Check physical sensor/OLED/local safety behaviour without triggering a real emergency.
5. If a stale/malformed/former-generation row is proven to block the oldest batch, retain it and obtain approval for recovery. A possible design is a bounded private quarantine (up to the existing 64 records/2 KiB per record, original bytes/IDs/times/generations, verified atomic write before exclusion). This is a proposal only, not implemented or authorized. Existing 64-row overflow can eventually drop oldest rows while repeated failures continue; no claim is made that already-overflowed readings can be recovered.
6. Optional Serial diagnostics require a separate private full build with unchanged real configuration and a **user-performed** erase-disabled upload; never flash the sanitized QA image or change partition layout. Stop on auth/generation/storage errors or any loss of sensor/safety behaviour. No physical successful-upload/reflash claim has been made.

No real watch unpair/reprovision/revocation/credential change, queue access/clear/rewrite, measurement deletion, firmware flash, backend/frontend deployment, commit or push was performed. Read-only verification still finds the real watch active, paired, credential active, generation 4 and legacy ingestion disabled. The physical ingestion rejection remains open until sanitized natural-retry evidence is available.

## Final caregiver interface (Prompt 2)

Dashboard now has one **Personalized Insights** section. Heart rate, SpO₂ and Temperature retain independent Learning / Baseline ready / Change detected states. Active changes stay visible; baseline counts and evidence are behind **View details**. **View health summary** expands the unchanged Part 2 calculation inside this section, collapsed on Dashboard entry. The mounted disclosure preserves its 24-hour/7-day selection without fetching on open/close. The existing provider still owns refresh and stale-data handling.

Profile follows the hybrid reference while preserving the existing top and mobile navigation: an unboxed caregiver header, one Personal & patient information form, a Settings panel, a separate Wearable card and a simple Account panel. All fields, validation, read-only email, save, theme preference, notification actions, introduction replay and secure logout are retained. Device details are disclosed deliberately and the device identifier stays masked. There are no decorative privacy controls. The latest raw-packet/developer card is removed from caregiver UI.

Caregiver pages, authentication copy and install metadata no longer advertise prototype stages, versions, providers or outdated notification limitations. Authentication behavior is unchanged. One shared short medical-safety statement remains in the application footer. Technical documentation retains architecture and implementation details.

### Temperature presentation

Historical alert prose and unit fields were displayed verbatim, allowing already misencoded units such as `Ã‚Â°C` and unrounded raw values to reach Alerts and History. `src/alerts/alerts.ts` now derives the title, explanation, value and threshold from structured metric, comparison, threshold and numeric evidence. Canonical units come from the metric, never stored prose. `src/data/format.ts` centralizes one-decimal temperature display; charts, summaries and reports use the same formatting path. Null and nonfinite values remain unavailable. Stored measurements, historical prose, lifecycle timestamps and alert thresholds are not rewritten. No backend correction is required for presentation.

### Local PDF reports

**Download PDF Report** uses History's selected period, immediately shows **Preparing report…**, then downloads `CareLink-Health-Report-YYYY-MM-DD.pdf` (Muscat date). A failure restores the control and gives a nontechnical retry message. There is no blocking report modal.

The browser dynamically loads pinned `jspdf@4.2.1` and creates the PDF locally. The font is a TTF conversion of the existing licensed DM Sans Latin font; its SIL license is included. jsPDF's unused HTML/SVG conversion dependencies are excluded from bundling. No external PDF service, CDN script, health telemetry or AI service is used.

`src/reports/source.ts` uses the existing authenticated client and RLS, scopes records to the current patient/device, and paginates the chosen period instead of exporting the capped chart subset. It reads at least seven days for the unchanged seven-day health summary, separately labelled in the report. The report includes patient name, reporting/generation times, vitals, quality counts, twelve recent readings, relevant/open health alerts with status, personalized changes, a seven-day summary and a short safety note. Baselines and open statuses reflect the latest available analysis, even when the selected reading period is historical. Requests at 50,000 measurement or 10,000 event rows fail rather than silently export partial data; choose a shorter period. Account/device changes or page exit cancel delivery. Test builds create visibly labelled test reports using only the existing device test adapter; production never falls back to demo data.

Only explicit caregiver-facing fields are written: no credentials, pairing codes, tokens, database IDs, raw records, scores or debug information. The PDF is private health information once downloaded. It includes the configured Latin-script font; names requiring other scripts need a future matching font extension.

Desktop and Android use normal browser download. On iPhone/iPad, a window is reserved during the click and navigated to the locally generated PDF so Safari/PWA can provide preview and Share/Save to Files. If popups are blocked the normal download link remains the fallback. Physical iOS/PWA behavior still needs manual verification; desktop emulation cannot prove the native share experience.

### Verification and remaining work

Run `npm run typecheck`, `npm run lint`, `npm run test`, `npx playwright test`, `npm run build`, `npm audit`, and `git diff --check`. `tests/polish.spec.ts` checks Profile and expanded Insights in both themes at 320×568, 375×667, 390×844, 430×932, 844×390, 768×1024 and 1440×900, plus 200% CSS zoom, focusable disclosures, reduced motion and axe checks. Existing entry/auth/device/push/offline tests remain. PDF tests verify signature, size, content allowlisting, missing data, units and iOS detection; ignored `qa/pdf` contains synthetic rendered-report fixtures for inspection. No private patient data is stored as test artifacts.

The dependency audit reports four pre-existing transitive findings: high `brace-expansion` (ESLint/TypeScript-ESLint/Workbox tooling), moderate `fast-uri` (Workbox/ajv), low `serialize-javascript` (Workbox/terser), and high `source-map-js` (Tailwind/PostCSS build tools). The last is marked production by npm because Tailwind's Vite plugin is declared in dependencies, but is build tooling. No unrelated upgrades or forced audit fixes were performed. Review these separately before release.

Local Docker is unavailable, so database fixtures cannot be claimed as rerun for Prompt 2. No schema, RLS, backend, ingestion, push worker, service-worker handler, firmware, analysis rules or approved entry behavior changed. Physical fall upload, clinical validation, native phone PDF sharing and real-device notification delivery remain manual/deferred work. See `PROJECT_CONTEXT.md` for the current handoff and manual checklist.

CareLink is a responsive React, TypeScript, Vite and Supabase caregiver PWA. AI Part 1 provides explainable, quality-aware personalized anomaly detection; AI Part 2 now turns verified facts into deterministic caregiver summaries. Authentication, patient ownership, secure device pairing, deterministic safety alerts, Web Push, RLS, idempotent ingestion, offline PWA behavior, themes and the existing wearable flow remain independent.

## Stage 5A alert architecture

The device-authenticated Edge Function validates a packet and calls the existing privileged ingestion RPC. Newly inserted measurements are collected and analyzed in chronological order inside the same database transaction; acknowledged duplicate messages are not analyzed again. The private analyzer reads versioned rules from `private.care_alert_rule_definitions` and writes `public.care_alerts`. Browser roles cannot call the analyzer or insert alerts.

The global version 1 rules mirror the thresholds already used by the firmware and web status labels:

| Rule                    | Trigger                                                     | Severity |
| ----------------------- | ----------------------------------------------------------- | -------- |
| Low heart rate          | Heart rate below 50 bpm                                     | High     |
| High heart rate         | Heart rate above 120 bpm                                    | High     |
| Low SpO₂                | SpO₂ below 90%                                              | Critical |
| Low sensor temperature  | Sensor temperature below 35°C                               | Moderate |
| High sensor temperature | Sensor temperature above 38°C                               | High     |
| Confirmed fall          | Authenticated packet explicitly sets `confirmed_fall: true` | Critical |

Vital rules require the two latest good-quality values for that metric to remain abnormal within 15 minutes. Unstable and missing values remain visible but never confirm, trigger or resolve a health alert. A quality problem in one metric does not block another good-quality metric. The analyzer falls back to the legacy row-level `quality` only for historical-format packets whose per-metric quality fields are absent.

An open vital alert is updated with a newer `last_seen_at` and incremented occurrence count instead of creating repeated records. After an alert closes, the same patient/device/rule has a 60-minute suppression window. Two later good-quality normal values within 15 minutes auto-resolve a vital alert. Falls trigger immediately once per newly accepted source measurement, are idempotent on retry, and never auto-resolve.

Alerts start `active`, may be `acknowledged` by the owning caregiver, and may be `resolved`. Acknowledgement records the authenticated caregiver and server time. History is preserved. `care_alerts` has RLS plus explicit grants: authenticated caregivers can select alerts for their patient and update only the `status` column; anonymous users and browser inserts have no access. The update policy has both `USING` and `WITH CHECK` ownership predicates, while a database trigger owns acknowledgement and resolution metadata.

The Alerts page loads real RLS-filtered records newest-first, exposes acknowledgement/resolution, and shows values, reasons, lifecycle, measurement time and creation time. Dashboard shows the active count and most important recent active alert; History shows alert event lines. These records refresh through the existing controlled one-minute, visibility and reconnect cycle. Test builds retain isolated sample alerts only for Playwright presentation scenarios; production has no sample fallback.

The current physical sketch keeps a confirmed fall only in its in-memory `fallDetected` state and does not put that state in its Stage 4 upload payload. Stage 5A accepts and safely tests the optional authenticated `confirmed_fall` field, but no firmware was changed or flashed, so physical fall-to-PWA delivery remains unavailable until a separately authorized firmware stage transmits that existing state.

## Stage 5B push architecture

Profile contains the notification control. Permission is requested only after the caregiver presses **Enable notifications**. CareLink distinguishes unsupported browsers, iPhone/iPad browser tabs that must first be installed to the Home Screen, permission not requested, denied permission, a registered subscription, an expired/unregistered subscription and temporary service errors. The UI reports enabled only when the browser has a current `PushSubscription` and the authenticated backend confirms that exact endpoint is active. Disabling deactivates the caregiver-owned server row and then unsubscribes the browser. The explicit logout flow performs the same cleanup before ending the session.

The custom Workbox service worker retains the generated shell precache, update flow and navigation fallback. A `push` event always shows the privacy-safe title **CareLink health alert** and body **A new health alert needs your attention.** It includes no patient, alert, reading, credential or token data. Clicking focuses an existing same-origin window or opens `/alerts`; authentication and RLS still protect the details.

`public.push_subscriptions` stores the caregiver ID, endpoint, Web Push encryption public material, an optional generic browser label and delivery health timestamps/state. It has forced RLS. Authenticated users can select or delete only their own rows; anonymous users have no privileges. Registration goes through `push-subscriptions`, which accepts exact allowed origins, answers preflight before authentication, validates the caregiver access token inside the Function and uses server privileges only after establishing the user ID. The browser receives neither a Supabase privileged key nor the VAPID private key.

An insert-only trigger on `care_alerts` creates one private outbox row per active subscription only when a genuinely new active alert is inserted. The unique `(alert_id, subscription_id)` constraint prevents duplicate delivery. Updates to occurrence count, acknowledgement, resolution and `last_seen_at` do not enqueue. Adding a subscription does not backfill historical alerts. All Stage 5A alert types use the same route, including a backend confirmed-fall alert; the current firmware limitation described above still applies.

The scheduled `push-worker` atomically claims due rows with `FOR UPDATE SKIP LOCKED` and five-minute leases, then performs standards-based RFC 8291 `aes128gcm` payload encryption and VAPID signing with Web Crypto. Successful delivery records its HTTP status and time. Temporary network, rate-limit and server failures use exponential delays starting at 30 seconds, capped at one hour, with five total attempts. HTTP 404/410 permanently fails the delivery and deactivates the endpoint. The worker endpoint accepts only a constant-time checked internal bearer secret. Supabase Cron runs once per minute through `pg_cron` and `pg_net`; its database function reads the worker URL and matching secret from Vault at invocation time. It does nothing while either Vault entry is absent. This follows the current [Supabase scheduled Functions guidance](https://supabase.com/docs/guides/functions/schedule-functions).

### Push configuration

The permanent production origin is `https://carelinkk.netlify.app`. The deployed caregiver Function accepts that origin and `http://localhost:3000` through the exact `ALLOWED_ORIGINS` list; it never uses a wildcard. The VAPID pair, worker secret and matching Vault values are configured in the dedicated CareLink project without placing private values in the repository.

Required browser and Edge Function configuration names are listed with blank values in `.env.example` and `supabase/functions/.env.example`:

- Browser: `VITE_CARELINK_VAPID_PUBLIC_KEY`
- Edge Functions: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `PUSH_WORKER_SECRET`, `ALLOWED_ORIGINS`
- Supabase Vault: `CARELINK_PUSH_WORKER_URL`, `CARELINK_PUSH_WORKER_SECRET`

Generate one P-256 VAPID pair with a trusted Web Push tool. Put the same public key in the browser build and Edge secrets. Put the private key only in Edge Function secrets. `VAPID_SUBJECT` must be a monitored `mailto:` or HTTPS contact. Use the exact dedicated Function URL for the Vault worker URL, and store the same high-entropy worker value in the Edge `PUSH_WORKER_SECRET` and Vault `CARELINK_PUSH_WORKER_SECRET`. Do not commit, echo, log or place either private value in a `VITE_*` variable. Setting the Edge secrets does not require another Function deployment, but changing the browser public key requires a new web build.

Rotating VAPID keys invalidates existing browser subscriptions: deploy the new public key and Edge key pair together, then have caregivers enable notifications again. To rotate the worker secret, update the Edge secret and Vault value together; the scheduler remains safe and dormant if they temporarily differ. Revoke the old values after verifying the new configuration.

Android installed PWAs and compatible desktop browsers support this flow when served from HTTPS (localhost is the development secure-context exception). On iOS/iPadOS 16.4 or later, add CareLink to the Home Screen, launch it from that icon, sign in and then enable notifications. A normal Safari tab is intentionally shown installation guidance instead of a permission prompt.

The Vite development server does not install the production service worker. For localhost push testing, configure the public key, run `npm run build`, then serve the production output on the already allowed origin with `npm run preview -- --port 3000`. Offline caching and notification handling should be verified from that preview. A real mobile device cannot use another computer's `localhost`; use the final HTTPS deployment for physical Android and iPhone tests.

Safe mobile regression check for the configured production deployment:

1. On Android, install/open the PWA, sign in, open Profile and press **Enable notifications**; accept the browser prompt.
2. On iPhone/iPad 16.4+, use Share → **Add to Home Screen**, launch that installed icon, sign in, open Profile and press **Enable notifications**.
3. Confirm Profile reports enabled, close or background the PWA, and create one controlled new Stage 5A alert through the existing authenticated ingestion test path.
4. Confirm exactly one generic system notification arrives on each enabled device, opens `/alerts`, and reveals details only after authentication.
5. Acknowledge and resolve the alert and confirm neither action creates another system notification.
6. Disable notifications and confirm the browser no longer receives later alerts. Sign out and verify protected alert data cannot be opened from the notification route.

## AI Part 1 personalized-analysis architecture

Personalized Insights are deterministic statistical decision support. They do not call an LLM or external AI service, do not send health data outside the dedicated Supabase project, and do not predict a disease, fall, hospitalization or treatment. The fixed Stage 5A rules remain the authoritative safety path and continue to work when no personal baseline exists. An insight never creates, acknowledges, resolves, delays or suppresses a health alert and never creates a push-delivery row.

The active configuration is stored as `carelink_personalized_mad_v1`. Each metric learns independently from the patient's own event timestamps in UTC:

| Constant                                         | Version 1 value                              |
| ------------------------------------------------ | -------------------------------------------- |
| Rolling baseline window                          | 14 days                                      |
| Baseline exclusion immediately before evaluation | 15 minutes                                   |
| Minimum baseline evidence                        | 30 good readings                             |
| Minimum observation spread                       | 3 distinct UTC days and 48 hours of coverage |
| Recent evaluation window                         | 15 minutes                                   |
| Recent evidence                                  | Latest 3–5 good readings                     |
| Unusual robust-score threshold                   | 3.5                                          |
| Minimum directional consistency                  | 75%                                          |
| Resolution evidence                              | 3 later close readings within 30 minutes     |
| Resolution robust-score threshold                | 1.5                                          |

Only finite, non-null, good-quality values inside the versioned sensor-valid ranges are candidates: heart rate 30–220 bpm, SpO₂ 70–100%, and sensor temperature 25–45°C. A historical row whose independent quality field is null uses the legacy row-level quality; current rows use the independent per-metric field. Missing, unstable and out-of-range values are never changed to zero. GPS and upload time do not participate.

For candidate values `x`, the baseline center is `median(x)`. Dispersion is `MAD = median(abs(x - median(x)))`, and the robust scale is `max(1.4826 × MAD, noise floor)`. Noise floors are 2 bpm for heart rate, 1 percentage point for SpO₂, and 0.2°C for temperature. A zero-MAD baseline therefore remains safe and finite. The recent score is `abs(recent median - baseline median) / robust scale`.

Statistical distance alone is insufficient. Version 1 also requires an absolute change of at least 10 bpm, 3 SpO₂ percentage points, or 0.5°C and directionally consistent repeated evidence. This prevents tiny low-noise fluctuations from being labelled unusual. A single outlier cannot move either median enough to trigger the sustained-change rule. Confidence is `low`, `moderate` or `high` based on baseline volume, day coverage, recent sample count and directional consistency; it is not a probability of illness.

The current 15-minute evaluation window is excluded from its own baseline, preventing leakage. Measurements during deterministic-alert periods and personalized-anomaly periods are excluded from later training, so a continuing abnormal condition cannot immediately redefine itself as usual. The rolling median/MAD changes only as good historical candidates enter or leave the bounded 14-day window. Chronological, idempotent processing plus fixed versioned constants makes those gradual updates reproducible.

`public.personalized_baselines` exposes per-metric learning progress and the latest evaluation state. `public.personalized_insights` stores active/resolved lifecycle records with direction, evaluation window, sample counts, medians, deviation, score, confidence, version, first/last source IDs and occurrence count. The private evaluation audit has one unique `(measurement, metric, version)` row. A partial unique index permits only one active insight per device, metric and version. Repeated evidence updates that row; three later good readings close to baseline resolve it. Missing or unstable readings can neither create nor resolve an insight.

Historical good measurements are used once to calculate readiness at deployment, but deployment creates no historical evaluations or insights. Only measurements inserted after the version activation timestamp are eligible for new evaluations. The current implementation-time aggregate inspection found 202 measurements over seven UTC days at an approximately 57-second median interval. Explicit independent quality had 6 good HR, 33 good SpO₂ and 79 good temperature values; the safe legacy fallback found 9, 36 and 82 valid good values across six, six and seven days before leakage and alert-period exclusions. The deployed baseline snapshot retains 8 HR values across five days, 35 SpO₂ values across five days, and 14 temperature values across three days. SpO₂ is ready; HR and temperature remain `learning`. Temperature loses most candidates because an acknowledged deterministic temperature-alert period is deliberately excluded. These counts describe sensor-data readiness, not medically normal health.

Analysis runs server-side once per minute through a direct Supabase Cron database-function call. It performs no network request and adds no Edge Function, Vault value or secret. A bounded run handles at most 100 pending measurements in chronological event-time order. An advisory transaction lock prevents overlapping workers, unique constraints make reruns safe, and each measurement is retried if analysis fails. Because the analyzer is scheduled separately and no measurement trigger was added, analysis failure cannot reject or delay a valid ESP32 ingestion. Expected insight latency is up to about one minute plus database execution time.

The analysis functions live in `private`, use `SECURITY DEFINER` only for the scheduled trusted calculation, pin `search_path` to empty, schema-qualify referenced objects, and revoke execution from `PUBLIC`, `anon`, `authenticated` and `service_role`. The two exposed tables have forced RLS and grant authenticated caregivers read-only access only through ownership of the linked patient. Browser users cannot insert or alter baselines, scores or insight lifecycle. Anonymous and cross-caregiver reads are denied. This follows the current Supabase guidance for [database-function security](https://supabase.com/docs/guides/database/functions), [RLS](https://supabase.com/docs/guides/database/postgres/row-level-security) and [direct database Cron jobs](https://supabase.com/docs/guides/cron/quickstart).

Dashboard presents `learning`, `usual`, `unusual` and `insufficient_recent_data` separately for each metric. Technical medians, MAD, robust scores and algorithm version stay behind accessible disclosure controls. The main message uses plain language, explicitly distinguishes personalized insights from fixed safety alerts, and states that these observed patterns are not medically validated ranges and do not replace professional medical advice. Production never substitutes sample insights; synthetic presentation states exist only in the test build.

Safe manual verification uses future real readings only: open Dashboard and confirm each metric's stored progress; wait for three good post-deployment readings within 15 minutes; verify that ordinary variation remains usual; and review any naturally created insight against the underlying History rows without manufacturing data in the real patient's record. A resolved insight can reflect three later good readings close to baseline **or** an opposite-direction unusual change; the summary only calls it a return when the latest stored usual evaluation matches the resolution. Do not alter sensor values or fixed alert thresholds to force a production result.

Limitations: the real dataset is small, HR has too few good samples, readings are unevenly distributed, sensor temperature is a wearable sensor measurement rather than a clinical core-temperature measurement, and the constants are prototype engineering settings rather than clinically validated criteria. Neither AI Part 1 nor Part 2 changes the fixed alert rules. Physical confirmed-fall upload remains deferred until the enclosure and separately authorized firmware work are complete.

## AI Part 2 deterministic caregiver summaries

The Dashboard's **Personalized Health Summary** presents rolling previous 24-hour and 7-day windows. `src/summaries/summary.ts` is the versioned, pure TypeScript rule source (`carelink_summary_v1`). It combines the caregiver-owned wearable readings, Part 1 baseline readiness and latest evaluations, active and resolved personalized insights, and independently stored fixed-rule health alerts. It does not run or alter Part 1, modify alerts, or send push notifications. All window comparisons use UTC; displayed timestamps use the existing Muscat/GST formatter.

The normal 30-day chart query is capped and cannot prove seven-day coverage. A separate, paged seven-day measurement query fetches the complete window; active and in-window resolved alert/insight records are fetched separately, with a fail-closed 1,000-record bound per event category. A measurement window over 10,000 rows or an event category at the bound produces a summary error instead of a partial conclusion. The browser calculates only from a coherent successful refresh and filters records again by the selected patient and device. The one-minute visible/online refresh updates it automatically. A failed refresh or offline state retains the prior in-session summary only with an explicit stale indicator and last-successful-update time. A new account or device does not reuse a previous patient's summary. Test-mode samples are never substituted into a production summary.

Each metric counts finite, accepted, **good-quality** readings independently. The accepted-value filters mirror the versioned Part 1 metric config (heart rate 30–220 bpm, SpO₂ 70–100%, sensor temperature 25–45 °C); a unit test checks them against the SQL migration. Unstable values stay visible elsewhere but cannot determine the summary trend. Missing or unusable quality is a coverage notice, not a medical warning. A descriptive trend needs at least three good readings in **each half** of the selected UTC period, at least 10% period time span within each half, and at least 50% total period span. Early and late medians are compared; a direction is named only when their difference exceeds both twice the sensor-resolution floor (1 bpm, 1% SpO₂, 0.1 °C) and three times the pooled median absolute deviation around the half-window medians. Otherwise the summary says “little change” when evidence is adequate, or “insufficient reliable data.” These are presentation-only trend criteria, not Part 1 anomaly, readiness, alert or resolution thresholds. A lone outlier cannot set the median direction.

Personalized changes describe deviation from a patient's established observed baseline; fixed-rule health alerts are separate lifecycle records. “Returned close to the personal baseline” is used only when a resolved insight's resolution time matches the latest stored `usual` Part 1 evaluation and no active insight remains for that metric. Other resolved insights are simply called resolved, because a reversal can also close an insight. No phrase asserts a return to a fixed normal health range. Main text is calm and non-diagnostic; technical counts and rule evidence are available in expandable details. Sensor temperature is not clinical core temperature. The summary is caregiver awareness support, not diagnosis or treatment advice.

All computation stays inside the authenticated browser session on already permitted RLS-protected data. No summary table, migration, Edge Function, external AI/LLM service, API key, usage fee, health-data telemetry, or external health-data request is required. There are no AI-generated notifications. Verify with `npm run typecheck`, `npm run lint`, `npm run test`, `npm run build`, and `npm run test:e2e`; `src/summaries/summary.test.ts` covers rule and isolation cases. Manual production review should compare the summary with owned History, Insights and Alerts without creating artificial patient readings. Physical-device confirmation is a separate future verification step.

## Web application

### Splash and first-use introduction

Every fresh app load shows the dark CareLink splash while the existing Supabase provider restores or checks the session. The splash has a 180 ms minimum display and a 180 ms fade, then promptly releases the route when authentication is known; an offline or configuration failure goes to the existing status screen rather than trapping the user. The splash and two introduction screens use local SVG artwork, CSS motion, safe-area spacing and no internal app navigation. Reduced-motion preferences disable the nonessential animations. The launch manifest and initial theme color use the same dark navy as the splash; the existing service worker, precache, push and notification-click behavior are unchanged.

For a first visit without a session, `/` leads from splash to two introduction pages and then to the **existing** sign-in page. Continue advances to page two; Skip from either page finishes immediately. A valid restored session goes straight from splash to the Dashboard. A previously completed introduction is not replayed on later signed-out launches. Logout still uses the existing notification-disable and secure Supabase sign-out path, then routes directly to sign-in. Direct protected routes, confirmation callbacks and password recovery bypass the first-use redirect and continue through their existing guards. A signed-in caregiver can choose **View introduction** in Profile; replay keeps the session, and Skip or Back to profile returns to Profile. Browser Back leaves the replay for Profile.

Only `carelink-onboarding-completed-v1=complete` is stored locally. It contains no account, patient, health or credential data, is not user metadata, and survives logout and ordinary service-worker updates. If storage is restricted, the current visit still completes without crashing, but a later reload may show the introduction again. Clearing site data or reinstalling the PWA can likewise reset this local marker. No database, Edge Function, firmware or dependency change was needed for app entry. `src/entry/onboarding.test.ts` and `tests/entry.spec.ts` cover the marker, route flow, replay, storage restrictions, accessibility and responsive entry screens; run the verification commands below.

Requires Node.js 22.12+ and npm.

```powershell
npm install
Copy-Item .env.example .env
npm run dev
```

The browser `.env` contains `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` and the safe public `VITE_CARELINK_VAPID_PUBLIC_KEY`. Never put a service-role key, VAPID private key, worker secret, device credential or pairing code in a `VITE_*` variable. Auth uses persisted PKCE sessions. Browser roles can select only the device, measurements, alerts and push subscriptions related to their owned account; they cannot ingest readings or access credential hashes.

The shared `DeviceProvider` fetches up to 2,000 measurements from the last 30 days for charting, the latest row as a fallback, deterministic alerts, read-only personalized baseline progress and personalized insights. Part 2 additionally fetches a complete rolling seven-day slice for summaries as described above. It refreshes once per minute only while the tab is visible and online, and refreshes when the tab becomes visible or the browser reconnects. Dashboard, History and Location map database rows into the established chart and GPS models. A paired device with no measurements shows honest empty states. The sample adapter and demo controls are enabled only in test builds, so production never combines sample readings or insights with wearable data.

## Backend contract

The deployed `device-ingest` Edge Function accepts HTTPS `POST` requests with:

```text
Content-Type: application/json
x-carelink-device-id: CL-XXXXXXXXXXXX
Authorization: Device <64-character credential>
```

The body contains `firmware_version` and one to ten `measurements`. Each measurement uses a durable `message_id`, UTC `measured_at`, nullable `heart_rate`, `spo2`, `sensor_temperature` and `movement`, quality (`good`, `unstable` or `missing`), plus optional valid `latitude`, `longitude`, `gps_fix_at` and boolean `confirmed_fall`. The server validates ranges and types, rejects stale/future timestamps and deduplicates `(device_id, message_id)`. Retried packets retain their original ID and measurement time.

The Stage 2–5B and AI Part 1 database definitions and checks remain in `supabase/migrations` and `supabase/tests`. Hosted functions are in `supabase/functions`. Personalized analysis adds no Edge Function and does not change ingestion, notification or CORS configuration.

## Trusted provisioning and pairing

1. On a trusted administrator machine, copy `.env.provisioning.example` to ignored `.env.provisioning.local` and set its privileged provisioning values.
2. Run `npm run device:provision`.
3. Securely record the one-time displayed device ID, permanent device credential and pairing code. The credential cannot be recovered later.
4. Copy `firmware/CareLinkWearable/secrets.example.h` to ignored `secrets.h`. Put only the device ID and permanent credential there with the Wi-Fi, Blynk and caregiver phone values. Put no Supabase user, publishable or service-role key on the wearable.
5. Compile and upload `firmware/CareLinkWearable` to the physical NodeMCU-32S.
6. Sign into CareLink as the caregiver.
7. Complete patient setup if the account has no patient.
8. Open **Pair wearable** and enter the same device ID and unused temporary pairing code. Codes expire after 30 minutes by default and lock after five incorrect attempts.
9. If the device has not uploaded, confirm the UI says **Paired — awaiting first connection**.
10. Power the wearable and confirm serial output shows time synchronization, queueing and an HTTP 200 upload.
11. Verify Profile has distinct **Last contact** and **Last measured** values and Dashboard, History and Location show the real packet.
12. Attempt the original pairing code again only in the controlled verification flow and confirm it cannot be reused.

Ordinary **Unpair** retains the active permanent credential and device status, advances the pairing generation once, and removes the current patient association. It preserves historical ownership and does not require reprovisioning. Administrative credential revocation remains a separate trusted operation, never a caregiver control. Do not use unpair as a rotation procedure. The Stage 3 simulator remains available for backend diagnosis; after generation enforcement its existing legacy packets must not be used for ingestion. See the Part A contract below before any firmware transition.

## Firmware build and libraries

The sketch targets **NodeMCU-32S** using Arduino ESP32 core **2.0.17**. Stage 4 was compiled with Arduino CLI **1.5.1** and these installed libraries:

- Blynk 1.3.5
- MAX30100lib 1.2.1
- Adafruit MLX90614 Library 2.1.6
- Adafruit MPU6050 2.2.9
- U8g2 2.36.19
- TinyGPSPlus 1.0.3
- ArduinoJson 7.4.3

Arduino Library Manager also installs Adafruit BusIO 1.17.4, Adafruit Unified Sensor 1.1.15, Adafruit GFX Library 1.12.6 and Adafruit SSD1306 2.5.17. BlynkNcpDriver 0.7.0 is installed with Blynk.

The repository-local CLI setup used for verification is ignored. Equivalent commands are:

```powershell
arduino-cli core update-index --additional-urls https://espressif.github.io/arduino-esp32/package_esp32_index.json
arduino-cli core install esp32:esp32@2.0.17
arduino-cli lib install Blynk@1.3.5 MAX30100lib@1.2.1 "Adafruit MLX90614 Library@2.1.6" "Adafruit MPU6050@2.2.9" U8g2@2.36.19 TinyGPSPlus@1.0.3 ArduinoJson@7.4.3
arduino-cli compile --fqbn esp32:esp32:nodemcu-32s firmware/CareLinkWearable
arduino-cli upload --fqbn esp32:esp32:nodemcu-32s --port COMx firmware/CareLinkWearable
arduino-cli monitor --port COMx --config baudrate=115200
```

The actual firmware keeps these hardware assignments: I²C SDA GPIO 21 and SCL GPIO 22 for MAX30100, MLX90614, MPU-6050 and SH1106 OLED; GPS UART1 RX GPIO 4 and TX GPIO 5 at 9,600 baud; GSM UART2 RX GPIO 16 and TX GPIO 17 at 115,200 baud; SOS button GPIO 0 with pull-up and falling-edge interrupt. Replace `COMx` with the board port. Save the working sketch and private `secrets.h` before flashing the board.

The firmware obtains UTC from NTP and refuses to queue a measurement until the clock is plausible, avoiding false epoch timestamps. Each completed vitals cycle gets a random UUID v4 before it is stored. LittleFS retains an oldest-first NDJSON queue across resets; it holds 64 readings, uploads batches of five, removes rows only after the server confirms every item as inserted or duplicate, and records/logs overflow drops. Failed requests keep their rows and use capped exponential backoff with jitter; authentication failures wait 15 minutes. HTTPS uses `WiFiClientSecure` with a CA root and never calls `setInsecure()` or pins a leaf certificate.

On 2026-09-15 the deployed host presented `supabase.co → Google Trust Services WE1 → GTS Root R4 → GlobalSign Root CA`. The tracked GlobalSign root expires 2028-01-28. Re-check the live chain and update `carelink_root_ca.h` before that date or if TLS validation begins failing.

The device credential is stored in ESP32 flash in this controlled capstone prototype. A production medical device should use secure hardware storage, secure boot and flash encryption with a managed rotation process.

Uploads run in a FreeRTOS task pinned away from the Arduino loop. The existing sensor stages continue servicing `pox.update()`, GPS, OLED, fall detection, SOS and Blynk. Wi-Fi connection starts without the former eight-second setup wait. No board was flashed and no physical sensor behavior is claimed until verified on the actual wearable.

## Troubleshooting

- **Clock is not synchronized:** confirm Wi-Fi and UDP/NTP access. Measurements are intentionally not timestamped or queued before valid time is available.
- **HTTP 401:** confirm the device ID and credential came from the same latest provisioning run and that the device is active. Do not print the credential.
- **TLS failure:** confirm the wall clock first, then inspect the endpoint's current certificate chain and update the trusted root if it changed. Never use `setInsecure()` as a workaround.
- **Queue grows:** inspect Wi-Fi, TLS and HTTP serial messages. The oldest reading is dropped only after the persistent queue reaches 64 rows; a persistent drop counter is printed at boot.
- **Paired but no readings:** check firmware serial logs and Profile's Last contact/Last measured fields. The UI does not replace missing real rows with samples.
- **No map marker:** GPS fields are sent only for a recent, finite, non-zero fix within valid latitude/longitude ranges.

## Verification

```powershell
npm run typecheck
npm run lint
npm run test
npm run build
npm run test:e2e
npm audit
```

The safe alert-engine fixture is `supabase/tests/stage_5a_alerts.sql`. The Stage 5B fixture is `supabase/tests/stage_5b_push.sql`; it covers no backfill, ownership/RLS, multiple subscriptions, exact-once enqueueing, lifecycle non-resends, atomic leases, delivery success, retry backoff, retry bounds and 410 invalidation. The AI Part 1 fixture is `supabase/tests/ai_part1_personalized_insights.sql`; it covers independent readiness, quality/range filters, time spread, leakage and alert-period exclusions, median/MAD and zero-MAD fallback, sustained higher/lower changes, absolute floors, lifecycle, idempotency, active-row concurrency constraints, RLS/privileges, fixed-alert preservation and absence of push delivery. All fixtures use isolated synthetic records inside transactions and roll back. External push HTTP is mocked in unit tests, so a passing suite does not claim a notification reached a physical phone.

The web tests use an isolated test-mode adapter. Unit tests cover real measurement mapping, null/quality behavior and GPS fix selection. Database tests cover pairing, RLS, ingestion, null preservation, retry deduplication and revocation. Physical verification still requires flashing the real NodeMCU-32S, observing sensor cadence and reset recovery, interrupting Wi-Fi to exercise the LittleFS queue, and confirming delayed rows arrive once each with their original timestamps.

Use this physical end-to-end checklist after provisioning:

1. Pair the device and confirm the one-time pairing code cannot be reused.
2. Before the first upload, confirm **Paired — awaiting first connection**.
3. Watch the MAX30100, other sensor and OLED diagnostics continue while HTTPS runs.
4. Confirm one real row, its original `measured_at`, and separate Last contact/Last measured values in the app.
5. Resend the same queued record and confirm the database still contains one `(device_id, message_id)` row.
6. Disconnect Wi-Fi, capture several cycles, restart once, then reconnect and verify oldest-first delivery with unchanged IDs/timestamps.
7. Wait past two minutes and confirm offline status, then upload and confirm online recovery.
8. Confirm missing sensor values remain unavailable, invalid/missing GPS produces no `0,0`, and a valid fix appears with its own time.
9. Using a separate caregiver account, confirm RLS denies the device and measurements.
10. Only in an explicitly authorized Part B physical test, unpair and confirm the credential remains active, the generation advances, and former-generation/generation-less uploads cannot reach a new patient. Do not reprovision the current watch or perform this step as part of Part A.

## OLED pairing Part A: backend contract and deployment

Part A changes only the pairing backend and its privacy boundary. Firmware, sensor rules, health thresholds, AI mathematics, push delivery, onboarding, reports and caregiver UI are not redesigned here. **Do not begin Part B or flash the watch on the strength of this backend deployment alone.**

### State, session and ownership

Each device has a private server-controlled positive `pairing_generation` (initially 1). An authenticated paired device receives its state/generation and never receives a code. An unpaired device receives a six-digit numeric code: preserve leading zeroes. A session lasts exactly ten minutes; permitted repeated status checks reuse its code and exact expiry. Codes are bcrypt hashes only. A random session nonce plus HMAC keyed by the authenticated permanent device credential reproduces the code; no plaintext/encrypted code or recoverable HMAC key is stored in database records. Credentials are still bcrypt hashes.

Five wrong attempts lock a session; locked/expired/consumed codes cannot pair. Following lockout, renewed issuance waits at least 30 seconds. Expiry/eligible lockout creates a fresh session atomically. Device status requests are limited to one per two seconds; callers must respect HTTP 429 and `Retry-After`. Signed-in browser pairing still takes Device ID and code. `pair-device` verifies the caregiver JWT with `getUser()` inside the handler, chooses that user's existing patient, verifies the code, assigns ownership and consumes the session under the device lock. It never returns a permanent credential or session hash. Two concurrent caregivers cannot consume one code.

Owning-caregiver unpair clears association, retains device status/credential, increments the generation and invalidates unconsumed sessions atomically. A repeat by the same caregiver while the device remains unpaired returns success without another increment. Another caregiver is denied. Once re-paired, ownership is checked against the new association; former-owner retries fail. A privileged association clear, including patient deletion, also runs the generation transition. Direct transfer without an unpair is rejected. Administrative emergencies can still use the existing private `revoked_at`/device `status` mechanism through trusted administration; no browser revocation UI or new public revocation RPC is added.

New readings receive immutable `patient_id`, `caregiver_id` and `pairing_generation` snapshots. Measurement RLS uses captured caregiver ownership, not whoever owns the device now. Original message-ID uniqueness remains unchanged. Historical backfill prefers unambiguous existing alert/evaluation patient evidence, otherwise the known current pairing's receipt period; ambiguous/orphan provenance remains NULL and inaccessible to future owners rather than guessed. No readings or alerts are deleted. Existing analysis SELECT sources are restricted to the current patient/generation, and analysis locks the device against transfer. Numerical algorithms and thresholds stay unchanged. Unpair invalidates the derived device baseline cache; historical insights/evaluations/alerts remain with their original patients. Active insight uniqueness is scoped to a generation so a future pairing cannot overwrite an older insight.

Private credentials/sessions/state have enabled, forced RLS, no browser schema/table access and no direct service-role table grants. Definer RPCs have empty `search_path` and service-role-only execution; helper functions/views have no browser/API grants. Browser pairing uses exact configured `ALLOWED_ORIGINS` (or existing `ALLOWED_ORIGIN`), never `*`, including permitted-origin errors. `x-client-info`, `apikey`, `authorization` and `content-type` preflight headers remain supported. User-supplied IDs never replace the verified caregiver identity. Request JSON is read through bounded streams (state 1 KiB, browser pair/unpair 2 KiB, ingest 32 KiB); batch size remains 1–10.

### Physical-device API

`POST https://tztulntdpuhtnhwuzzvb.supabase.co/functions/v1/device-pairing-state`

Headers: `Content-Type: application/json`, `X-CareLink-Device-ID: <existing Device ID>` and `Authorization: Device <existing permanent credential>`. HTTPS certificate validation is mandatory. Never send an administrative Supabase key from firmware. Never log headers, credentials or returned pairing codes.

Normal request body is `{}`. Paired HTTP 200 fields are `protocol_version: 1`, `state: "paired"`, `pairing_generation: <integer>`, `generation_required: <boolean>`. Unpaired HTTP 200 returns those fields with `state: "unpaired"`, `generation_required: true`, and adds `pairing_code: <six-digit string>` and `expires_at: <UTC ISO timestamp>`. No patient/caregiver/hash/credential fields are returned. Responses are `Cache-Control: no-store`. Keep the code in OLED/RAM only, not logs or durable measurement records.

The secure one-way capability handshake is `{"activate_generation_protocol":true,"expected_generation":<last authenticated generation>}`. It succeeds only for an authenticated paired device at the same generation. It permanently disables missing-generation ingestion. Merely checking status cannot downgrade it. Optional `expected_generation` without activation is a conditional paired-only check: mismatch or unpaired returns 409 without issuing any session, useful for safe deployment verification.

Errors use `error_code`: `DEVICE_AUTH_FAILED` (401; unknown, invalid, missing, inactive and revoked are indistinguishable), `RATE_LIMITED` (429 plus `retry_after_seconds`/`Retry-After`, 2 or 30 seconds), `GENERATION_MISMATCH` (409), `INVALID_REQUEST` (400), `REQUEST_TOO_LARGE` (413), `JSON_REQUIRED` (415), `METHOD_NOT_ALLOWED` (405), or `SERVICE_UNAVAILABLE` (503). Firmware must not parse human error prose. Browser pair/unpair failures remain generic so unrelated identifiers cannot be enumerated. The custom-auth device functions and internally JWT-verified browser function have gateway `verify_jwt=false` deliberately, not anonymous access.

### Capture-generation ingestion and exact Part B upgrade order

Every upgraded measurement, **including each LittleFS queued record**, must store/send `pairing_generation` captured with that reading, an integer 1–2147483647. This is per reading, not a mutable batch-wide/current-generation substitution. `device-ingest` accepts only the current paired generation; an entire batch is rejected before insertion if any generation mismatches. Missing generation works only for devices already active and paired at the Part A migration. New devices never receive that compatibility flag. Any ordinary unpair or successful capability handshake disables it permanently before another pairing. A numeric generation alone is not the activation handshake.

Ingest success stays `{"inserted":<count>,"duplicates":<count>}`. Pairing-related HTTP 409 errors are `DEVICE_UNPAIRED`, `GENERATION_REQUIRED` or `GENERATION_MISMATCH`; authentication remains 401. Never retag or blindly retry an older record as the current generation. Mixed-generation queues need classification/quarantine before batches are sent; retain unaffected current-generation records. Define a private, bounded stale-record quarantine/recovery policy in Part B rather than silently deleting the queue.

Part B must follow this order:

1. Preserve the working firmware/private configuration and durable queue. Do not rotate credentials, reprovision, or unpair the current watch. Add the protocol separately under a later firmware request.
2. At first upgraded boot, pause capture/upload and authenticate a status check. Durably store the returned generation/capability state before creating any upgraded record. Do not trust cached caregiver identifiers or a browser-supplied epoch.
3. If still paired and `generation_required=false`, drain **existing generation-less rows unchanged** through the existing legacy path, maintaining original IDs/timestamps and deleting only acknowledged inserts/duplicates. Keep capture paused until no legacy rows remain. If status becomes unpaired, required, or a 409 occurs, stop; quarantine unknown/old-generation rows, never assign them a generation retrospectively.
4. With the legacy queue empty and capture still paused, persist the upgraded queue format and send the authenticated activation handshake with the observed generation. Handle loss of the response by rechecking state and retrying safely; the server may already have activated. Never fall back to generation-less capture after this point. A generation mismatch requires a fresh authenticated state check, not rewriting existing records.
5. After confirmation, resume capture only while a paired generation is known, storing that generation atomically with every new queued reading. A reset must retain the generation and each record's capture generation. Offline captures may use the last confirmed paired generation; a remote unpair will make those old records reject safely on reconnection.
6. In an expressly authorized later physical test, exercise ordinary unpair, OLED code acquisition, correct/wrong/expired/locked codes and pairing to the second test patient. Confirm the generation advances and old queued records never appear for the second patient. Do not run this transfer test on the currently paired production watch during Part A.

Expected OLED states, **not implemented**: connecting/checking; paired/monitoring; unpaired with Device ID, six-digit code and expiry; expired/locked/cooldown; offline/retrying; credentials invalid/administratively revoked; generation transition requiring queue review. When Wi-Fi is unavailable, do not fabricate or indefinitely display an expired code. Clear unavailable/expired code presentation, use bounded backoff with jitter and `Retry-After`, preserve the queue, and request state again after reconnecting. Never accept a generation from an unauthenticated response. Manufacturer provisioning remains available via `npm run device:provision`; it is not a normal caregiver renewal mechanism. Its older terminal-generated setup code remains compatible only before the first transfer; the device endpoint replaces that session with the ten-minute numeric OLED session when requested.

### Part A deployment and verification record — 8 October 2026 (GST)

Only Supabase project `tztulntdpuhtnhwuzzvb` was changed during implementation. Core migration `20261007225604_oled_pairing_part_a` is applied and its SQL matches the stored hosted statement byte-for-byte. During closure, twelve older migration filenames were aligned to their actual hosted versions without changing SQL contents (verified using Git blob hashes). All 15 repository migration names/versions now match the remote ledger, with no pending or missing entry. No database migration was replayed or history row repaired. Three older stored statements retain pre-existing source differences in temperature-label encoding/representation and intermediate AI indexes; later index tuning reconciles those index differences. Ledger equality does not claim byte-for-byte equality of all historical SQL or a full unrelated-schema reconciliation. Functions are ACTIVE: `device-pairing-state` v1, `pair-device` v6, `device-ingest` v8, all `verify_jwt=false` with custom authentication as described. Push functions remain v2 and were not deployed/changed.

The unapplied `20261007225806_oled_pairing_private_deny_policies.sql` was **removed during closure**, not retried. The exact earlier response was `user rejected MCP tool call`: an approval refusal, not an SQL/database error; no further reason was provided. Hosted checks confirmed owner-only ACLs on credentials/sessions/state, no private schema or direct table rights for anon/authenticated/service_role, enabled and forced RLS with zero policies, and service-role-only definer RPCs with empty search paths. No-policy RLS already denies rows by default, so the proposed permissive false policies add no effective restriction and would not override a future permissive allow policy. Removing the undeployed file does not weaken any deployed control. See [RLS](https://supabase.com/docs/guides/database/postgres/row-level-security) and [API grants](https://supabase.com/docs/guides/api/securing-your-api). Three intentional advisor INFO notices remain; no production DDL was required.

Passed: TypeScript; ESLint; all 81 Vitest tests (16 files) using an ignored local JS-compiler configuration; all six database/RLS suites on isolated PostgreSQL 17; two-connection status/pairing contention; hosted synthetic Part A rollback suite; migration/function status checks; source/existing-bundle secret scan (98 files); `git diff --check`; controlled live API checks. Local Windows PostgreSQL uses Auth and Cron/pg_net/Vault registration shims only; no claim is made about local scheduler delivery or live push. The actual hosted lifecycle/RLS suite also passed and left zero synthetic devices behind.

Closure reran TypeScript, ESLint and all 81 Vitest tests/16 files with the ignored fallback configuration: passed. The hosted OLED rollback suite passed again with expanded assertions for all private-table privileges, schema access and PUBLIC grants; it left zero synthetic users/devices. Native Deno 2.9.6 now successfully checks all three changed Edge Function entrypoints using `--no-lock --node-modules-dir=none`. Its executable and dependency-type cache are isolated under ignored QA; no application dependencies, node_modules or lockfile were changed.

Production build and relevant Playwright are still **BLOCKED**, not passed. Fresh hidden PowerShell processes ran the exact commands `npm run build` and `npm run test:e2e -- tests/device.spec.ts`; both returned `Error: spawn EPERM`. The build completes tsc then fails in esbuild `ensureServiceIsRunning` while Vite loads its config. Playwright fails during process startup, before any browser test. A harmless Node probe can spawn esbuild with inherited streams but fails when creating pipe streams, even in a fresh process; this isolates a host process/IPC restriction rather than an application-logic failure. No application config or logic was changed to suppress it. Run the two commands below in a normal authorized development terminal; source type-checks, handler unit tests and hosted database/security tests provide alternative evidence, not replacement production/browser passes. The scanned bundle remains the earlier artifact.

The disposable PostgreSQL rerun (`qa/verify-pairing-local.ps1 -Database carelink_pairing_closure`) was also blocked: its old local cluster aborted crash recovery with `could not signal for checkpoint: Operation not permitted`. No database was dropped and no other PostgreSQL service was modified. The affected focused suite was instead verified on the real hosted schema, using synthetic fixtures and rollback only. To rerun all six suites locally, start the disposable `qa/pairing-db` cluster on port 55439 from a normal terminal, then run that script with a fresh `carelink_pairing_*` database name. Earlier implementation's six-suite local passes remain historical evidence, not a claim of a new local rerun.

Advisors were rerun: security has three intentional no-policy INFO findings ([explanation](https://supabase.com/docs/guides/database/database-linter?lint=0008_rls_enabled_no_policy)) and one inherited leaked-password-protection WARN ([remediation](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection)); performance has six inherited unindexed-FK INFO findings ([remediation](https://supabase.com/docs/guides/database/database-linter?lint=0001_unindexed_foreign_keys)) and one unused push-index INFO ([remediation](https://supabase.com/docs/guides/database/database-linter?lint=0005_unused_index)). No unrelated advisor remediation was attempted. The earlier dependency audit had four inherited findings (two high, one moderate, one low); dependencies were not changed and no forced fixes were run.

Live checks: conditional paired status HTTP 200 (generation 1, legacy allowed, no code); one **existing** generation-less reading replay HTTP 200 (`inserted=0`, `duplicates=1`); missing device credentials 401; exact `http://localhost:3000`/`x-client-info` preflight 204; untrusted-origin preflight 403 with no ACAO; invalid caregiver JWT 401 with permitted CORS retained. Real device remains active, paired to the same patient, credential active, firmware metadata `carelink-stage4-1.0.0`, 209 readings and zero OLED sessions. No fabricated readings/alerts were created. That duplicate-only live check necessarily advanced normal Last contact/updated metadata (23:02:22 UTC / 03:02:22 GST); it is not proof of a new physical sensor cycle. No physical firmware/configuration/queue was edited, compiled, cleared or flashed; the real watch was not unpaired, revoked, rotated or reprovisioned. Nothing was committed or pushed.

Closure used **read-only watch checks only**: the same active/paired state, active credential, firmware metadata, generation 1, legacy permission, null activation, 209 readings, zero OLED sessions and exact Last contact timestamp were unchanged before/after. It did not call live status/ingestion, modify real records, activate enforcement, edit firmware/OLED, clear LittleFS or start Part B. Backend handoff is ready, but final verification sign-off is conditional on the blocked build and Playwright commands passing in the user's normal shell.

Re-run supported commands from the repository:

```powershell
npm run typecheck
npm run lint
npm run test
npm run test:e2e -- tests/device.spec.ts
npm run build
npm audit
git diff --check
```

The ignored local fallback is `npm run test -- --config qa/vitest-pairing.config.mjs --configLoader native`. The successful standalone check was:

```powershell
$env:DENO_DIR = Join-Path (Get-Location) 'qa/deno-cache'
& qa/deno-tool/package/deno.exe check --no-lock --node-modules-dir=none supabase/functions/device-pairing-state/index.ts supabase/functions/pair-device/index.ts supabase/functions/device-ingest/index.ts
```

With Deno already installed, replace the QA executable path with `deno`. `--node-modules-dir=none` uses the isolated Deno cache instead of trying to find Edge runtime transitive type packages in the application's node_modules. Database suites are `stage_2_rls.sql`, `stage_3_security.sql`, `stage_5a_alerts.sql`, `stage_5b_push.sql`, `ai_part1_personalized_insights.sql`, `oled_pairing_part_a.sql`. Run broad older suites only on a disposable/local database: Stage 5A temporarily deletes whole-table alerts and Stage 5B adjusts delivery schedules inside their rollbacks. They were **not** run against production. The focused OLED suite touches only explicitly synthetic fixtures and rolls everything back.

Changed tracked source files: `README.md`, `PROJECT_CONTEXT.md`; `src/device/ingest-validation.test.ts`, `src/device/pairing-backend.test.ts`; `supabase/config.toml`; `supabase/functions/_shared/bounded-json.ts`; `supabase/functions/device-pairing-state/{index,handler}.ts`; `supabase/functions/pair-device/{index,handler}.ts`; `supabase/functions/device-ingest/{index,validation}.ts`; core migration `20261007225604_oled_pairing_part_a.sql`; `supabase/tests/oled_pairing_part_a.sql`, `supabase/tests/stage_3_security.sql`, `supabase/tests/stage_5a_alerts.sql`. Closure additionally renamed twelve existing migration files (contents preserved), removed the unapplied redundant migration, expanded OLED security assertions and updated the migration-path reference in `src/summaries/summary.test.ts` plus its matching source comment; no summary behavior changed. Ignored `qa/` holds local test tools/configurations/fixtures/logs only. No firmware, dependency, authentication UI or other application page files were changed.

## OLED pairing Part B: firmware upgrade (prepared, not flashed)

Part B modifies firmware, firmware contract tests and these documents only. The deployed Part A API/database and all frontend, AI, alert, notification, PDF and sensor thresholds remain unchanged. The real watch's ignored `secrets.h`, permanent Device ID/credential, pairing, firmware, LittleFS and generation-enforcement state have not been changed. No production activation request, provisioning, unpair, flash, commit or push was performed.

### Firmware state machine and OLED

`CareLinkPairing.h` validates the allow-listed version-1 response, positive integer generation, boolean capability flag, paired/unpaired state, six numeric code characters (including leading zeroes), and UTC expiry with optional fractional seconds and either `Z` or PostgreSQL's `+00:00` suffix. Generation rollback and capability downgrade fail closed. `CareLinkUploader.h` owns the protocol/network/queue state; only the Arduino loop touches the OLED/I2C bus.

| State | Capture/upload behavior | OLED |
| --- | --- | --- |
| Connecting after every boot | Capture paused, authenticate state first; NVS alone never authorizes an offline boot | CARELINK / Connecting... |
| Legacy drain | Capture paused; eligible legacy rows sent unchanged, oldest-first, max five | CARELINK UPGRADE / Draining old queue / Capture paused |
| Activating | Capture paused; durable format/generation saved, authenticated matching-generation handshake | CARELINK UPGRADE / Activating protocol / Capture paused |
| Paired and activated | Normal capture with immutable generation; uploads only after authenticated synchronization | Original Activity, Vitals, Home/GPS/Wi-Fi rotation |
| Pairing complete | Clear code immediately; capture allowed only after durable confirmation | PAIRING / COMPLETE for about two seconds, then normal screens |
| Unpaired online | No CareLink capture/upload; fall/SOS and network services continue | PAIR CARELINK / full ID / large six-digit code / expiry countdown |
| Unpaired offline/session unavailable | No capture/upload, no cached/unverified/expired code | PAIR CARELINK / Wi-Fi required or Session unavailable / Retrying safely... |
| Authentication error | Capture/upload paused; no secrets/code shown | CARELINK / Check device setup / Authentication error |
| Storage/protocol-integrity error | Latched until safe recovery/restart; no queue changes or activation | QUEUE PAUSED / Check storage / Do not erase |

The 128x64 pairing layout uses 6x10 text at baselines 12, 25 and 61, a larger code at baseline 46, and a bounded one-pixel shift changing every 30 seconds. The full `CL-` plus twelve-character ID fits the 114-pixel ID line. Expiry is capped by both UTC and an elapsed-time deadline, conservatively shortened by response time; clock correction cannot extend a displayed code. Codes exist only in response/local RAM and the OLED snapshot: never Serial, NVS, LittleFS or persistent logs. An unavailable/expired session is hidden while the next poll renews it. Existing critical alert screens retain priority. Pairing overlays never rotate into health screens while unpaired.

### Scheduling and preserved local safety

State polling is every 20 seconds while healthy; the HTTPS worker checks connectivity every 250 ms. Reconnect always invalidates upload authorization and checks state before delivery. Failures use 5-second exponential backoff capped at five minutes plus sub-second jitter; `Retry-After` is respected. Authentication failure waits 15 minutes. The activation request waits at least 2.1 seconds after status, on the worker task, to respect Part A's rate bound. Polling/detection can take longer during a failed or in-flight request; 20 seconds is not a hard offline guarantee.

HTTPS uses the existing CA, five-second connect/read timeouts, an eight-second TLS handshake timeout, and a 2 KiB bounded response sink with HTTPClient chunked-body decoding. It never uses insecure TLS or logs raw bodies. Network work stays on core 0 in the existing FreeRTOS uploader, now with a 16 KiB task stack. The loop reads an atomic capture gate and takes no blocking queue mutex during pulse checks; display snapshots use a non-waiting mutex attempt. Filesystem writes occur only at queue/transition boundaries, not per MAX30100 update.

Original pins, sensor ranges, median/MAD quality rules, vitals timing, temperature/SpO2/heart thresholds, fall detector/cooldowns, GPS validity, GSM/SOS and Blynk actions are preserved. Activity/fall servicing continues while connecting/unpaired, without starting a CareLink vitals cycle. A live cycle aborts promptly on loss/change of its capture generation. Its starting generation is passed to enqueue, so a rapid re-pair cannot relabel old sampled values. GPS UART bytes are also consumed through the light network path during pulse acquisition. Real timing, OLED readability, sensor cadence, GSM and Blynk operation still require the physical test below; compilation/models do not prove them.

### Queue privacy, crash recovery and legacy transition

New NDJSON measurements add only the immutable integer `pairing_generation`. UUID message IDs, original UTC capture timestamps, numeric unstable values, null missing sensors, independent quality fields, activity values and valid-only GPS serialization keep their existing semantics. Retries never assign a new ID/time/generation. Queue remains bounded to 64 readings, oldest-first batches of five, with the existing oldest-drop overflow policy/counter. Acknowledgements remove the **exact serialized accepted rows**, not a blindly counted current prefix, protecting newly enqueued rows if overflow happens during HTTPS.

NVS namespace `carelink-pair`, key `protocol`, stores a single committed 16-byte blob: format version, last authenticated generation, paired/capability flags and integrity checksum. It contains no code or credential. Invalid metadata, NVS commit failures, inaccessible/oversized queues and failed queue commits pause operation without formatting or erasing LittleFS. Existing `/carelink-queue.ndjson`, `/carelink-queue.bak`, `/carelink-queue.tmp` and `/carelink-drops.txt` paths remain. Checked temporary-file writes and backup/rename recovery preserve the old queue until replacement commits; a reset may repeat acknowledged rows, handled by server message-ID idempotency.

Upgrade order implemented:

1. Mount LittleFS **without auto-format**, recover an interrupted queue replacement, load/validate non-secret metadata and pause new CareLink captures.
2. Authenticate the state endpoint using the unchanged Device ID/credential and verified CA. Save its generation/paired/capability state as one committed NVS value before allowing new-format capture.
3. Inspect each queue row. While still paired with `generation_required=false`, retain and drain legacy rows **without adding generation or changing ID/time**. Remove them only after a strict full-batch inserted/duplicate acknowledgement.
4. Never activate while any eligible legacy row remains. With legacy rows gone and capture paused, durable format/generation already committed, send `{activate_generation_protocol:true,expected_generation:<observed>}`.
5. Only an authenticated response confirming paired state and `generation_required=true` enables generation-stamped capture. If activation's reply is lost, the next normal state check confirms it; repeating an interrupted activation is safe. Never downgrade to legacy capture.

After an authenticated unpair, generation change, or already-required capability state, incompatible old-generation/legacy rows are **discarded individually with count-only diagnostics**, not retagged. This deliberate stale-data policy applies only after authenticated server confirmation; no old row is uploaded for the future owner. Valid current-generation rows are retained. Unparseable JSON/non-object rows are discarded individually during authenticated reconciliation. A schema/time-window-invalid but readable row is retained and blocks its batch for manual review; no automatic activation bypasses a blocked legacy row. Overlong/unbounded files fail closed instead of deleting an entire queue. No filesystem-wide erase/quarantine file is created.

During an already-synchronized paired outage, normal screens/capture continue with the stored generation and queue bounds. A reset always requires fresh synchronization before capture. On reconnect, same generation resumes delivery; authenticated unpaired/changed generation reconciles incompatible rows first. Auth failures and invalid state/protocol responses stop capture; ordinary transport failures retain safe paired offline capture but prohibit uploads until a fresh state succeeds.

### Configuration and build boundary

`CareLinkPublicConfig.h` supplies the public constant `CARELINK_PAIRING_STATE_URL` pointing to the deployed project/function. `secrets.example.h` documents it. **No new private field is required:** keep the actual ignored `secrets.h` unchanged, including `CARELINK_DEVICE_ID`, `CARELINK_DEVICE_CREDENTIAL`, `CARELINK_INGEST_URL`, Wi-Fi, Blynk and caregiver configuration. Do not copy the example over the real private file.

Use Arduino CLI 1.5.1, ESP32 core 2.0.17 and the exact existing library versions in “Firmware build and libraries.” Verify/build in a normal terminal **before any upload**:

```powershell
arduino-cli compile --fqbn esp32:esp32:nodemcu-32s:EraseFlash=none --build-path .arduino/build/part-b firmware/CareLinkWearable
node firmware/CareLinkWearable/payload-contract.test.mjs
node firmware/CareLinkWearable/pairing-contract.test.mjs
node firmware/CareLinkWearable/secret-pattern.test.mjs
npm run typecheck
npm run lint
npm run test
npm run build
npm run test:e2e -- tests/device.spec.ts
git diff --check
```

Do not flash the sanitized QA build: it has placeholder credentials. A real local flash image necessarily contains the prototype's existing device credential; keep it/private build folders confidential and never commit, publish or paste binaries or verbose private configuration. The secret scan covers public firmware source and sanitized QA artifacts, not authorization to expose a real credential-bearing flash image.

### Exact manual physical verification order (user only)

1. Keep the watch **currently paired**. Save the working sketch/private configuration securely. Keep the same board/core/libraries/partition settings. Complete the normal full firmware build and blocked application checks above first; stop if any fails.
2. Let the old paired firmware drain its queue normally until Serial reports no pending rows, or allow this upgrade's legacy-drain phase to finish. Do not clear LittleFS, regenerate IDs/timestamps, reprovision, rotate credentials or press Unpair.
3. In Arduino IDE keep **Erase All Flash Before Sketch Upload: Disabled**. With CLI use the `EraseFlash=none` board option. Do not select a new partition layout or use filesystem/erase-flash tools.
4. **You**, not Codex, upload to the existing NodeMCU-32S: `arduino-cli upload --fqbn esp32:esp32:nodemcu-32s:EraseFlash=none --port COMx --input-dir .arduino/build/part-b firmware/CareLinkWearable`. Replace `COMx` with the known board port; keep the original secrets.
5. Open Serial Monitor at 115200: `arduino-cli monitor --port COMx --config baudrate=115200`. Confirm authenticated generation 1 synchronization, legacy count decreasing to zero, and protocol activation confirmation (or authenticated already-required state after a recovered activation). Capture must remain paused before these steps finish.
6. Confirm normal Activity/Vitals/Home/GPS/Wi-Fi screens, MAX30100 cadence, temperature/MPU, local fall/SOS, GPS, Blynk/GSM and existing normal upload behaviour. Do not cause a real emergency for a bench test; existing `F` only tests the fall display.
7. Confirm a **new physical** generation-stamped reading appears once on Dashboard/History with correct capture time, null/quality/GPS semantics and generation 1 in owned database evidence. Do not claim Last contact alone proves a new measurement.
8. Only after successful steps 1–7, intentionally test **ordinary Unpair** in the existing app. Within the healthy poll interval plus request time, capture/upload must stop, the old association clear and the temporary pairing screen appear. Permanent credentials remain unchanged.
9. Confirm the OLED shows the full Device ID, six numeric digits (including any leading zeroes) and non-expired countdown with no overlap. Neither Serial nor persistent files may contain the plaintext code. Wait for expiry/renewal if practical; never enter an expired code.
10. Enter the OLED ID/code into the existing CareLink pairing form using the intended authorized caregiver/patient. Do not provision another device. Confirm PAIRING COMPLETE for about two seconds, then normal rotation without reboot/USB reconnection.
11. Confirm fresh readings carry the new server generation and belong only to the new/current owner. Previously captured data must not be retagged; historical original-owner rows remain server-owned as before.
12. Test unpaired-offline: disconnect Wi-Fi only in a controlled bench session, confirm Wi-Fi-required display, no cached code/no CareLink capture, local safety still works, and automatic session recovery on reconnect.
13. Test paired-offline: capture a few bounded queued readings, reconnect while still same generation, and confirm original IDs/timestamps/generations and oldest-first delivery with no duplicates. If testing a transfer with an offline former-owner queue, authenticate the new state before delivery and verify the safe discarded-row count and absence of those rows for the new patient.
14. With bench records only and no emergency underway, test restart during draining/activation and after activation. Check fresh synchronization, idempotent retry, no legacy re-tagging, no capability downgrade and no filesystem erase. Never deliberately interrupt power in a real care/emergency situation.
15. Review logs privately and check for secrets. Stop the physical test after evidence is recorded; no extra firmware/application stage is authorized here.

**Stopping conditions:** authentication errors; unknown/decreasing generation; downgrade; queue/schema/time-window/storage failure; legacy count that cannot drain; unexpected patient association; activation without zero legacy rows; code leakage/expired-code display; duplicate/retagged timestamps; lost sensor cadence; failed fall/SOS/GPS/Blynk/GSM or an unexpected app regression. Preserve the queue/configuration, keep local safety available, reconnect and inspect sanitized status/counts. Do not fix these by clearing flash, reprovisioning, retagging or weakening TLS. If activation may already have succeeded, never flash legacy generation-less capture firmware as a recovery shortcut. An unchanged-partition restart plus authenticated state check is the intended interrupted-activation recovery; storage faults need deliberate private review, not erase.

### Part B verification record

Passed: actual NodeMCU-32S **C++ compilation and ELF link** with ESP32 core 2.0.17/Arduino CLI 1.5.1 and the existing pinned libraries, using placeholder secrets only. Program storage estimate is **1,076,953 bytes / 1,310,720 (82%)**; globals **50,600 / 327,680 bytes (15%)**, leaving 277,080 bytes before runtime heap/task allocations. This is not a measured minimum-free-heap value; the HTTPS worker reserves a 16 KiB task stack. The standalone pairing-policy header also compiled with the pinned Xtensa C++ compiler.

The **normal complete flash-image build remains blocked**, not passed: the bundled PyInstaller esptool cannot extract `VCRUNTIME140.dll` (`fopen: Permission denied`, build exit `0xffffffff`), including with a dedicated writable temporary directory. An isolated same-version Python esptool attempt did not complete; no application/core/library files were changed. A supported Arduino CLI build-property override skipped only bootloader/partition/image-conversion recipes to verify the full board-target C++/ELF link; no binary from this check is flashable or approved for upload. Complete the normal pinned command above in a regular terminal before physical testing.

Firmware contract/model tests cover payloads, state/error fields, expiry/leading zeroes, legacy/generation parsing, interrupted drain/activation and queue replacement, no re-tagging, malformed-row isolation, 64-row overflow/in-flight ACK races, null/unstable values, GPS omission, TLS and code secrecy: 4 payload + 10 pairing + 1 secret-scan tests. These are deterministic models/source checks, not native execution of the C++ parser or physical hardware; the actual source separately compiled. TypeScript, ESLint and all 81 application Vitest tests/16 files passed (Vitest uses the documented ignored no-subprocess fallback). Source/sanitized-build secret scans and whitespace checks passed. Physical OLED, power-loss, sensor/network cadence, heap monitoring and manual transfer tests remain user work.

Application production build (`npm run build`) and pairing/device Playwright (`npm run test:e2e -- tests/device.spec.ts`) were retried and remain blocked by the inherited Windows `Error: spawn EPERM`, before application compilation/browser execution. They were not reported as passes and no frontend/config workaround was introduced. The exact local rerun commands are above. Nothing in the backend/frontend was deployed or modified during Part B; all pre-existing dirty Part A/application work was preserved.

### Physical unpaired HTTP 200 blocker correction

The user subsequently flashed Part B and physically confirmed paired synchronization/activation, normal screens and a generation-stamped upload. After ordinary Unpair, the watch stayed Connecting and rejected HTTP 200 repeatedly. This is a firmware contract bug, not evidence of broken TLS/device authentication: the deployed RPC returns `expires_at` as a PostgreSQL `timestamptz` JSON string, e.g. the **synthetic** timestamp `2026-10-08T10:10:00.123456+00:00`. The former parser required `Z` and limited timestamps to 30 characters; this valid PostgreSQL shape is 32 characters. Paired/activation responses omit expiry, explaining their success. The deployed v1 handler and RPC were inspected read-only, and a synthetic timestamp-only SELECT confirmed serialization without calling the live pairing endpoint or generating/retrieving a real code. No backend change is required or deployed.

The actual host C++ parser reproduced the rejection before the correction. The parser now accepts UTC `Z`/`+00:00` with strictly numeric date/time, bounded fractional precision and exact suffix, retaining calendar, generation, expiry-window and field-type validation. `CareLinkResponse.h` adds an allocation-checked 2 KiB sink, transfer/length agreement and complete object-JSON validation (including trailing bytes) before explicit HTTP cleanup. It uses the actual core's `writeToStream` chunk decoder, not raw chunk bytes. Its owned String remains alive for schema validation. A body-only 15-second deadline wraps the unchanged verified TLS client because core 2.0.17's unknown-length identity loop lacks its own idle deadline; existing connect/read/handshake timeouts, core-0 worker, 20-second poll and backoff remain. Diagnostics disclose static failure categories only, never bodies/codes.

The pending former-generation record is untouched by failed parsing. Only accepted authenticated unpaired/changed-generation state permits the existing count-only incompatible-row reconciliation; no retagging, filesystem erase or upload to a future patient is allowed. No physical queue was accessed or modified by development tooling.

Reproduce the native tests with `node firmware/CareLinkWearable/response-parsing.test.mjs`. They compile the actual parser with pinned ArduinoJson 7.4.3 and execute the pinned core 2.0.17 transfer methods against mocked sockets. The runner uses the ignored portable QA Zig 0.13.0 compiler (official archive SHA256 verified), or set `CARELINK_HOST_CXX` to an existing g++/clang++ executable. No application/core/library dependency was changed. The checks cover deployed timestamp shape, Content-Length/chunked/connection-close bodies, empty/truncated/malformed/oversized data, allocation failures, paired/activation fields, expiry, restart/retry, old-generation gating and body deadlines. They do not claim physical HTTPS/OLED success. No shared application code changed, so additional TypeScript/Vitest checks were not required for this fix.

Correction verification: **51 native C++ checks passed**, along with the existing 4 payload/10 pairing/1 secret firmware tests, ESLint, source/existing-bundle and sanitized native/ESP32 artifact secret scans, and `git diff --check`. The final source hashes match the compiled sanitized sketch. Actual NodeMCU-32S C++ compilation/ELF link passed on core 2.0.17 and pinned libraries: **1,079,425 / 1,310,720 bytes (82%)** program estimate; **50,608 / 327,680 bytes (15%)** globals, leaving 277,072 before runtime heap/tasks. This is not physical heap evidence. The normal full image command with `EraseFlash=none` remains blocked before compilation by `Failed to extract VCRUNTIME140.dll` / `fopen: Permission denied` / exit `0xffffffff`. Only conversion recipes were skipped for the separate ELF verification; no verified flashable image is claimed. No flash/pair/provision/data clear, commit or push was performed.

#### Exact user-only recompile/reflash/retest sequence, starting currently unpaired

1. Leave the real watch currently **unpaired**. Preserve the one pending row, existing ignored `secrets.h`, NVS, board/core/library versions and partition layout. Do not reprovision, retag, erase or rotate credentials.
2. Keep **Erase All Flash Before Sketch Upload: Disabled**. Compile the real sketch locally (its resulting private binary embeds the existing prototype credential):

   ```powershell
   .tools/arduino-cli/arduino-cli.exe compile --config-file .arduino/arduino-cli.yaml --fqbn esp32:esp32:nodemcu-32s:EraseFlash=none --build-path .arduino/build/pairing-response-fix firmware/CareLinkWearable
   ```

   Stop unless this full build succeeds. Never flash the placeholder `qa/` outputs or the ELF-only check.
3. You may then upload that successful private image, with the same partition settings and known board port:

   ```powershell
   .tools/arduino-cli/arduino-cli.exe upload --config-file .arduino/arduino-cli.yaml --fqbn esp32:esp32:nodemcu-32s:EraseFlash=none --port COMx --input-dir .arduino/build/pairing-response-fix firmware/CareLinkWearable
   .tools/arduino-cli/arduino-cli.exe monitor --config-file .arduino/arduino-cli.yaml --port COMx --config baudrate=115200
   ```

4. Confirm authenticated `unpaired` synchronization with the server's current generation, no continuing HTTP 200/schema failure, and the safe count-only discard diagnostic for the former-generation row **only after successful synchronization**. Capture/uploads remain paused while unpaired. Do not clear the queue yourself.
5. Confirm the full ID, six-digit server-issued code and non-expired countdown appear on OLED, with no overlap. Serial must not contain the code/body. Check offline hiding and automatic expiry renewal if practical.
6. Manually enter the OLED ID/code in the existing authorized CareLink pairing form. Expect detection on the healthy 20-second polling cycle plus request time, PAIRING COMPLETE for about two seconds, then normal screens without another reboot.
7. Confirm a new physical reading uploads under the current server generation/current patient. The former-generation pending row must not appear for that patient; inspect ownership evidence privately, not just Last contact.
8. Stop on any authentication, generation rollback, storage/queue, expiry, code leakage or sensor regression. Preserve configuration/data; do not erase, reprovision or downgrade after activation. Provide only sanitized failure categories/counts for further diagnosis.

## Later stages

Future work includes physical-device validation and broader PDF font coverage. Local caregiver PDF export is implemented above. Physical confirmed-fall upload remains a separate, explicitly authorized firmware stage. AI-generated push notifications, disease prediction, treatment recommendations and silent threshold changes are not part of this implementation.

All thresholds and alerts are prototype monitoring aids. They are not medically validated diagnostic criteria and do not establish a diagnosis.
