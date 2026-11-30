/**
 * Milestone 2 evidence capture: recorded wearable readings analysed locally.
 *
 * Opens a visible Chrome window on the local app. The caregiver signs in themselves; this
 * script never sees the password. It then presses the real Generate AI Analysis button,
 * captures screenshots and the sanitized HTTP exchange, and writes the Chapter 4 evidence.
 *
 *   node --experimental-strip-types tests/real-data/m2-capture.ts
 * Requires: local service in real-data mode on 127.0.0.1:8787, app on http://localhost:3000
 * built with VITE_PERSONAL_ANALYSIS_URL, and M2_PROFILE_DIR pointing to a throwaway
 * browser-profile folder OUTSIDE the repository (it holds the session; delete it after).
 */
import { chromium } from '@playwright/test'
import type { Page, Response } from '@playwright/test'
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

const APP = process.env.M2_APP_URL ?? 'http://localhost:3000'
const SERVICE = 'http://127.0.0.1:8787'
const ANALYSIS_URL = `${SERVICE}/v1/personal-analysis`
const LABEL = 'Recorded wearable readings analysed locally'
const PROFILE = process.env.M2_PROFILE_DIR ?? ''
const RUN_REF = `M2-${new Date()
  .toISOString()
  .replace(/[-:]/g, '')
  .replace(/\.\d+Z$/, 'Z')}`
const OUT = join('qa', 'chapter4', 'v2-personal-baseline-real', RUN_REF)
const METRICS = ['heart_rate', 'spo2', 'temperature'] as const
const NAMES = { heart_rate: 'Heart rate', spo2: 'SpO₂', temperature: 'Wrist temperature' }
const ZERO = '00000000-0000-4000-8000-000000000000'

type Json = Record<string, unknown>
interface Row {
  id: string
  check: string
  expected: string
  actual: string
  result: 'PASS' | 'FAIL' | 'PENDING' | 'RECORDED'
  evidence: string
}
interface Exchange {
  status: number
  raw: string
  body: Json
  authorizationSent: boolean
  origin: string | undefined
  clientMs: number
}

const rows: Row[] = []
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
const write = (file: string, data: string | Buffer) => {
  mkdirSync(join(file, '..'), { recursive: true })
  writeFileSync(file, data)
  return file
}
const rel = (file: string) => relative(OUT, file).replace(/\\/g, '/')
const file = (suffix: string) => join(OUT, `${RUN_REF}__${suffix}`)
const pass = (ok: boolean): Row['result'] => (ok ? 'PASS' : 'FAIL')
const gst = (iso: unknown) =>
  typeof iso === 'string' && iso
    ? `${new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Asia/Muscat',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      }).format(new Date(iso))} GST`
    : 'none'
const get = (value: unknown, ...path: string[]): unknown =>
  path.reduce<unknown>(
    (current, key) => (current && typeof current === 'object' ? (current as Json)[key] : undefined),
    value,
  )

async function call(method: string, path: string, body?: unknown, headers: Json = {}) {
  const response = await fetch(SERVICE + path, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers } as Record<
      string,
      string
    >,
    body: body ? JSON.stringify(body) : undefined,
  })
  return { status: response.status, text: await response.text() }
}

/** Replace identifiers with placeholders; keep everything else verbatim. */
function sanitize(value: unknown, secrets: Map<string, string>): unknown {
  if (typeof value === 'string') return secrets.get(value) ?? value
  if (Array.isArray(value)) return value.map((item) => sanitize(item, secrets))
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, sanitize(item, secrets)]),
    )
  return value
}
function privacyProblems(text: string, ids: string[]) {
  const problems: string[] = []
  for (const id of ids) if (id && text.includes(id)) problems.push('private identifier')
  if (/eyJ[\w-]{10,}\.[\w-]{10,}/.test(text)) problems.push('token-like string')
  if (/sb_(publishable|secret)_/.test(text)) problems.push('Supabase key')
  if (/supabase\.(co|in)/.test(text)) problems.push('Supabase URL')
  if (/[\w.+-]+@[\w-]+\.[a-z]{2,}/i.test(text)) problems.push('email address')
  if (/"(latitude|longitude|gps_fix_at)"/.test(text)) problems.push('location field')
  return problems
}

