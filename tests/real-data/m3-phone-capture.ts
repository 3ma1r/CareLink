/**
 * Milestone 3 phone check: the caregiver taps the real Generate AI Analysis button in
 * Chrome on their Android phone (USB, adb reverse: phone localhost:4300 / :8787 -> this PC).
 * This script attaches to that phone tab through Chrome's DevTools socket
 * (adb forward tcp:9222 localabstract:chrome_devtools_remote), waits for the tap, then
 * records the exact response, readability checks and redacted screenshots.
 *
 *   node --experimental-strip-types tests/real-data/m3-phone-capture.ts
 * It never types, signs in or reads storage; the session token is never read or stored.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'

const CDP = 'http://127.0.0.1:9222'
const APP_ORIGIN = 'http://localhost:4300'
const ANALYSIS_URL = 'http://127.0.0.1:8787/v1/personal-analysis'
const LABEL = 'Recorded wearable readings analysed locally'
const RUN_REF =
  process.env.M3_RUN_REF ??
  `M3-${new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z')}`
const OUT = join('qa', 'chapter4', 'v2-personal-baseline-m3', RUN_REF)
const METRICS = ['heart_rate', 'spo2', 'temperature'] as const
const REDACT = ['.app-header', '.patient-card', '.page-heading', '.header-avatar', '.summary-grid']

type Json = Record<string, unknown>
interface Row {
  id: string
  check: string
  expected: string
  actual: string
  result: 'PASS' | 'FAIL' | 'PENDING' | 'RECORDED'
  evidence: string
}
const rows: Row[] = []
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
const write = (path: string, data: string | Buffer) => {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, data)
  return path
}
const file = (suffix: string) => join(OUT, `${RUN_REF}__${suffix}`)
const rel = (path: string) => relative(OUT, path).replace(/\\/g, '/')
const pass = (ok: boolean): Row['result'] => (ok ? 'PASS' : 'FAIL')
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const get = (value: unknown, ...path: string[]): unknown =>
  path.reduce<unknown>(
    (current, key) => (current && typeof current === 'object' ? (current as Json)[key] : undefined),
    value,
  )

class Cdp {
  private id = 0
  private pending = new Map<number, (message: Json) => void>()
  private listeners: ((message: Json) => void)[] = []
  private socket: WebSocket
  constructor(url: string) {
    this.socket = new WebSocket(url)
    this.socket.addEventListener('message', (event) => {
      const message = JSON.parse(String(event.data)) as Json
      if (typeof message.id === 'number') {
        this.pending.get(message.id)?.(message)
        this.pending.delete(message.id)
      } else this.listeners.forEach((listener) => listener(message))
    })
  }
  open() {
    return new Promise<void>((resolve, reject) => {
      this.socket.addEventListener('open', () => resolve())
      this.socket.addEventListener('error', () => reject(new Error('DevTools socket error')))
    })
  }
  send(method: string, params: Json = {}): Promise<Json> {
    const id = ++this.id
    this.socket.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) =>
      this.pending.set(id, (message) =>
        message.error
          ? reject(new Error(`${method}: ${JSON.stringify(message.error)}`))
          : resolve((message.result ?? {}) as Json),
      ),
    )
  }
  on(listener: (message: Json) => void) {
    this.listeners.push(listener)
  }
  async evaluate<T>(expression: string): Promise<T> {
    const result = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })
    return get(result, 'result', 'value') as T
  }
  close() {
    this.socket.close()
  }
}

async function findTab(): Promise<Json> {
  const deadline = Date.now() + 30 * 60_000
  let announced = false
  while (Date.now() < deadline) {
    try {
      const tabs = (await (await fetch(`${CDP}/json`)).json()) as Json[]
      const tab = tabs.find(
        (item) => item.type === 'page' && String(item.url).startsWith(APP_ORIGIN),
      )
      if (tab) return tab
    } catch {
      /* phone not attached yet */
    }
    if (!announced) {
      console.log('WAITING_FOR_PHONE_TAB')
      announced = true
    }
    await sleep(2000)
  }
  throw new Error('No phone tab on the test app within 30 minutes')
}

async function screenshot(cdp: Cdp, selector: string | null, path: string) {
  const clip = selector
    ? await cdp.evaluate<Json>(`(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.left + scrollX, y: r.top + scrollY, width: r.width, height: r.height, scale: 1 };
      })()`)
    : null
  const result = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    ...(clip ? { clip, captureBeyondViewport: true } : {}),
  })
  write(path, Buffer.from(String(result.data), 'base64'))
  return path
}

