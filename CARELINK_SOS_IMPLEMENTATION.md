# Physical SOS implementation - backend deployed, 9 November 2026

## Approved production backend deployment - 9 November 2026

The user explicitly authorized the documented SOS backend scope on main project `tztulntdpuhtnhwuzzvb`. Deployment completed with **only** migration `20261109092749_physical_sos_alerts.sql`, **device-sos v1** and **push-worker v3**. The CLI dry run listed that migration alone; apply used the explicit project ref and `--skip-vault`, with no roles/seeds, and a subsequent dry run reports up to date. The hosted ledger has the exact version/name. Migration SHA-256: `d147ad8d7d17b42948d60b9a3a2f077c69853a86e1b2f0ff51ba711679379ed8`.

`device-sos` became ACTIVE at **10:00:28 UTC / 14:00:28 GST**, bundle SHA-256 `2e57a02a13a3e94287150d6506530a562829db8f6692c644dd688db2a9eb4822`. `push-worker` advanced v2 -> ACTIVE v3 at **10:00:42 UTC / 14:00:42 GST**, bundle SHA-256 `97692a1a3b8e8790d0562ae4937920f14ad40529fd52ff198f4267951c527787`. Both retain `verify_jwt=false` and their in-function authentication. Retrieved deployed sources match all **8 SOS / 6 worker files exactly**; all three migration-defined function bodies match. Device-ingest v9, pairing-state v1, pair-device v6 and push-subscriptions v2 metadata/source bundle hashes are unchanged.

Post-deployment verification passed **23 synthetic rollback groups**: eight hosted SOS groups, eight ingestion/contact groups and seven existing generation-alert groups. The hosted SOS file is `supabase/tests/physical_sos_hosted.sql`; it targets only new synthetic fixture rows, never invokes Edge acceptance/HTTP, never invokes the broad push claim RPC, and never modifies production triggers. Its temporary event/alert/outbox rows remain uncommitted and invisible to the scheduled worker, then roll back. The ingestion/contact variant omits synthetic unpair; no unpair operation was run. The original local-only SOS suite's injected enqueue failure and global exhausted-lease claim were intentionally not run on production; their earlier local evidence remains valid.

Checks passed for duplicate/conflicting retries, old offline and unknown capture time, repeated independent presses, wrong/missing generation, wrong/revoked credentials, an initially unpaired synthetic device, immutable source generation, caregiver-only read/update, direct browser write denial, service-only RPC ACLs, forced private RLS, targeted leases and durable retry/backoff. Catalog checks confirm only status can be updated by authenticated caregivers. All public tables retain RLS. Existing table owners/ACLs/RLS, policies, column grants, ownership, pairing protocol, credentials, subscriptions, five pre-existing alerts and Cron fingerprints match pre-deployment. Every pre-existing function definition is unchanged except the approved source-generation trigger extension; its owner/ACL/security/search path are unchanged. **Zero persisted SOS events and zero test device fixtures remain.**

Live GET and unauthenticated POST smoke checks returned the expected 405/401 for both deployed functions, without device identity, credentials, SOS payload or worker secret. No accepted Edge event, authenticated worker invocation or verification notification send occurred. **125 application tests / 19 files** and standalone Deno checks also passed before publishing the exact source. No backend implementation source was edited for deployment; the new hosted SQL test and deployment documentation are the only additions in this deployment turn. Local QA receipt: ignored `qa/sos-production-deployment-receipt.json`.

