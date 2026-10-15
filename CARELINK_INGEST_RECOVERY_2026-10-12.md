# CareLink ingestion recovery — 12 October 2026

## Approved production deployment receipt

This receipt supersedes the pending-approval/local-only wording in the preserved investigation below. Physical measurement delivery still requires the watch's natural retries; synthetic database success is not physical recovery.

Applied ONLY `20261012183411_care_alert_generation_uniqueness` to `tztulntdpuhtnhwuzzvb` with explicit user approval. Before deployment, CLI dry-run listed exactly that file and no roles/seeds. The cached Supabase CLI 2.120.0 then applied it successfully with `db push --project-ref tztulntdpuhtnhwuzzvb --skip-vault --yes`. File SHA-256 remained `ae100807c63689d13bea9cd5c82cc9b9fa7de1651e8206615754f3944d21a2f6`.

The pre-deployment snapshot was captured at 22:49:17 GST; deployed-state preservation was verified at 22:50:12 GST on 12 October 2026. Local/remote history now matches on all 17 timestamps, including the exact approved timestamp/name. A final dry-run reports up-to-date with zero pending migrations.

### Deployed-state and preservation checks

- The open-vital-alert unique index now includes `pairing_generation`, retaining its original name and active/acknowledged predicate. No Edge Function was deployed; before/after function metadata is identical, including `device-ingest` v9.
- All four existing alerts have canonical generation values matching their source measurement; zero null snapshots. Hashes of every pre-existing alert field, including status and timestamps, match the baseline exactly. No historical alert was resolved, deleted or relabelled to the current generation.
- Notification delivery IDs remained exactly the same two IDs immediately after deployment and after all tests: zero deliveries created by the metadata backfill. The enqueue trigger remains AFTER INSERT, not UPDATE. Rollback-only synthetic tests also prove metadata-only updates and duplicate retries do not enqueue deliveries.
- All alert triggers are enabled. The current-alert view retains `security_invoker=true`. The new private trigger function is postgres-owned, SECURITY DEFINER with empty search_path, and executable only by postgres.
- Measurement, device, private pairing-state and credential fingerprints remain unchanged, as do existing RPC definitions, table grants, RLS/forced-RLS flags and policies. No credentials or health values were returned; comparisons used server-computed fingerprints and static results.
- The real device is still active, paired at generation 4, with a live credential and legacy ingestion disabled. The physical watch, queue and local credential storage were not accessed or modified.

### Rollback-only production verification

All fixtures were synthetic, every suite ended with ROLLBACK, and final checks found zero fixture users/devices. Uncommitted synthetic outbox records cannot be consumed by notification workers.