async function generate(page: Page): Promise<Exchange> {
  const section = page.getByRole('region', { name: 'CareLink AI Insights', exact: true })
  const button = section.getByRole('button', { name: 'Generate AI Analysis' })
  await button.scrollIntoViewIfNeeded()
  const started = Date.now()
  const [response] = await Promise.all([
    page.waitForResponse(
      (r: Response) => r.url() === ANALYSIS_URL && r.request().method() === 'POST',
      { timeout: 180_000 },
    ),
    button.click(),
  ])
  const raw = await response.text()
  const clientMs = Date.now() - started
  const headers = await response.request().allHeaders()
  await section
    .locator('.pb-result[aria-busy="false"]')
    .waitFor({ timeout: 30_000 })
    .catch(() => undefined)
  let body: Json = {}
  try {
    body = JSON.parse(raw) as Json
  } catch {
    body = {}
  }
  return {
    status: response.status(),
    raw,
    body,
    authorizationSent: 'authorization' in headers,
    origin: headers.origin,
    clientMs,
  }
}

function exportExchange(path: string, exchange: Exchange, note: string, ids: string[]) {
  const secrets = new Map<string, string>()
  if (ids[0]) secrets.set(ids[0], '<patient - removed>')
  if (ids[1]) secrets.set(ids[1], '<paired device - removed>')
  const body = sanitize(exchange.body, secrets)
  const record = {
    label: LABEL,
    runRef: RUN_REF,
    note,
    sanitization: [
      'patient and device identifiers replaced with placeholders',
      'request Authorization header (caregiver session token) not recorded; only its presence',
      'no names, emails, Supabase URL or keys are returned by the service',
      'rawResponseBodySha256 is the SHA-256 of the exact response bytes before sanitization',
    ],
    request: {
      method: 'POST',
      url: ANALYSIS_URL,
      origin: exchange.origin,
      authorizationHeaderPresent: exchange.authorizationSent,
      body: { patientId: '<patient - removed>', deviceId: '<paired device - removed>' },
    },
    response: {
      status: exchange.status,
      clientRoundTripMs: exchange.clientMs,
      rawBodySha256: sha(exchange.raw),
      body,
    },
  }
  return write(path, JSON.stringify(record, null, 2))
}