Advisors retain the existing leaked-password-protection WARN and six unindexed-FK INFO findings. SOS adds one intentional owner-only, forced-RLS/no-policy INFO and two unused-index INFO notices for the new FK indexes; the prior unused push-index INFO remains. No advisor settings or unrelated schema were changed. See [password protection](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection), [default-deny RLS notice](https://supabase.com/docs/guides/database/database-linter?lint=0008_rls_enabled_no_policy), [FK indexes](https://supabase.com/docs/guides/database/database-linter?lint=0001_unindexed_foreign_keys) and [unused indexes](https://supabase.com/docs/guides/database/database-linter?lint=0005_unused_index).

**Stopped before frontend deployment and firmware flashing.** Existing ingestion, pairing, alert/subscription data and credentials were preserved. No real SOS event, notification send, unpair, queue clear, commit or push occurred. Physical sensor responsiveness, OLED/power-loss/heap and authorized phone receipt remain unverified. Earlier local preparation notes below are historical; their backend-not-deployed statements are superseded by this receipt.

## Local implementation record before production approval

Implemented in the main CareLink workspace (`Capstone`), with no dependency or lockfile changes. The initial Git working tree was clean. Production was inspected read-only; nothing was deployed, flashed, unpaired, cleared, committed or pushed. No real device endpoint was invoked and no real push notification was sent.

Two unrelated untracked images appeared during this run: `public/images/carelink-human-dark.png` and `public/images/carelink-human-light.png`. They were left untouched and are outside the SOS change list below.

## Behaviour and contracts

The physical button connects **D2 / GPIO 2 to GND**, using `INPUT_PULLUP`. A dedicated core-0 input task samples every 5 ms; 35 ms of stable low produces one event. A stable release rearms it. A button held through reboot must be released before another press counts. There is no SOS ISR.

The input task snapshots a new UUID, UTC capture time (or explicit unknown) and the last durably confirmed paired generation (or explicit unknown). It writes a checksum-validated fixed record into one of **32 slots in the separate `carelink-sos` NVS namespace**. It never evicts an older SOS. LittleFS/NVS are not formatted or cleared. Pairing metadata is read before attempting the vitals filesystem, so SOS can use a proven cached generation even if LittleFS is unavailable.

A separate core-0 HTTPS task sends pending SOS independently of the measurement uploader, vitals queue, pairing polling, measurement confirmation and AI. Neither NVS task holds its storage mutex during HTTP. Failed/unknown acknowledgements keep the original record. Only a parsed HTTP 200 with `acknowledged: true` and the exact event UUID removes that record. Retries keep the original UUID, capture timestamp and generation across restart. Temporary failures back off from 5 seconds to 5 minutes with jitter; authentication failures wait 15 minutes. HTTP 400/409 records stay retained and blocked for review; later slots can still send. A vitals queue full of 64 records or stuck on HTTP 400 does not gate SOS.

The Arduino loop reads state for OLED feedback: recording, durably queued, waiting for clock, sending, server acknowledged, retrying, blocked, unknown pairing, storage error or full. A new press refreshes the feedback even if its state matches the last press. The acknowledgement screen explicitly says **phone receipt unknown**. OLED work restores the previous I2C clock. SOS no longer shuts down the pulse sensor or abandons its measurement cycle.

Existing physical SOS Blynk logging and GSM messages remain. The virtual Blynk SOS retains its existing Blynk/GSM path and is not represented as a physical backend button event. GSM SMS commands now use one bounded eight-message, nonblocking queue, preserving the existing recipient, command order and waits while preventing SOS/fall/health commands from interleaving. Command completion does not claim SMS receipt. Sensor algorithms, thresholds, GPS parsing, pairing protocol and the original measurement queue policy remain unchanged.

`POST /functions/v1/device-sos` uses the existing device ID header and `Authorization: Device <permanent credential>`. Gateway JWT verification is false because authentication occurs in the RPC, as for the existing device endpoints. There are no new device secrets.

```json
{
  "event_id": "c5000000-0000-4000-8000-000000000001",
  "captured_at": null,
  "pairing_generation": 4
}
```

`captured_at` is either the original second-resolution UTC `YYYY-MM-DDTHH:mm:ssZ` or JSON null. The envelope rejects ownership fields, measurements and other additions. Known timestamps must be from November 2023 onward and no more than five minutes in the future at first acceptance. Old offline SOS events have no vitals 30-day expiry. Pairing generation must be a positive integer; firmware never sends an event with unknown generation.

The service-only `ingest_carelink_sos` RPC locks the same device row as pairing/unpair, validates active credentials/revocation/device status, then verifies current generation and ownership. It atomically inserts a private event, a critical active `care_alerts` row and the existing caregiver subscription outbox entries via the existing trigger. `(device_id,event_id)` makes retries idempotent; an altered capture time conflicts. Every deliberate accepted press creates its own alert without vital confirmation or cooldown. Any failure rolls back event, alert, push enqueue and contact update together.

The additive migration:

- Adds forced-RLS, owner-only `private.device_sos_events`, with immutable snapshots through the RPC and no direct browser/service-role table grant.
- Adds nullable unique `care_alerts.source_sos_event_id`, makes measurement source nullable, and enforces mutually exclusive SOS/fall/vital source shapes.
- Extends the existing source/generation trigger for SOS, preserving its definer, empty search path and ACL. Existing caregiver-only alert RLS and status-only update grants are preserved.
- Adds service-only `ingest_carelink_sos` and targeted `claim_carelink_sos_push_deliveries` RPCs.

After transaction commit, `device-sos` starts an immediate background dispatch targeted to that alert. It shares the scheduled worker's push encryption, leases, attempt counts, completion RPC, backoff and expired-endpoint handling. A failed kickoff, missing push configuration or runtime termination leaves durable pending/retryable/leased work for the existing worker; exhausted leases still recover through its existing claim RPC. Immediate dispatch handles up to 20 subscriptions; any remainder stays durable. Sends have a 15-second timeout. Push payload/lock-screen text remain fixed and generic; clicks still open `/alerts`.

The existing Alerts page maps stored SOS correctly, presents press time or explicitly labelled server receipt time, shows no invented measurements, and keeps acknowledgement/resolution actions. Reports use the same mapping and time distinction. Unknown capture time stays null in private evidence; `measurement_at` is used only as the existing alert ordering field, with `time_source=server_received` explicitly recorded and displayed.

## Exact changed files

| Area | Files |
| --- | --- |
| Firmware | `firmware/CareLinkWearable/CareLinkWearable.ino`, `CareLinkUploader.h`, `CareLinkPublicConfig.h`, **new** `CareLinkSos.h`, **new** `CareLinkSosPolicy.h` |
| Firmware verification | `firmware/CareLinkWearable/secret-pattern.test.mjs`, **new** `sos-policy.test.mjs`, **new** `tests/sos-policy.cpp` |
| Database | **new** `supabase/migrations/20261109092749_physical_sos_alerts.sql` |
| Edge | `supabase/config.toml`, **new** `supabase/functions/device-sos/{index,handler}.ts`, **new** `supabase/functions/push-worker/dispatch.ts`, `supabase/functions/push-worker/{index,worker}.ts`, `supabase/functions/_shared/webpush.ts` |
| Frontend/report | `src/lib/database.types.ts`, `src/data/demo.ts`, `src/alerts/alerts.ts`, `src/pages/Alerts.tsx`, `src/reports/report.ts` |
| App verification | `src/alerts/alerts.test.ts`, **new** `src/alerts/sos-view.test.tsx`, **new** `src/device/sos-handler.test.ts` |
| Local SQL verification | **new** `scripts/verify-sos-local.mjs`, **new** `supabase/tests/physical_sos.sql`, **new** `supabase/tests/physical_sos_hosted.sql`, **new** `supabase/tests/support/local-bootstrap.sql` |
| Documentation | `README.md`, `PROJECT_CONTEXT.md`, **new** `CARELINK_SOS_IMPLEMENTATION.md` |

`webpush.ts` only copies the existing HMAC byte buffers into concrete ArrayBuffers for current Deno type checking; cryptographic inputs/algorithm/payload are unchanged. No device-ingest, pairing Edge source, worker secret, subscription permission or scheduler configuration is changed.

## Verification receipts

- Fresh disposable localhost PostgreSQL 17 database: **all 18 migrations and all nine SQL regression suites passed**. These include AI, ingestion/contact, generation alerts, OLED pairing, Stage 2 RLS, Stage 3 security, Stage 5A alerts, Stage 5B push and physical SOS. All public tables have RLS; zero SOS fixtures remain after rollback. Local Auth/Cron/Vault/pg_net shims register scheduling only and cannot send notifications.
- New SQL checks cover old offline events, null clock, independent later presses, duplicate/conflicting retries, wrong/missing generation, wrong/revoked credentials, unpaired devices, ownership transfer, caregiver-only read/update, browser write denial, private ACL/RLS, targeted leases, wrong lease completion, durable retry/backoff, exhausted lease recovery and injected enqueue failure rolling back all writes.
- **125 Vitest tests / 19 files passed**, including SOS endpoint/auth/privacy, immediate dispatch ordering/failure, existing encrypted-push tests, stored SOS rendering and export. TypeScript and ESLint passed.
- **14 Playwright tests passed**: `tests/device.spec.ts` and `tests/carelink.spec.ts`. These use synthetic sample mode, including Alerts interactions, notification permission UX, offline PWA, pairing states, responsive routes and accessibility. Stored SOS-specific markup/time semantics are covered by the new React render tests, not a real backend browser session.
- Native C++ SOS policy/storage execution passed (2,047 assertions, including repeated hold samples), plus **56 existing native parser/body/protocol/diagnostic checks** and all **15 existing firmware payload/pairing/privacy contracts**. The actual shared C++ policy covers debounce, stable release, millis wrap, held-at-reboot, later presses, restart byte recovery, original UUID/time/generation, unknown metadata, full dedicated storage, corrupt/write-failed storage and exact-identity ACK deletion. Source checks verify no pulse shutdown/HTTP/storage/delay in the display SOS handler and no dependency on the vitals filesystem for cached SOS generation.
- The **complete flashable-format sanitized NodeMCU-32S firmware** compiled with Arduino CLI **1.5.1**, ESP32 core **2.0.17**, pinned installed libraries and `esp32:esp32:nodemcu-32s:EraseFlash=none`. Normal bootloader/partition/application conversion recipes ran, with no overrides. Application, bootloader and partition binaries exist under ignored `qa/firmware-build/sos-output/`. The partition CSV is byte-identical to the existing pinned default: app0/app1 each `0x140000`, NVS `0x5000`, filesystem `0x160000`. Final program use: **1,084,061 / 1,310,720 bytes (82%)**. Globals: **50,744 / 327,680 bytes (15%)**, leaving 276,936 bytes before runtime stacks/heap. QA binaries: application 1,090,640 bytes, bootloader 17,568 bytes, partitions 3,072 bytes. This is a complete build, not an ELF-only check.
- Normal production Vite/PWA build passed. Source/bundle and sanitized firmware/native artifact secret scans passed; whitespace check passed. Windows sandbox subprocess/PyInstaller restrictions required authorized normal execution for build/browser/SQL tools; no app workaround or toolchain change was introduced.

Reproduce locally, with the existing disposable QA PostgreSQL cluster running on `127.0.0.1:55441`:

```powershell
node scripts/verify-sos-local.mjs
npm run typecheck
npm run lint
npm run test -- --config qa/vitest-pairing.config.mjs --configLoader native
npm run test:e2e -- tests/device.spec.ts tests/carelink.spec.ts
npm run build
node firmware/CareLinkWearable/sos-policy.test.mjs
node firmware/CareLinkWearable/response-parsing.test.mjs
node firmware/CareLinkWearable/payload-contract.test.mjs
node firmware/CareLinkWearable/pairing-contract.test.mjs
node firmware/CareLinkWearable/secret-pattern.test.mjs
$env:DENO_DIR = Join-Path (Get-Location) 'qa/deno-cache'
& qa/deno-tool/package/deno.exe check --no-lock --node-modules-dir=none supabase/functions/device-sos/index.ts supabase/functions/push-worker/index.ts
```

The SQL runner creates a fresh `carelink_sos_<timestamp>` database, applies local shims and migrations, runs each suite as one protocol command and retains the database for review. It is hard-coded to localhost. Do not run broad SQL suites against production: older suites temporarily change whole-table alert/delivery state. QA tools/configuration under ignored `qa/` predate this task.

## Limits and required physical validation

No physical sensor, button, OLED, GPS, GSM, NVS power-cut, free-heap/stack or phone delivery result is claimed. Source/host checks establish that SOS no longer stops pulse acquisition and that SOS HTTP/persistence run away from the sensor loop; actual responsiveness still requires the controlled hardware checks below. The two new tasks reserve 20 KiB of stack in addition to the existing uploader stack. Simultaneous TLS sessions need a physical minimum-free-heap/stack check.

There is a short interval between debounce recognition and the NVS commit. A power cut before commit cannot guarantee retention; only the queued state claims durable storage. Full NVS, allocation failures or a full 32-slot SOS store are reported without deleting old SOS or vitals. The eight-message GSM queue can also fill and reports that separately. The existing vitals overflow/discard policies are unchanged.

An SOS captured without a proven pairing is retained with generation 0 and **cannot be automatically delivered**. Learning a later patient never retags it. Remotely changed/unpaired associations cause the original generation to reject and remain blocked. No cleanup/reassignment procedure is run here. A known pairing with an unknown clock can send after the real clock permits validated TLS, retaining null capture time. A server ACK, push-provider HTTP acceptance or GSM command completion never proves phone display or caregiver response.

## Backend deployment procedure (executed after approval)

Read-only inspection confirmed main project **`tztulntdpuhtnhwuzzvb`** has all 17 preceding migrations, including generation uniqueness. Before deployment it had device-ingest v9, pairing-state v1, pair-device v6, push-subscriptions v2 and push-worker v2, with no `device-sos` function. Its actual alert constraint names, forced RLS and generation trigger match the migration assumptions.

The commands below define the approved scope. After explicit approval, the migration was applied through this CLI; the two Edge Functions were deployed through the connected Supabase plugin using the same exact source and JWT settings. Receipts are above. Keep credentials in the existing secure local environment, never in command arguments or ESP32 source:

```powershell
$sosCli = 'C:/Users/3mair/Downloads/CareLink-Private/tools/supabase-2.121.0/supabase.exe'
& $sosCli migration list --project-ref tztulntdpuhtnhwuzzvb
& $sosCli db push --project-ref tztulntdpuhtnhwuzzvb --dry-run --skip-vault
# Proceed only if the dry run lists exactly 20261109092749_physical_sos_alerts.sql.
& $sosCli db push --project-ref tztulntdpuhtnhwuzzvb --skip-vault
& $sosCli functions deploy device-sos --project-ref tztulntdpuhtnhwuzzvb --no-verify-jwt --use-api
& $sosCli functions deploy push-worker --project-ref tztulntdpuhtnhwuzzvb --no-verify-jwt --use-api
& $sosCli migration list --project-ref tztulntdpuhtnhwuzzvb
```

Do not include roles/seeds/Vault changes or deploy all functions. The SOS function reuses the already configured project VAPID secrets; the existing worker secret stays server-only. Verify the two new RPC ACLs/search paths, private table forced RLS, unchanged alert policies, trigger definitions and migration receipt. Run hosted database advisors after the approved change. Use a controlled synthetic environment with fake push transport for active verification; do not invoke the production worker or create unsolicited real notifications. Publish the tested normal frontend build through the existing CareLink hosting process before relying on SOS rendering; this task did not publish it.

## Concrete build/flash steps — user-only, after backend and UI readiness

The QA images contain **placeholder secrets and must never be flashed**. Build a private image from the real sketch and its existing ignored `secrets.h`; do not edit provisioning/pairing or partition settings:

```powershell
.tools/arduino-cli/arduino-cli.exe compile --config-file .arduino/arduino-cli.yaml --fqbn esp32:esp32:nodemcu-32s:EraseFlash=none --build-path .arduino/build/physical-sos firmware/CareLinkWearable
# Stop unless the COMPLETE build succeeds, including bootloader/partition/application bins.
.tools/arduino-cli/arduino-cli.exe upload --config-file .arduino/arduino-cli.yaml --fqbn esp32:esp32:nodemcu-32s:EraseFlash=none --port COMx --input-dir .arduino/build/physical-sos firmware/CareLinkWearable
.tools/arduino-cli/arduino-cli.exe monitor --config-file .arduino/arduino-cli.yaml --port COMx --config baudrate=115200
```

Replace `COMx` with the known existing board port. Leave **Erase All Flash disabled**. Do not upload a filesystem image, erase NVS/LittleFS, unpair, clear queues, change partitions or downgrade generation-aware firmware.

With an explicitly agreed caregiver/test recipient and controlled environment, verify:

1. Release the button after boot, then press during activity, pulse prepare/warmup/sampling/results, home and pairing. Confirm immediate honest OLED feedback and exactly one event per stable press. Hold/bounce; release and press again. Reboot while held; it must not create an extra event before release.
2. During SOS HTTPS attempts, observe continuing pulse samples/beat updates, temperature, MPU/activity, GPS serial consumption and pairing screens. Measure heap and task stack headroom under concurrent vitals/SOS TLS. Confirm GSM/Blynk fallback still works without SMS command interleaving.
3. In synthetic hardware test configuration, exercise offline capture, restart, lost ACK/duplicate retry and a full/blocked vitals queue. Compare the original SOS UUID/time/generation before and after recovery without dumping secrets or actual health records. Verify a full SOS store reports failure and retains its old entries.
4. Use synthetic pairing/auth fixtures for changed generation, unpaired state, revoked credentials and caregiver isolation. Do not alter the real wearable's association or credentials for these tests. Unknown capture time must display server receipt time; unknown capture pairing must remain blocked.
5. With explicitly authorized test delivery only, verify the generic notification and click to `/alerts`, SOS presentation and caregiver lifecycle. Treat server acknowledgement separately from phone receipt. Do not clear a queue or fabricate vital measurements to make a test pass.

Supabase implementation references checked: [function security](https://supabase.com/docs/guides/functions/auth) and [database functions/permissions](https://supabase.com/docs/guides/database/functions).