async function main() {
  mkdirSync(OUT, { recursive: true })
  const tab = await findTab()
  console.log('PHONE_TAB_FOUND')
  const cdp = new Cdp(String(tab.webSocketDebuggerUrl))
  await cdp.open()
  await cdp.send('Network.enable')
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')

  // Wait for the caregiver's own tap on Generate AI Analysis.
  let requestId = ''
  let authorizationSent = false
  let status = 0
  let tappedAt = 0
  let finished = false
  cdp.on((message) => {
    const params = (message.params ?? {}) as Json
    if (message.method === 'Network.requestWillBeSent') {
      const request = (params.request ?? {}) as Json
      if (request.url === ANALYSIS_URL && request.method === 'POST') {
        requestId = String(params.requestId)
        tappedAt = Date.now()
        authorizationSent = Object.keys((request.headers ?? {}) as Json).some(
          (key) => key.toLowerCase() === 'authorization',
        )
      }
    }
    if (message.method === 'Network.requestWillBeSentExtraInfo' && params.requestId === requestId)
      authorizationSent ||= Object.keys((params.headers ?? {}) as Json).some(
        (key) => key.toLowerCase() === 'authorization',
      )
    if (message.method === 'Network.responseReceived' && params.requestId === requestId)
      status = Number(get(params, 'response', 'status'))
    if (message.method === 'Network.loadingFinished' && params.requestId === requestId)
      finished = true
  })
  console.log('READY_TAP_GENERATE')
  const deadline = Date.now() + 30 * 60_000
  while (!finished && Date.now() < deadline) await sleep(500)
  if (!finished) throw new Error('No Generate AI Analysis request within 30 minutes')
  const roundTripMs = Date.now() - tappedAt
  const bodyResult = await cdp.send('Network.getResponseBody', { requestId })
  const raw = String(bodyResult.body)
  const body = JSON.parse(raw) as Json
  console.log('ANALYSIS_RECEIVED')
  await sleep(1500)

  // Readability on the phone (read-only DOM inspection; details expanded for the capture).
  const view = await cdp.evaluate<Json>(`(() => {
    const result = document.querySelector('.pb-result');
    if (!result) return { rendered: false };
    result.querySelectorAll('details').forEach((d) => { d.open = true; });
    const fonts = [...result.querySelectorAll('*')]
      .filter((el) => el.childNodes.length && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()))
      .map((el) => parseFloat(getComputedStyle(el).fontSize));
    const table = result.querySelector('.pb-table-scroll');
    const ua = navigator.userAgent;
    const chrome = (ua.match(/Chrome\\/(\\d+)/) || [])[1];
    const android = (ua.match(/Android (\\d+)/) || [])[1];
    return {
      rendered: result.getAttribute('aria-busy') === 'false',
      viewport: innerWidth + 'x' + innerHeight,
      dpr: devicePixelRatio,
      browser: 'Android ' + (android || '?') + ' / Chrome ' + (chrome || '?'),
      pageOverflowPx: document.documentElement.scrollWidth - innerWidth,
      resultOverflowPx: result.scrollWidth - result.clientWidth,
      minFontPx: Math.min(...fonts),
      tableScrolls: table ? table.scrollWidth > table.clientWidth + 1 : null,
      tableWidth: table ? table.scrollWidth + '/' + table.clientWidth : null,
      sourceNote: (result.querySelector('.pb-source') || {}).innerText || '',
      headline: (result.querySelector('.pb-headline') || {}).innerText || '',
      badges: Object.fromEntries(['heart_rate','spo2','temperature'].map((m) =>
        [m, (result.querySelector('.pb-metrics li[data-metric="' + m + '"] .badge') || {}).innerText || 'not shown'])),
      coverageShown: !!result.querySelector('.pb-coverage table'),
    };
  })()`)

  // Screenshots: result block, coverage close-up, and the phone view with personal areas hidden.
  // Clear focus first so the app's focus-only "Skip to content" link is not drawn over them.
  await cdp.evaluate(
    `document.activeElement && document.activeElement.blur && document.activeElement.blur()`,
  )
  const shotResult = await screenshot(cdp, '.pb-result', file('01-phone-result.png'))
  const shotCoverage = await screenshot(cdp, '.pb-coverage', file('02-phone-coverage-closeup.png'))
  await cdp.evaluate(`(() => {
    const style = document.createElement('style');
    style.id = 'm3-redact';
    style.textContent = ${JSON.stringify(REDACT.join(','))} + '{visibility:hidden !important}';
    document.head.appendChild(style);
    document.querySelector('.pb-result').scrollIntoView({ block: 'start' });
  })()`)
  await sleep(600)
  const shotPhone = await screenshot(cdp, null, file('03-phone-view-redacted.png'))
  await cdp.evaluate(`document.getElementById('m3-redact')?.remove()`)
  cdp.close()

  // Sanitized exchange.
  const ids = [
    String(get(body, 'scope', 'patientId') ?? ''),
    String(get(body, 'scope', 'deviceId') ?? ''),
  ].filter(Boolean)
  const scrub = (value: unknown): unknown =>
    typeof value === 'string'
      ? value === ids[0]
        ? '<patient - removed>'
        : value === ids[1]
          ? '<paired device - removed>'
          : value
      : Array.isArray(value)
        ? value.map(scrub)
        : value && typeof value === 'object'
          ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrub(v)]))
          : value
  const responseFile = write(
    file('04-phone-http-response.json'),
    JSON.stringify(
      {
        label: LABEL,
        runRef: RUN_REF,
        device: { browser: view.browser, viewport: view.viewport, devicePixelRatio: view.dpr },
        sanitization: [
          'patient and device identifiers replaced with placeholders',
          'Authorization header (caregiver session token) never read; only its presence recorded',
          'browser recorded as Android major version and Chrome major version only (no model)',
          'rawResponseBodySha256 is the SHA-256 of the exact response bytes',
        ],
        request: {
          method: 'POST',
          url: ANALYSIS_URL,
          origin: APP_ORIGIN,
          authorizationHeaderPresent: authorizationSent,
          body: { patientId: '<patient - removed>', deviceId: '<paired device - removed>' },
        },
        response: {
          status,
          phoneRoundTripMs: roundTripMs,
          rawBodySha256: sha(raw),
          body: scrub(body),
        },
      },
      null,
      2,
    ),
  )

  const fetchInfo = (body.fetch ?? {}) as Json
  const settings = (body.settings ?? {}) as Json
  const baseline = (settings.baseline ?? {}) as Json
  const coverage = (get(body, 'coverage', 'metrics') ?? {}) as Json
  const badges = (view.badges ?? {}) as Json
  rows.push({
    id: 'P1',
    check: 'Generate AI Analysis works when tapped on the phone',
    expected: 'tap sends one request with the caregiver session; 200; result rendered',
    actual: `HTTP ${status}; session header present: ${authorizationSent}; rendered: ${view.rendered}; ${roundTripMs} ms`,
    result: pass(status === 200 && authorizationSent && view.rendered === true),
    evidence: rel(shotResult),
  })
  rows.push({
    id: 'P2',
    check: 'Result labelled, with analysis and latest-measurement times, on the phone',
    expected: `"${LABEL}", "Analysis time", "Latest measurement"`,
    actual: String(view.sourceNote).replace(/\s+/g, ' ').trim(),
    result: pass(
      String(view.sourceNote).includes(LABEL) &&
        String(view.sourceNote).includes('Analysis time') &&
        String(view.sourceNote).includes('Latest measurement'),
    ),
    evidence: rel(shotResult),
  })
  rows.push({
    id: 'P3',
    check: 'Result and coverage readable at phone width',
    expected:
      'no page or result overflow; smallest text ≥ 10 px; coverage table shown (scrolls inside its own box if wider)',
    actual: `${view.browser}, ${view.viewport} @${view.dpr}x; page overflow ${view.pageOverflowPx} px; result overflow ${view.resultOverflowPx} px; smallest text ${view.minFontPx} px; coverage table ${view.coverageShown ? 'shown' : 'missing'}${view.tableScrolls ? `, scrolls sideways (${view.tableWidth} px)` : ', fits'}`,
    result: pass(
      Number(view.pageOverflowPx) <= 0 &&
        Number(view.resultOverflowPx) <= 0 &&
        Number(view.minFontPx) >= 10 &&
        view.coverageShown === true,
    ),
    evidence: rel(shotCoverage),
  })
  rows.push({
    id: 'P4',
    check: 'State the app actually shows on the phone',
    expected: 'recorded as shown',
    actual: `${String(view.headline).trim()} HR "${badges.heart_rate}", SpO₂ "${badges.spo2}", temperature "${badges.temperature}"; ${((body.findings ?? []) as Json[]).length} finding(s); latest measurement ${get(body, 'run', 'latestMeasurementAt')}; analysis ${get(body, 'run', 'cutoff')}`,
    result: 'RECORDED',
    evidence: rel(shotPhone),
  })
  rows.push({
    id: 'P5',
    check: 'Milestone 2 settings and complete read unchanged',
    expected: '7 d window; 100 bins on 7 dates; 1 h freshness; complete read = independent count',
    actual: `${settings.analysisWindowDays} d; ${baseline.minBins} bins on ${baseline.minDays} dates; freshness ${JSON.stringify(settings.freshnessHours)}; ${fetchInfo.uniqueRows} of ${fetchInfo.independentCount}, complete ${fetchInfo.complete}`,
    result: pass(
      settings.analysisWindowDays === 7 &&
        baseline.minBins === 100 &&
        baseline.minDays === 7 &&
        Object.values((settings.freshnessHours ?? {}) as Json).every((v) => v === 1) &&
        fetchInfo.complete === true,
    ),
    evidence: rel(responseFile),
  })

  const coverageLines = METRICS.map((metric) => {
    const item = (coverage[metric] ?? {}) as Json
    const counts = (item.readings36d ?? {}) as Json
    return `| ${metric} | ${item.latestReadingAt ?? '-'} | ${counts.good}/${counts.unstable}/${counts.missingInvalid} | ${item.eligibleBaselineBins} of 100 | ${item.distinctEligibleDays} of 7 | ${item.recentEligibleBins} | ${item.recentEvidence} | ${badges[metric]} |`
  })
  write(
    file('05-phone-coverage-table.md'),
    [
      `# Coverage shown on the phone - ${RUN_REF}`,
      '',
      `**${LABEL}.** Analysis ${get(body, 'run', 'cutoff')}; latest measurement ${get(body, 'run', 'latestMeasurementAt')}.`,
      '',
      '| Metric | Latest reading (UTC) | Good/unstable/missing (36 d) | Baseline bins | Baseline days | Recent bins (7 d) | Recent evidence | Shown on phone |',
      '|---|---|---|---|---|---|---|---|',
      ...coverageLines,
      '',
    ].join('\n'),
  )

  // Privacy scan.
  const texts = readdirSync(OUT)
    .filter((name) => /\.(json|md)$/.test(name))
    .map((name) => join(OUT, name))
  const problems: string[] = []
  for (const path of texts) {
    const text = readFileSync(path, 'utf8')
    for (const id of ids) if (text.includes(id)) problems.push(`${rel(path)}: identifier`)
    if (/eyJ[\w-]{10,}\.[\w-]{10,}/.test(text)) problems.push(`${rel(path)}: token`)
    if (/sb_(publishable|secret)_|supabase\.(co|in)/.test(text))
      problems.push(`${rel(path)}: key/url`)
    if (/[\w.+-]+@[\w-]+\.[a-z]{2,}/i.test(text)) problems.push(`${rel(path)}: email`)
    if (/"(latitude|longitude|gps_fix_at)"/.test(text)) problems.push(`${rel(path)}: location`)
  }
  rows.push({
    id: 'P6',
    check: 'Phone evidence free of names, account details, identifiers, tokens and locations',
    expected:
      'no matches; screenshots limited to the result or with header, greeting and patient card hidden',
    actual:
      problems.join('; ') ||
      `${texts.length} text files scanned, no matches; redacted: ${REDACT.join(' ')}`,
    result: pass(problems.length === 0),
    evidence: rel(shotPhone),
  })

  write(
    join(OUT, 'phone-rows.json'),
    JSON.stringify({ label: LABEL, runRef: RUN_REF, rows }, null, 2),
  )
  const files = readdirSync(OUT).map((name) => ({
    file: name,
    bytes: statSync(join(OUT, name)).size,
    sha256: sha(readFileSync(join(OUT, name))),
  }))
  write(join(OUT, 'phone-files.json'), JSON.stringify(files, null, 2))
  console.log(`DONE ${RUN_REF} ${rows.map((r) => `${r.id}:${r.result}`).join(' ')}`)
}

main().catch((error: unknown) => {
  console.error('CAPTURE_FAILED', error instanceof Error ? error.message : 'unknown error')
  process.exitCode = 1
})