- `supabase/tests/ingest_generation_alert_regression.sql`: seven groups passed. Generation-4 five-row insertion beside an untouched generation-1 open alert; current-view isolation; five duplicate acknowledgements; former-generation rejection; same-generation unique violation; immutable alert generation; private-function/column/view privileges; owner and cross-caregiver alert RLS; and no deliveries from duplicate retries or metadata-only updates.
- `supabase/tests/ingest_contact_regression.sql`: nine groups passed. Five-row and single ingestion, null/per-metric quality, fractional rounding, duplicate handling, abnormal alert creation/update, ownership snapshots, privileged ACLs, authenticated contact without invented measurement freshness, cross-caregiver RLS and seven mixed-valid/invalid batch cases with no retained prefix.
- `supabase/tests/stage_3_security.sql` and `supabase/tests/oled_pairing_part_a.sql`: passed against the deployed schema, including credential isolation, owner/cross-owner access, generation transitions, batch generation atomicity and forced private RLS. Pairing/unpairing inside these tests affected synthetic devices ONLY and rolled back.
- Security/performance advisors match the pre-deployment baseline: three intentional deny-by-default private RLS INFO notices; one existing leaked-password-protection WARN; six unrelated AI foreign-key INFO notices; one existing unused push-index INFO notice. No unrelated remediation was applied. See [RLS notices](https://supabase.com/docs/guides/database/database-linter?lint=0008_rls_enabled_no_policy), [password protection](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection), [foreign-key indexes](https://supabase.com/docs/guides/database/database-linter?lint=0001_unindexed_foreign_keys), and [unused indexes](https://supabase.com/docs/guides/database/database-linter?lint=0005_unused_index).
- `git diff --check` passed. The enhanced untracked regression SQL/report were checked separately for trailing whitespace. Frontend/firmware/build dependencies were not changed; application suites listed below are prior local results, not a fresh full application run in this migration-only deployment.

Local edits in this deployment turn: this receipt and additional notification/alert-RLS assertions in `supabase/tests/ingest_generation_alert_regression.sql`. The approved migration file is unchanged. Existing unrelated worktree changes, including the pre-existing CLI version cache, were preserved. No commit or push.

### Safe physical recovery steps and remaining limitation

1. Briefly power on the existing watch near stable Wi-Fi, leaving its pairing, generation, credentials and queue untouched. Allow ONLY its normal automatic retries; do not replay batches manually.
2. Require successful HTTP 200 upload acknowledgements whose inserted-plus-duplicate count covers the batch, a decreasing pending queue without continued overflow, AND a genuinely new Dashboard measurement timestamp. Online/last-contact alone, or duplicate-only acknowledgements, do not establish new measurement delivery.
3. If upload errors or overflow continue, power off promptly to preserve remaining queued data. Share only sanitized HTTP status/error code/stage/field/reason/row index, queue counts, generation and approximate GST time; no credentials, full payloads or health values. Intermittent Wi-Fi remains a separate issue.

Natural upload recovery has not yet been observed because the watch was reported powered off. Previously overflow-dropped measurements are not restored by this migration. No queue clearing, unpairing, credential change, firmware flash or further deployment is required to begin this brief natural-retry check.

## Latest finding — generation uniqueness blocker reproduced and corrected locally

This section supersedes the earlier inconclusive investigation below. Nothing has been deployed. Physical delivery remains unverified.

### Established defect and production match

Part A made analysis read `private.carelink_current_alerts`, which hides prior-generation alerts, but left `care_alerts_one_open_vital_rule` unique on `(patient_id,device_id,rule_id,rule_version)` across ALL generations. A new generation's confirmed abnormal reading can therefore attempt to create an alert that the analyzer correctly cannot see, then collide with the historical alert in that index. The RPC's exception handler rolls the batch back and returns `INGEST_UNAVAILABLE`; v9 returns 503.

Read-only production inspection found exactly the matching condition: one open `temperature_low` alert sourced from generation 1 for the same patient/device now on generation 4, no current-generation open alerts, and the old cross-generation unique index. Only generation metadata, static rule labels and counts were returned; no queued payloads or health values were read. Trace correlation also linked 108 v9 503 responses to RPC HTTP 200 responses, including the originally supplied request. HTTP 200 here is transport success, not ingestion success.

The local reproduction uses only synthetic data and the migration-defined production functions. Before the fix, the regression failed with the static message `generation-four batch blocked by historical open alert`. Local-only, rollback-only instrumentation captured `SQLSTATE 23505`, constraint `care_alerts_one_open_vital_rule`, and verified zero generation-4 rows survived. All project function body fingerprints matched production; only the intentionally stubbed platform `rls_auto_enable` helper differed.

This establishes a concrete delivery-blocking defect matching production state. The historical invocation's raw exception was not retained, and no actual watch batch has been replayed; post-approval natural retries must still establish physical recovery.

The same synthetic collision against the migration-defined pre-diagnostics SQL returns `invalid_payload`, which the old Edge behavior reports as 400. Thus the diagnostics change can reclassify this existing failure as 503; it did not create the cross-generation index mismatch. This does not prove every historical physical 400 had this cause. A function-only rollback leaves the bad index in place and is not a delivery recovery.

### Smallest complete correction proposed for approval

Apply ONLY `supabase/migrations/20261012183411_care_alert_generation_uniqueness.sql` to project `tztulntdpuhtnhwuzzvb`, through the tracked transactional migration runner. Do NOT deploy any Edge Function, frontend or firmware. The previously deployed atomicity/contact migration remains in place; `device-ingest` v9 needs no code change for this correction.

Candidate SHA-256: `ae100807c63689d13bea9cd5c82cc9b9fa7de1651e8206615754f3944d21a2f6`.

The candidate:

- Adds `care_alerts.pairing_generation`, backfilled from each alert's immutable source measurement, never from the watch's current generation.
- Fails closed if source generation/ownership is unproven. Read-only production preflight found zero unknown generations or owner mismatches across the four existing alerts.
- Derives and protects the generation/ownership snapshot on new alerts with a private trigger function; no browser/service direct EXECUTE grant is added.
- Replaces the open-vital-alert unique index with the same invariant scoped by generation, preserving its name and predicate. Same-generation duplicates remain prohibited.
- Refreshes the private invoker-security current-alert view's column list without changing its filtering, owner or access permissions.

All SQL must run in one migration transaction. ADD COLUMN holds the alert-table lock; the lifecycle trigger is briefly disabled ONLY for the metadata backfill, then restored before commit, so existing status, timestamps, messages and every other old column remain byte-for-byte unchanged. No concurrent alert write can occur during that locked interval. Lock timeout is five seconds and statement timeout thirty seconds; an error rolls the transaction back. This metadata addition to four historical alerts is explicitly part of the requested approval, not an authorization to resolve/delete historical alerts or rewrite measurements.

Authentication, device status/revocation checks, generation 4, measurement ownership, RLS, RPC ACLs, timestamps/message IDs, validation, fractional HR rounding, null/per-metric quality, atomicity, duplicate handling and authenticated last-contact semantics are unchanged. No thresholds, sensor rules, alert severities, notification delivery behavior or AI algorithms change. The prior local handler hardening remains separate and is NOT included in the proposed production action.

### Local verification completed

- Started a fresh disposable PostgreSQL 17.6 cluster on `127.0.0.1:55441` using an approved outside-sandbox process; loaded all sixteen deployed migrations. No production credentials/data were loaded. Auth/cron/network shims are local-only and cannot send push requests.
- Before-fix generation regression failed as expected; safe local SQLSTATE/constraint reproduction identified the unique-index collision and whole-batch rollback.
- Candidate migration backfill tested transactionally with synthetic historical alerts: every old column, table ACL, RLS flags and lifecycle trigger state preserved.
- After-fix generation regression: five groups passed, including five-row insertion, five duplicate acknowledgements, old-generation rejection, unchanged historical alert, current-view isolation, synthetic outbox creation, same-generation uniqueness, immutable generation and private-function/browser permissions.
- Ingestion/contact suite: nine groups passed both with and without an active synthetic push subscription. Nullable SQL test comparisons were strengthened to `IS DISTINCT FROM`, so a missing success field cannot silently pass an assertion.
- Local Stage 3, OLED Part A, Stage 5A alert lifecycle/security and Stage 5B push/security suites passed. The full Stage 5A suite was run ONLY locally because its setup deletes all alerts inside its test transaction.
- All 101 unit tests passed; TypeScript, ESLint, Deno ingest check, secret scan (101 files, no matches) and `git diff --check` passed.
- Pre-diagnostics SQL collision reproduced separately in rollback; corrected index and current RPC restored automatically afterward.
- Repeatable before/after local checks were rerun successfully; zero synthetic devices remained. The disposable local PostgreSQL server was stopped afterward; its ignored QA data directory is retained for inspection, not deleted.
- Production advisor baseline, unchanged by this local-only work: three informational deny-by-default private RLS notices, one leaked-password-protection warning, six unrelated unindexed AI foreign keys and one unused push index. No advisor remediation was applied. See [RLS notices](https://supabase.com/docs/guides/database/database-linter?lint=0008_rls_enabled_no_policy), [password protection](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection), [foreign-key indexes](https://supabase.com/docs/guides/database/database-linter?lint=0001_unindexed_foreign_keys), and [unused indexes](https://supabase.com/docs/guides/database/database-linter?lint=0005_unused_index).

New/updated files this continuation: the candidate migration, `supabase/tests/ingest_generation_alert_regression.sql`, stricter assertions in `supabase/tests/ingest_contact_regression.sql`, `qa/ingest-recovery-local.mjs` (ignored local harness), and this report. No frontend, firmware or Edge source was changed in this continuation. Supabase skills guided the least-privilege and transactional backfill review.

### Approval and physical success criteria

Await explicit approval for the ONE migration above; no commit, push or automatic deployment. After approved application, verify the tracked migration, index definition, canonical generation backfill, unchanged historical columns, lifecycle trigger, RLS/ACLs and advisors before powering on the watch.

Then, with separately agreed brief physical retest, allow natural retries only. Require all of: HTTP 200 with inserted-plus-duplicate acknowledgements covering each batch, a decreasing pending queue without continued overflow, and a genuinely new Dashboard measurement timestamp—not just Online/last-contact freshness. A duplicate-only response or synthetic success is not proof of new physical delivery. Power off promptly if failures/overflow continue; retain the queue. No unpairing, credential changes, queue clearing/retagging, replay or firmware flash is needed for this correction.

## Earlier investigation record (superseded by the findings above)

## Decision

No deployment, migration, firmware change, real batch replay, or queue operation was performed in this investigation. Physical delivery is NOT established. Keep the watch powered off pending a separately approved retest.

The root cause of the reported physical HTTP 503 remains unproven. The original physical HTTP 400 also remains unproven. Do not present the local hardening below as a demonstrated recovery of either incident.

## Production evidence

- Project: `tztulntdpuhtnhwuzzvb`.
- Reported invocation: `2026-10-12T17:04:52Z`, request `01a13113-027a-72a5-8181-a9201fdc7ef4`, execution `4a1512b7-7258-4eec-94d6-e1db32fe8947`.
- Correlated function-edge log confirms v9, HTTP 503, `EDGE_FUNCTION_ERROR`, and 1025 ms duration.
- Correlated runtime events are Boot and Shutdown (EarlyDrop). No exception message or diagnostic rejection event was returned. EarlyDrop alone does not identify a cause.
- Official documentation says `EDGE_FUNCTION_ERROR` covers BOTH an unhandled error and an application 5xx response: https://supabase.com/docs/guides/functions/error-codes . Status, header and response length do not distinguish those cases.
- Remote readback still reports v9 ACTIVE, bundle SHA-256 `3248c6af6e06e3e94b486169af68d94cbe0909fc52102918dca9eab855f659dc`. The deployed source matches the previously approved bundle, not the local hardening in this investigation.

## Error paths and compatibility

The deployed handler explicitly returns 503 when the RPC returns an error or returns `INGEST_UNAVAILABLE`. The deployed SQL catches unexpected errors and returns that label without retaining their underlying detail. Errors attributed to an inserted row use bounded, allow-listed 400 diagnostics; analyzer errors are deliberately not attributed to a row.

The deployed handler also allows RPC/client initialization exceptions and diagnostic callback exceptions to escape. Those are reproducible local defects, but neither is linked to the reported physical invocation by the available logs.

RPC name/signature remains `public.ingest_carelink_measurements(text,text,text,jsonb)` with the four named arguments used by the handler. It remains SECURITY DEFINER, empty search_path, executable by postgres/service_role only. A live valid-shaped request with nonexistent synthetic credentials reached this path and returned the expected 401, rather than a missing-function/schema-cache failure. It did not authenticate or insert data.

The previous implementation accepted the same null/per-metric quality pattern. v9 adds row diagnostics and distinguishes unexpected backend errors as 503; the older SQL classified unexpected exceptions as invalid payload. Reclassification can explain a status change in principle, but is NOT proof that these two physical failures share a cause. Git HEAD is older than the exact v8 pairing-era bundle; an exact v8 artifact was not available through the connected latest-source API. A full v8 byte-for-byte comparison or safe rollback package is therefore not established.

## Local changes only

1. `supabase/functions/device-ingest/handler.ts`: isolate diagnostic sink failures; catch thrown RPC/client errors; emit only static `RPC_EXCEPTION`, `RPC_ERROR`, or `RPC_UNAVAILABLE` fault labels. Existing response bodies and validation remain unchanged. The new caught-error response is a sanitized 503, never a false acknowledgement.
2. `src/device/ingest-handler.test.ts`: four regression cases for throwing diagnostic sinks/RPCs; assert static fault labels for returned RPC errors.
3. `supabase/tests/ingest_contact_regression.sql`: add five abnormal good-temperature readings, duplicate retry, confirmed synthetic alert and existing-alert update coverage, all within the existing rollback transaction.
4. This investigation report.

Three initial injected-error regression tests failed on the original handler before the local correction, then passed afterward. These injections prove containment defects, not the physical incident's trigger.

No database migration or API signature change is needed for this hardening. Authentication, active/revoked checks, generation/ownership validation, immutable history, RLS, ranges, quality rules, timestamps, rounding and duplicate semantics are unchanged. The deployed atomicity/contact migration should NOT be rolled back. Blind function rollback is not recommended: it does not fix a database failure and would remove useful diagnostics without proven restoration.

## Verification

- Deno: `qa/deno-tool/package/deno.exe check --no-lock --node-modules-dir=none supabase/functions/device-ingest/index.ts` — passed.
- Unit tests: `node node_modules/vitest/vitest.mjs run src` — 101 passed across 17 files.
- Initial sandboxed Vitest launch failed with `Error: spawn EPERM` at esbuild process creation. One approved outside-sandbox run reproduced the three test failures; subsequent outside-sandbox runs passed after the fix. Application code was not altered to bypass the environment error.
- `npm run typecheck` and `npm run lint` — passed.
- Hosted synthetic-only, rollback-only `ingest_contact_regression.sql` — all nine groups passed: valid single/five readings, null metrics, fractional HR rounding, unstable finite metrics, abnormal temperature confirmation/update, duplicates, atomic rejection, timestamp/range/quality restrictions, generation gating, owner snapshots, authenticated contact, failed auth, RLS and RPC ACLs.
- Hosted rollback-only `stage_3_security.sql` and `oled_pairing_part_a.sql` — passed without SQL errors.
- Follow-up query confirms zero ingestion fixture devices remain; the real paired device remains active, generation 4, legacy ingestion disabled, active credential present.
- `node qa/secret-scan.mjs` — 100 files scanned, no secret matches.
- `git diff --check` — passed (existing LF/CRLF informational warnings only).
- No frontend/firmware code changed this turn; no frontend build, Playwright, firmware compilation or flash was needed or claimed.

Rollback fixtures and unauthenticated synthetic HTTP probes do not prove end-to-end physical delivery. Real records and queued payloads were not accessed or modified by these checks. Existing unrelated dirty work was preserved.

## Missing evidence and exact read-only next step

In the project's Logs Explorer, select UTC `2026-10-12T17:04:45Z` through `2026-10-12T17:05:05Z`. The unified logs connector can run this read-only query with that explicit window:

```sql
select source,
       log_attributes['event_type'] as event_type,
       log_attributes['reason'] as shutdown_reason,
       log_attributes['level'] as level,
       extract(event_message,
         '(ReferenceError|TypeError|SyntaxError|RangeError|InvalidWorkerCreation|WORKER_ERROR|BOOT_ERROR|INGEST_UNAVAILABLE|ingest_rejection)') as safe_category
from logs
where log_attributes['request_id']='01a13113-027a-72a5-8181-a9201fdc7ef4'
   or log_attributes['execution_id']='4a1512b7-7258-4eec-94d6-e1db32fe8947'
```

This investigation already performed equivalent correlation and found no exception detail. If Dashboard has additional execution detail, inspect it privately and share only an allow-listed error category, code, source file/line or static field/reason. Do not export raw headers, payloads, SQL error messages containing row values, health values or credentials. If no additional details exist, ask Supabase Support to correlate these IDs with runtime/platform diagnostics. Existing logs cannot reconstruct an RPC error that the SQL handler swallowed.

## Approval boundary and later physical retest

No proven recovery deployment is ready for approval. An optional, explicitly limited next action is approval to deploy ONLY `device-ingest` with the local containment/static-diagnostic hardening to this project, with NO migration. That would improve discrimination of future failures, not promise delivery restoration. It has not been deployed.

Only after a separately approved production action and physical retest: power on briefly, allow a natural retry of the original queued IDs/timestamps/generation, observe HTTP 200 and matching inserted-plus-duplicate acknowledgements with queue reduction, and confirm a genuinely new Dashboard measurement timestamp (not just last-contact Online). On another 503/400 or continued queue growth, power off promptly and retain the queue. Share only status, static stage/reason/field, bounded row index/count and generation metadata. Do not replay, clear, retag or reflash. A 200 containing only duplicates does not by itself prove a new reading arrived.