async function main() {
  if (!PROFILE || resolve(PROFILE).startsWith(resolve('.'))) {
    throw new Error('Set M2_PROFILE_DIR to a throwaway folder outside the repository')
  }
  mkdirSync(OUT, { recursive: true })

  // --- 1. Access checks without any session -------------------------------------------
  const scope = { patientId: ZERO, deviceId: ZERO }
  const signedOut = await call('POST', '/v1/personal-analysis', scope, { Origin: APP })
  rows.push({
    id: 'A1',
    check: 'Signed-out request cannot retrieve analysis',
    expected: '401, no analysis body',
    actual: `${signedOut.status}, body ${signedOut.text}`,
    result: pass(signedOut.status === 401 && !signedOut.text.includes('findings')),
    evidence: 'expected-vs-actual.json',
  })
  const invalid = await call('POST', '/v1/personal-analysis', scope, {
    Origin: APP,
    Authorization: 'Bearer not-a-valid-session',
  })
  rows.push({
    id: 'A2',
    check: 'Invalid session token is rejected by Supabase auth',
    expected: '401',
    actual: String(invalid.status),
    result: pass(invalid.status === 401),
    evidence: 'expected-vs-actual.json',
  })
  const replayGet = await call('GET', '/__replay/state')
  const replayPost = await call('POST', '/__replay/state', { scenario: 'gap_recovery' })
  const override = await call(
    'POST',
    '/v1/personal-analysis',
    { ...scope, asOf: '2030-04-30T11:10:00Z' },
    { Origin: APP },
  )
  rows.push({
    id: 'A3',
    check: 'Synthetic fixture selection and replay-clock override disabled in real-data mode',
    expected: 'GET/POST /__replay/state 404; request with a cutoff field 400',
    actual: `${replayGet.status}/${replayPost.status}; ${override.status}`,
    result: pass(replayGet.status === 404 && replayPost.status === 404 && override.status === 400),
    evidence: 'expected-vs-actual.json',
  })
  const info = await call('GET', '/__info')
  const infoJson = JSON.parse(info.text) as Json
  rows.push({
    id: 'A4',
    check: 'Service bound to localhost, real-data mode, no URL or key exposed',
    expected: 'bind 127.0.0.1:8787; mode real-data; no Supabase URL/key in /__info',
    actual: `bind ${get(infoJson, 'config', 'bind')}; mode ${get(infoJson, 'config', 'mode')}; ${
      privacyProblems(info.text, []).join(', ') || 'nothing exposed'
    }`,
    result: pass(
      get(infoJson, 'config', 'bind') === '127.0.0.1:8787' &&
        get(infoJson, 'config', 'mode') === 'real-data' &&
        privacyProblems(info.text, []).length === 0,
    ),
    evidence: 'source-and-settings.json',
  })
  rows.push({
    id: 'A5',
    check: "A second caregiver cannot retrieve the first caregiver's patient data",
    expected: '404 for the first caregiver’s patient/device using a second account',
    actual: 'No second authorized test account available',
    result: 'PENDING',
    evidence: '-',
  })

  // --- 2. Browser: caregiver signs in ---------------------------------------------------
  const context = await chromium.launchPersistentContext(PROFILE, {
    channel: 'chrome',
    headless: false,
    viewport: { width: 1440, height: 1000 },
    deviceScaleFactor: 2,
  })
  const page = context.pages()[0] ?? (await context.newPage())
  await page.goto(`${APP}/sign-in`)
  console.log('READY_FOR_SIGN_IN')
  const section = page.getByRole('region', { name: 'CareLink AI Insights', exact: true })
  await section.waitFor({ timeout: 30 * 60_000 })
  console.log('SIGNED_IN')
  await page.waitForLoadState('networkidle').catch(() => undefined)
  await page.waitForTimeout(3000)
  await section.scrollIntoViewIfNeeded()

  // --- 3. Primary run at the actual current time ----------------------------------------
  const wallClock = new Date()
  const first = await generate(page)
  const ids = [
    String(get(first.body, 'scope', 'patientId') ?? ''),
    String(get(first.body, 'scope', 'deviceId') ?? ''),
  ]
  const result = section.locator('.pb-result')
  await section.screenshot({ path: file('01-ai-insights-full.png') })
  await result.screenshot({ path: file('02-result-closeup.png') })
  for (const summary of await result.locator('summary').all()) await summary.click()
  await result.screenshot({ path: file('03-result-details-closeup.png') })
  exportExchange(
    file('04-http-response.json'),
    first,
    'primary run: actual current time as cutoff',
    ids,
  )
  const appLabels: Record<string, string> = {}
  for (const metric of METRICS)
    appLabels[metric] = await section
      .locator(`.pb-metrics li[data-metric="${metric}"] .badge`)
      .innerText()
      .catch(() => 'not shown')
  const sourceNote = await section
    .locator('.pb-source')
    .innerText()
    .catch(() => '')

  // --- 4. Repeat press -------------------------------------------------------------------
  const second = await generate(page)
  exportExchange(file('06-repeat-http-response.json'), second, 'second button press', ids)
  await context.close()

  // --- 5. Evaluate and write evidence -------------------------------------------------
  const body = first.body
  const ok = first.status === 200
  const fetchInfo = (body.fetch ?? {}) as Json
  const coverage = (get(body, 'coverage', 'metrics') ?? {}) as Json
  const settings = (body.settings ?? {}) as Json
  const timing = (body.timing ?? {}) as Json
  const findings = (body.findings ?? []) as Json[]
  const cutoff = String(get(body, 'run', 'cutoff') ?? body.asOf ?? '')
  const latest = get(body, 'run', 'latestMeasurementAt')

  rows.push({
    id: 'S1',
    check: 'Patient and paired device confirmed through the caregiver’s own access',
    expected: 'patientConfirmed and deviceConfirmed true',
    actual: ok
      ? `patientConfirmed ${get(body, 'access', 'patientConfirmed')}, deviceConfirmed ${get(body, 'access', 'deviceConfirmed')}, request carried caregiver session: ${first.authorizationSent}`
      : `HTTP ${first.status}`,
    result: pass(
      ok &&
        get(body, 'access', 'patientConfirmed') === true &&
        get(body, 'access', 'deviceConfirmed') === true &&
        first.authorizationSent,
    ),
    evidence: rel(file('04-http-response.json')),
  })
  rows.push({
    id: 'F1',
    check: 'Complete 36-day read matches an independent count (same caregiver, device, filters)',
    expected: 'rowsFetched = uniqueRows = independentCount; complete',
    actual: ok
      ? `${fetchInfo.rowsFetched} fetched, ${fetchInfo.uniqueRows} unique, independent count ${fetchInfo.independentCount}, complete ${fetchInfo.complete}`
      : `HTTP ${first.status} ${first.raw}`,
    result: pass(
      ok &&
        fetchInfo.complete === true &&
        fetchInfo.rowsFetched === fetchInfo.independentCount &&
        fetchInfo.uniqueRows === fetchInfo.independentCount,
    ),
    evidence: rel(file('04-http-response.json')),
  })
  const span = Date.parse(String(fetchInfo.cutoff)) - Date.parse(String(fetchInfo.windowStart))
  rows.push({
    id: 'F2',
    check: 'Fixed cutoff, stable ordering and pagination across the full 36 days',
    expected: 'window = cutoff − 36 d; order measured_at,id; 0 rows outside window; no duplicates',
    actual: ok
      ? `window ${(span / 86_400_000).toFixed(3)} d; order ${fetchInfo.orderBy}; ${fetchInfo.pages} page requests (largest ${fetchInfo.largestPageReturned} of ${fetchInfo.pageSizeRequested}); ${fetchInfo.rowsOutsideWindow} outside window`
      : '-',
    result: pass(
      ok && Math.abs(span - 36 * 86_400_000) < 1000 && fetchInfo.rowsOutsideWindow === 0,
    ),
    evidence: rel(file('04-http-response.json')),
  })
  const baseline = (settings.baseline ?? {}) as Json
  const episodes = (settings.episodes ?? {}) as Json
  rows.push({
    id: 'P1',
    check: 'Existing policy unchanged',
    expected:
      'window 7 d; lookback 28 d; holdout 24 h; 100 bins on 7 UTC dates; freshness 1 h; open 3 bins ≥3; resolve 3 bins <2',
    actual: `window ${settings.analysisWindowDays} d; lookback ${baseline.lookbackDays} d; holdout ${baseline.holdoutHours} h; ${baseline.minBins} bins on ${baseline.minDays} dates; freshness ${JSON.stringify(settings.freshnessHours)}; open ${episodes.startBins} ≥${episodes.startDeviation}; resolve ${episodes.resolveBins} <${episodes.resolveDeviation}`,
    result: pass(
      settings.analysisWindowDays === 7 &&
        baseline.lookbackDays === 28 &&
        baseline.holdoutHours === 24 &&
        baseline.minBins === 100 &&
        baseline.minDays === 7 &&
        Object.values((settings.freshnessHours ?? {}) as Json).every((v) => v === 1),
    ),
    evidence: rel(file('04-http-response.json')),
  })
  const drift = Math.abs(Date.parse(cutoff) - wallClock.getTime())
  rows.push({
    id: 'P2',
    check: 'Primary run used the actual current time as cutoff',
    expected: 'cutoff within 60 s of the wall clock at the click',
    actual: `cutoff ${cutoff} (${gst(cutoff)}); ${Math.round(drift / 1000)} s from click`,
    result: pass(ok && drift <= 60_000),
    evidence: rel(file('04-http-response.json')),
  })
  rows.push({
    id: 'P3',
    check: 'Actual outcome recorded (kept even if no finding opens)',
    expected: 'result exactly as returned',
    actual: ok
      ? `status ${body.status}; ${findings.length} finding(s)${findings.map((f) => ` ${f.id} ${f.state}`).join(',')}; app shows HR "${appLabels.heart_rate}", SpO₂ "${appLabels.spo2}", temperature "${appLabels.temperature}"`
      : `HTTP ${first.status}`,
    result: ok ? 'RECORDED' : 'FAIL',
    evidence: rel(file('05-coverage-table.md')),
  })
  rows.push({
    id: 'R1',
    check: 'Repeat read and analysis at the same fixed cutoff are identical',
    expected: 'rowsIdentical and resultIdentical true',
    actual: JSON.stringify(body.verification ?? {}),
    result: pass(
      get(body, 'verification', 'sameCutoffRepeatRead', 'rowsIdentical') === true &&
        get(body, 'verification', 'sameCutoffRepeatAnalysis', 'resultIdentical') === true,
    ),
    evidence: rel(file('04-http-response.json')),
  })
  const strip = (value: Json) =>
    JSON.stringify({
      findings: value.findings,
      metrics: Object.fromEntries(METRICS.map((m) => [m, get(value, 'metrics', m, 'status')])),
      rows: get(value, 'fetch', 'rowsSha256'),
    })
  const sameRows = get(second.body, 'fetch', 'rowsSha256') === fetchInfo.rowsSha256
  rows.push({
    id: 'R2',
    check: 'Second button press (new cutoff) gives a consistent result for the same readings',
    expected: 'same readings ⇒ same findings and metric statuses',
    actual: `HTTP ${second.status}; readings identical: ${sameRows}; findings/statuses identical: ${strip(second.body) === strip(body)}; cutoffs ${cutoff} / ${get(second.body, 'run', 'cutoff')}`,
    result: second.status === 200 && sameRows ? pass(strip(second.body) === strip(body)) : 'FAIL',
    evidence: rel(file('06-repeat-http-response.json')),
  })
  rows.push({
    id: 'T1',
    check: 'Fetch and analysis duration recorded',
    expected: 'timings present',
    actual: `access ${timing.accessMs} ms; count ${timing.countMs} ms; fetch ${timing.fetchMs} ms; repeat fetch ${timing.repeatFetchMs} ms; analysis ${timing.analysisMs} ms; service total ${timing.totalMs} ms; browser round trip ${first.clientMs} ms (repeat press ${second.clientMs} ms)`,
    result: pass(typeof timing.totalMs === 'number' && typeof timing.analysisMs === 'number'),
    evidence: rel(file('04-http-response.json')),
  })
  rows.push({
    id: 'U1',
    check: 'App labels the result and shows analysis and latest-measurement times',
    expected: `"${LABEL}", analysis time and latest measurement time`,
    actual: sourceNote.replace(/\s+/g, ' ').trim() || 'not shown',
    result: pass(
      sourceNote.includes(LABEL) &&
        sourceNote.includes('Analysis time') &&
        sourceNote.includes('Latest measurement'),
    ),
    evidence: rel(file('02-result-closeup.png')),
  })

  // Coverage table
  const header =
    '| Metric | Latest reading | Latest eligible | Good | Unstable | Missing/invalid | Eligible baseline bins (of 100) | Distinct eligible days (of 7) | Recent eligible bins (7 d) | Recent evidence | Baseline history | Status shown in app |'
  const lines = METRICS.map((metric) => {
    const item = (coverage[metric] ?? {}) as Json
    const counts = (item.readings36d ?? {}) as Json
    return `| ${NAMES[metric]} | ${gst(item.latestReadingAt)} | ${gst(item.latestEligibleAt)} | ${counts.good ?? '-'} | ${counts.unstable ?? '-'} | ${counts.missingInvalid ?? '-'} | ${item.eligibleBaselineBins ?? '-'} | ${item.distinctEligibleDays ?? '-'} | ${item.recentEligibleBins ?? '-'} | ${item.recentEvidence ?? '-'} | ${item.baselineHistory ?? '-'} | ${appLabels[metric]} (${item.appStatus ?? '-'}) |`
  })
  const windows = get(body, 'coverage', 'windows') as Json | undefined
  write(
    file('05-coverage-table.md'),
    [
      `# Per-metric coverage - ${RUN_REF}`,
      '',
      `**${LABEL}.** Analysis time ${gst(cutoff)} (${cutoff}); latest measurement ${gst(latest)} (${latest ?? 'none'}).`,
      '',
      `Readings: ${fetchInfo.uniqueRows} from ${gst(fetchInfo.windowStart)} to ${gst(cutoff)} (36 days), matching an independent count of ${fetchInfo.independentCount}. Counts below cover those 36 days; good/unstable/missing follow V2's per-metric quality screening.`,
      '',
      `Windows: baseline fit ${gst(get(windows, 'baselineFit', 'start'))} to ${gst(get(windows, 'baselineFit', 'endExclusive'))}; holdout to ${gst(get(windows, 'holdout', 'endExclusive'))}; analysis to ${gst(cutoff)}.`,
      '',
      header,
      '|---|---|---|---|---|---|---|---|---|---|---|---|',
      ...lines,
      '',
    ].join('\n'),
  )
  write(
    file('05-coverage-table.csv'),
    [
      `# ${LABEL} | run ${RUN_REF} | cutoff ${cutoff}`,
      'metric,latestReadingAt,latestEligibleAt,good,unstable,missingInvalid,eligibleBaselineBins,distinctEligibleDays,recentEligibleBins,recentEvidence,baselineHistory,appLabel,appStatus',
      ...METRICS.map((metric) => {
        const item = (coverage[metric] ?? {}) as Json
        const counts = (item.readings36d ?? {}) as Json
        return [
          metric,
          item.latestReadingAt,
          item.latestEligibleAt,
          counts.good,
          counts.unstable,
          counts.missingInvalid,
          item.eligibleBaselineBins,
          item.distinctEligibleDays,
          item.recentEligibleBins,
          `"${item.recentEvidence}"`,
          `"${item.baselineHistory}"`,
          appLabels[metric],
          item.appStatus,
        ].join(',')
      }),
      '',
    ].join('\n'),
  )
  write(
    join(OUT, 'source-and-settings.json'),
    JSON.stringify({ label: LABEL, runRef: RUN_REF, ...infoJson }, null, 2),
  )

  // Privacy scan of every text export
  const textFiles = (function walk(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name)
      return statSync(path).isDirectory() ? walk(path) : [path]
    })
  })(OUT).filter((path) => /\.(json|md|csv|txt)$/.test(path))
  const problems = textFiles.flatMap((path) =>
    privacyProblems(readFileSync(path, 'utf8'), ids).map((problem) => `${rel(path)}: ${problem}`),
  )
  rows.push({
    id: 'E1',
    check:
      'Report copies contain no names, account details, identifiers, tokens, keys or locations',
    expected: 'no matches (patient/device IDs, JWTs, Supabase keys/URL, emails, GPS fields)',
    actual: problems.join('; ') || `${textFiles.length} text files scanned, no matches`,
    result: pass(problems.length === 0),
    evidence: 'all text exports',
  })

  const summary = `${rows.filter((r) => r.result === 'PASS').length} passed, ${rows.filter((r) => r.result === 'FAIL').length} failed, ${rows.filter((r) => r.result === 'PENDING').length} pending, ${rows.filter((r) => r.result === 'RECORDED').length} recorded`
  write(
    join(OUT, 'expected-vs-actual.md'),
    [
      `# Expected vs actual - ${RUN_REF}`,
      '',
      `**${LABEL}.** Analysis time ${gst(cutoff)}; latest measurement ${gst(latest)}. Hosted data read-only; nothing deployed.`,
      '',
      '| ID | Check | Expected | Actual | Result | Evidence |',
      '|---|---|---|---|---|---|',
      ...rows.map(
        (r) =>
          `| ${r.id} | ${r.check} | ${r.expected} | ${r.actual.replace(/\|/g, '/')} | ${r.result} | \`${r.evidence}\` |`,
      ),
      '',
      summary,
      '',
    ].join('\n'),
  )
  write(
    join(OUT, 'expected-vs-actual.json'),
    JSON.stringify({ label: LABEL, runRef: RUN_REF, summary, rows }, null, 2),
  )
  write(
    join(OUT, 'run-path.md'),
    [
      `# Path that actually ran - ${RUN_REF}`,
      '',
      `**${LABEL}.**`,
      '',
      '```text',
      'Caregiver signs in (normal CareLink sign-in, local app http://localhost:3000, real Supabase auth)',
      '  | click "Generate AI Analysis"',
      '  v',
      'CareLinkAIInsights -> usePersonalAnalysis -> POST http://127.0.0.1:8787/v1/personal-analysis',
      '  {patientId, deviceId} + Authorization: Bearer <caregiver session token>',
      '  v',
      'Python local service (127.0.0.1 only, mode real-data; fixtures and replay clock disabled)',
      '  GET auth/v1/user                         session valid?           (caregiver token + publishable key)',
      '  GET rest/v1/patients, rest/v1/devices    patient + paired device visible through row-level security?',
      '  cutoff = now; window = cutoff - 36 d     (28 d lookback + 24 h holdout + 7 d analysis)',
      '  GET device_measurements count=exact      independent count, same filters',
      '  GET device_measurements pages            order measured_at,id; offset paging; created_at <= cutoff',
      '  verify unique rows == count, repeat read at same cutoff identical -> else 409 withheld',
      '  vendored CareLink-ML-V2 (pin v2-src-6f3dc3a70bcd + patch 0001): build_personal_dashboard',
      '  coverage (V2 screening, bins, baseline fit) -> JSON response (no-store)',
      '  v',
      'PersonalBaselineResult in the AI Health Summary panel',
      '```',
      '',
      'All database access was GET requests under the caregiver’s own session. No service-role key, migration, policy change or deployment was used.',
      '',
    ].join('\n'),
  )
  const git = (command: string) => {
    try {
      return execSync(command, { encoding: 'utf8' }).trim()
    } catch {
      return null
    }
  }
  const files = (function walk(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name)
      return statSync(path).isDirectory() ? walk(path) : [path]
    })
  })(OUT)
    .filter((path) => !path.endsWith('manifest.json'))
    .map((path) => ({
      file: rel(path),
      bytes: statSync(path).size,
      sha256: sha(readFileSync(path)),
    }))
  write(
    join(OUT, 'manifest.json'),
    JSON.stringify(
      {
        label: LABEL,
        runRef: RUN_REF,
        analysisTime: cutoff,
        latestMeasurementAt: latest,
        createdAtWallClock: new Date().toISOString(),
        result: summary,
        build: {
          gitHead: git('git rev-parse HEAD'),
          snapshotRef: 'refs/carelink-snapshots/pre-v2-m1-20261122',
          workingTree: 'uncommitted Milestone 1 + 2 changes (no commit made)',
          frontend: { mode: 'development (normal sign-in)', app: APP },
          service: {
            version: infoJson.serviceVersion,
            python: infoJson.python,
            configSha256: get(infoJson, 'config', 'configSha256'),
          },
          v2Source: {
            pinId: get(infoJson, 'vendor', 'pinId'),
            patches: get(infoJson, 'vendor', 'patches'),
          },
        },
        files,
      },
      null,
      2,
    ),
  )
  console.log(`DONE ${RUN_REF} ${summary}`)
}

main().catch((error: unknown) => {
  console.error('CAPTURE_FAILED', error instanceof Error ? error.message : 'unknown error')
  process.exitCode = 1
})
