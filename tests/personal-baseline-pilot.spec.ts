/**
 * Milestone 1: V2 personal-baseline pilot, local synthetic replay, with Chapter 4 evidence.
 * SYNTHETIC TEST - NOT REAL PATIENT DATA. Run with:
 *   npx playwright test --config playwright.personal-pilot.config.ts
 */
import { expect, test } from '@playwright/test'
import type { APIRequestContext, Locator, Page, Response } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'

const PILOT_RUN = process.env.CARELINK_PERSONAL_PILOT_E2E === '1'
test.skip(!PILOT_RUN, 'Runs only with playwright.personal-pilot.config.ts')
test.describe.configure({ mode: 'serial' })

const SERVICE = 'http://127.0.0.1:8787'
const ANALYSIS_URL = `${SERVICE}/v1/personal-analysis`
const LABEL = 'SYNTHETIC TEST - NOT REAL PATIENT DATA'
const EPISODE = 'heart_rate:high:1903777200'
const RUN_REF =
  process.env.CARELINK_RUN_REF ??
  `M1-${new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z')}`
const OUT = join('qa', 'chapter4', 'v2-personal-baseline', RUN_REF)
const EP_TAG = EPISODE.replace(/:/g, '-')

type MetricKey = 'heart_rate' | 'spo2' | 'temperature'
interface Finding {
  id: string
  state: string
  startTime: string | null
  openedAt: string | null
  lastObservedAt: string | null
  resolvedAt: string | null
  value: number
  baseline: number
  signedDelta: number
  bins: number
}
interface MetricResult {
  status: string
  quality: string
  reasonCodes: string[]
  trend: { status: string; reasonCodes: string[]; eligibleBins: number; coverageHours: number }
}
interface AnalysisBody {
  requestId: string
  status: string
  asOf: string
  dataAsOf: string | null
  scope: Record<string, string>
  findings: Finding[]
  metrics: Record<MetricKey, MetricResult>
  settings: Record<string, unknown>
  source: Record<string, unknown>
  run: {
    label: string
    synthetic: boolean
    scenario: string
    replayTime: string
    runRef: string | null
    visibleRecordCount: number
    hiddenFutureRecordCount: number
  }
}
interface Exchange {
  response: Response
  raw: string
  body: AnalysisBody
  requestHeaders: Record<string, string>
  requestBody: Record<string, string>
}
interface Row {
  id: string
  check: string
  expected: string
  actual: string
  pass: boolean
  evidence: string
}

const rows: Row[] = []
const timeline: Record<string, unknown>[] = []
const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
const tag = (iso: string) => iso.replace(/[-:]/g, '').replace(/^(\d{8})T(\d{4})\d*Z$/, '$1T$2Z')
const ensure = (dir: string) => mkdirSync(dir, { recursive: true })
const write = (file: string, data: string | Buffer) => {
  ensure(join(file, '..'))
  writeFileSync(file, data)
  return file
}
const rel = (file: string) => relative(OUT, file).replace(/\\/g, '/')
function record(row: Omit<Row, 'pass'> & { pass?: boolean }) {
  rows.push({ ...row, pass: row.pass ?? row.expected === row.actual })
}

function aiSection(page: Page) {
  return page.getByRole('region', { name: 'CareLink AI Insights', exact: true })
}
async function setReplay(request: APIRequestContext, body: Record<string, unknown>) {
  const response = await request.post(`${SERVICE}/__replay/state`, { data: body })
  expect(response.ok(), await response.text()).toBeTruthy()
  return response.json()
}
async function generate(page: Page): Promise<Exchange> {
  const section = aiSection(page)
  const button = section.getByRole('button', { name: 'Generate AI Analysis' })
  await button.scrollIntoViewIfNeeded()
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.url() === ANALYSIS_URL && r.request().method() === 'POST'),
    button.click(),
  ])
  const raw = await response.text()
  const request = response.request()
  const exchange: Exchange = {
    response,
    raw,
    body: response.ok() ? (JSON.parse(raw) as AnalysisBody) : ({} as AnalysisBody),
    requestHeaders: await request.allHeaders(),
    requestBody: request.postDataJSON() as Record<string, string>,
  }
  const result = section.locator('.pb-result')
  await expect(result).toHaveAttribute('aria-busy', 'false')
  if (response.ok())
    await expect(result.locator('.pb-meta')).toContainText(
      `request ${exchange.body.requestId.slice(0, 8)}`,
    )
  return exchange
}
function exportExchange(file: string, exchange: Exchange, note: string) {
  const pick = (headers: Record<string, string>, keys: string[]) =>
    Object.fromEntries(keys.filter((key) => key in headers).map((key) => [key, headers[key]]))
  const body = JSON.parse(exchange.raw) as Record<string, unknown>
  const placeholder = {
    patientId: '<synthetic test patient - CareLink test-build constant>',
    deviceId: '<synthetic test device - CareLink test-build constant>',
  }
  return write(
    file,
    JSON.stringify(
      {
        label: LABEL,
        runRef: RUN_REF,
        episodeId: EPISODE,
        replayTime: exchange.body.run?.replayTime,
        note,
        exportedAtWallClock: new Date().toISOString(),
        sanitization: [
          'scope patientId/deviceId replaced with placeholders (they are synthetic test-build constants)',
          `Authorization header present on the request: ${'authorization' in exchange.requestHeaders}`,
          'every other request and response field is verbatim',
          'rawResponseBodySha256 is the SHA-256 of the exact response bytes before sanitization',
        ],
        request: {
          method: 'POST',
          url: exchange.response.url(),
          headers: pick(exchange.requestHeaders, ['content-type', 'origin']),
          body: { ...exchange.requestBody, ...placeholder },
        },
        response: {
          status: exchange.response.status(),
          headers: pick(exchange.response.headers(), [
            'content-type',
            'cache-control',
            'x-request-id',
            'access-control-allow-origin',
          ]),
          rawBodySha256: sha(exchange.raw),
          body: { ...body, scope: placeholder },
        },
      },
      null,
      2,
    ),
  )
}
async function exportTrace(request: APIRequestContext, replayTime: string) {
  const response = await request.get(`${SERVICE}/__replay/evidence?metric=heart_rate`)
  expect(response.ok()).toBeTruthy()
  const evidence = await response.json()
  const prefix = join(OUT, 'evidence', `${RUN_REF}__${EP_TAG}__replay-${tag(replayTime)}`)
  write(
    `${prefix}__baseline-bins-quality.json`,
    JSON.stringify({ label: LABEL, runRef: RUN_REF, ...evidence }, null, 2),
  )
  const columns = [
    'binStartUtc',
    'binStartGst',
    'readingsInBin',
    'eligibleReadings',
    'observedMedian',
    'qualityDecision',
    'baselineMedian',
    'robustScale',
    'signedDeviation',
    'qualifiesTowardOpening',
    'qualifiesTowardRecovery',
    'episodeIdAfterBin',
    'episodeStateAfterBin',
  ]
  const csv = [
    `# ${LABEL} | run ${RUN_REF} | replay ${replayTime} | metric heart_rate`,
    columns.join(','),
    ...(evidence.trace.bins as Record<string, unknown>[]).map((bin) =>
      columns
        .map((column) => {
          const value = bin[column]
          const text = value === null || value === undefined ? '' : String(value)
          return /[",]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
        })
        .join(','),
    ),
  ].join('\n')
  write(`${prefix}__per-bin-scores.csv`, csv + '\n')
  return evidence
}
function finding(section: Locator, id = EPISODE) {
  return section.locator(`.pb-finding[data-episode-id="${id}"]`)
}
function timeValue(article: Locator, label: string) {
  return article.locator('.pb-times > div').filter({ hasText: label }).locator('dd')
}
function metricRow(section: Locator, metric: MetricKey) {
  return section.locator(`.pb-metrics li[data-metric="${metric}"]`)
}

test.beforeAll(async ({ request }) => {
  if (!PILOT_RUN) return
  ensure(OUT)
  await setReplay(request, { runRef: RUN_REF, disabled: false, delayMs: 0 })
})

test('main report run: gap-and-recovery replay opens, persists across the gap and resolves one episode', async ({
  page,
  request,
}) => {
  await page.goto('/')
  const section = aiSection(page)
  await section.scrollIntoViewIfNeeded()
  // The header pilot badge was removed in the approved redesign; the data source stays visible.
  await expect(section.getByText('Personal baseline pilot (V2)')).toHaveCount(0)
  await expect(section.locator('.ai-heading-side .ai-source-note')).toContainText('Last measured')
  await expect(page.getByText('Existing CareLink rules · updated every minute')).toBeVisible()

  const steps: {
    time: string
    expect: 'none' | 'current' | 'resolved'
    last?: string
    note: string
  }[] = [
    { time: '2030-04-30T11:05:00Z', expect: 'none', note: 'two elevated bins: candidate only' },
    {
      time: '2030-04-30T11:10:00Z',
      expect: 'current',
      last: '15:10',
      note: 'third elevated bin opens',
    },
    {
      time: '2030-04-30T11:20:00Z',
      expect: 'current',
      last: '15:10',
      note: 'bins 11:15 and 11:20 missing',
    },
    {
      time: '2030-04-30T11:30:00Z',
      expect: 'current',
      last: '15:30',
      note: 'elevated again after gap',
    },
    { time: '2030-04-30T11:40:00Z', expect: 'current', last: '15:40', note: 'two recovery bins' },
    {
      time: '2030-04-30T11:45:00Z',
      expect: 'resolved',
      last: '15:45',
      note: 'third recovery bin resolves',
    },
    { time: '2030-04-30T12:00:00Z', expect: 'resolved', last: '15:45', note: 'after recovery' },
  ]
  for (const step of steps) {
    await setReplay(request, { scenario: 'gap_recovery', replayTime: step.time, runRef: RUN_REF })
    const exchange = await generate(page)
    expect(exchange.response.status()).toBe(200)
    const body = exchange.body
    expect(body.run.label).toBe(LABEL)
    expect(body.run.runRef).toBe(RUN_REF)
    expect(body.run.replayTime).toBe(step.time)
    expect('authorization' in exchange.requestHeaders).toBe(false)
    const article = finding(section)
    const stepFile = exportExchange(
      join(OUT, 'timeline', `${RUN_REF}__${EP_TAG}__replay-${tag(step.time)}__response.json`),
      exchange,
      step.note,
    )
    await expect(section.locator('.pb-synthetic')).toContainText(LABEL)

    if (step.expect === 'none') {
      await expect(section.locator('.pb-finding')).toHaveCount(0)
      expect(body.findings).toEqual([])
    } else {
      await expect(section.locator('.pb-finding')).toHaveCount(1)
      await expect(article).toHaveAttribute('data-finding-kind', step.expect)
      await expect(timeValue(article, 'Opened')).toHaveText('30 April 2030 · 15:10 GST')
      await expect(timeValue(article, 'Last eligible evidence')).toHaveText(
        `30 April 2030 · ${step.last} GST`,
      )
      await expect(timeValue(article, 'Resolved')).toHaveText(
        step.expect === 'resolved' ? '30 April 2030 · 15:45 GST' : 'Not resolved',
      )
      expect(body.findings.map((item) => item.id)).toEqual([EPISODE])
    }
    const only = body.findings[0]
    timeline.push({
      replayTimeUtc: step.time,
      visibleReadings: body.run.visibleRecordCount,
      hiddenFutureReadings: body.run.hiddenFutureRecordCount,
      requestId: body.requestId,
      responseSha256: sha(exchange.raw),
      episodeId: only?.id ?? null,
      state: only?.state ?? 'none',
      openedAt: only?.openedAt ?? null,
      lastEligibleEvidence: only?.lastObservedAt ?? null,
      resolvedAt: only?.resolvedAt ?? null,
      uiKind: only ? await article.getAttribute('data-finding-kind') : 'none',
      note: step.note,
      export: rel(stepFile),
    })

    if (step.time === '2030-04-30T11:10:00Z' || step.time === '2030-04-30T11:45:00Z') {
      const phase = step.time.endsWith('11:10:00Z') ? 'open' : 'resolved'
      const n = phase === 'open' ? ['01', '02', '03', '04'] : ['05', '06', '07', '08']
      const prefix = join(OUT, `${RUN_REF}__${EP_TAG}__replay-${tag(step.time)}`)
      await section.locator('.pb-result').scrollIntoViewIfNeeded()
      await section.screenshot({ path: `${prefix}__${n[0]}-${phase}-ai-insights-section.png` })
      await section
        .locator('.ai-summary')
        .screenshot({ path: `${prefix}__${n[1]}-${phase}-finding-full-resolution.png` })
      await article.locator('summary', { hasText: 'Finding details' }).click()
      const details = article.locator('details.pb-details')
      await expect(details).toHaveAttribute('open', '')
      await expect(details).toContainText(EPISODE)
      await article.screenshot({ path: `${prefix}__${n[2]}-${phase}-details-closeup.png` })
      exportExchange(
        `${prefix}__${n[3]}-${phase}-http-response.json`,
        exchange,
        `exact request shown in the ${phase} screenshots`,
      )
      await exportTrace(request, step.time)
      if (phase === 'open') {
        const audit = await new AxeBuilder({ page }).include('.carelink-ai').analyze()
        expect(audit.violations).toEqual([])
        record({
          id: 'A11Y',
          check: 'Axe scan of AI Insights with an open finding and expanded details',
          expected: '0 violations',
          actual: `${audit.violations.length} violations`,
          evidence: rel(`${prefix}__${n[0]}-${phase}-ai-insights-section.png`),
        })
      }
    }
  }

  const byTime = Object.fromEntries(
    timeline.map((item) => [String(item.replayTimeUtc).slice(11, 16), item]),
  )
  const open = byTime['11:10']
  const resolved = byTime['11:45']
  record({
    id: 'M1',
    check: 'Same episode opens on the third elevated bin',
    expected: `${EPISODE} open, opened 2030-04-30T11:10:00Z (15:10 GST)`,
    actual: `${open.episodeId} ${open.state}, opened ${open.openedAt} (UI: ${open.uiKind})`,
    pass:
      open.episodeId === EPISODE &&
      open.state === 'open' &&
      open.openedAt === '2030-04-30T11:10:00Z',
    evidence: String(open.export),
  })
  record({
    id: 'M2',
    check: 'Episode stays open across missing bins 11:15 and 11:20',
    expected: 'open at 11:20 and 11:30; last eligible evidence 11:10 then 11:30',
    actual: `11:20 ${byTime['11:20'].state} (last ${byTime['11:20'].lastEligibleEvidence}); 11:30 ${byTime['11:30'].state} (last ${byTime['11:30'].lastEligibleEvidence})`,
    pass:
      byTime['11:20'].state === 'open' &&
      byTime['11:20'].lastEligibleEvidence === '2030-04-30T11:10:00Z' &&
      byTime['11:30'].state === 'open' &&
      byTime['11:30'].lastEligibleEvidence === '2030-04-30T11:30:00Z',
    evidence: String(byTime['11:20'].export),
  })
  record({
    id: 'M3',
    check: 'Two recovery bins do not resolve; the third does',
    expected: '11:40 open; 11:45 resolved at 2030-04-30T11:45:00Z (15:45 GST), same ID',
    actual: `11:40 ${byTime['11:40'].state}; 11:45 ${resolved.state} at ${resolved.resolvedAt}, ID ${resolved.episodeId}`,
    pass:
      byTime['11:40'].state === 'open' &&
      resolved.state === 'resolved' &&
      resolved.resolvedAt === '2030-04-30T11:45:00Z' &&
      resolved.episodeId === EPISODE,
    evidence: String(resolved.export),
  })
  record({
    id: 'M4',
    check: 'Replay clock hides later readings',
    expected: 'visible 162/163/163/165/167/168/168, hidden 6/5/5/3/1/0/0',
    actual: `visible ${timeline.map((t) => t.visibleReadings).join('/')}, hidden ${timeline.map((t) => t.hiddenFutureReadings).join('/')}`,
    evidence: 'timeline/',
  })
  record({
    id: 'M5',
    check: 'Before opening (11:05) no finding is shown',
    expected: 'none',
    actual: String(byTime['11:05'].state),
    evidence: String(byTime['11:05'].export),
  })
  write(
    join(OUT, `${RUN_REF}__${EP_TAG}__timeline.json`),
    JSON.stringify({ label: LABEL, runRef: RUN_REF, episodeId: EPISODE, steps: timeline }, null, 2),
  )
})

test('scenario matrix renders the correct wording for each case', async ({ page, request }) => {
  await page.goto('/')
  const section = aiSection(page)
  await section.scrollIntoViewIfNeeded()
  const cases: {
    id: string
    scenario: string
    time: string
    check: string
    expected: string
    verify: (body: AnalysisBody) => Promise<string>
  }[] = [
    {
      id: 'S1',
      scenario: 'sustained',
      time: '2030-04-30T11:10:00Z',
      check: 'Three sustained elevated bins open one finding',
      expected: `1 finding, ${EPISODE}, Current`,
      verify: async (body) => {
        await expect(finding(section)).toHaveAttribute('data-finding-kind', 'current')
        return `${body.findings.length} finding, ${body.findings[0]?.id}, ${await finding(section).locator('.badge').innerText()}`
      },
    },
    {
      id: 'S2',
      scenario: 'transient_spike',
      time: '2030-04-30T12:00:00Z',
      check: 'Isolated spike opens no finding',
      expected: '0 findings, heart rate Baseline ready',
      verify: async (body) => {
        await expect(section.locator('.pb-finding')).toHaveCount(0)
        return `${body.findings.length} findings, heart rate ${await metricRow(section, 'heart_rate').locator('.badge').innerText()}`
      },
    },
    {
      id: 'S3',
      scenario: 'unstable_hr_with_temperature',
      time: '2030-04-30T11:10:00Z',
      check: 'Unstable heart rate withheld; temperature still analysed',
      expected:
        'HR Withheld · unstable readings (insufficient_signal); temperature Baseline ready (ready); 0 findings',
      verify: async (body) => {
        await expect(metricRow(section, 'heart_rate')).toContainText(
          'unstable, withheld from analysis',
        )
        return `HR ${await metricRow(section, 'heart_rate').locator('.badge').innerText()} (${body.metrics.heart_rate.status}); temperature ${await metricRow(section, 'temperature').locator('.badge').innerText()} (${body.metrics.temperature.status}); ${body.findings.length} findings`
      },
    },
    {
      id: 'S4',
      scenario: 'insufficient_history',
      time: '2030-04-30T11:10:00Z',
      check: 'Insufficient history shows learning, not a finding',
      expected: 'warming_up; HR Learning baseline; reason insufficient_distinct_days; 0 findings',
      verify: async (body) => {
        await expect(metricRow(section, 'heart_rate')).toContainText('at least 7 different days')
        await expect(section.locator('.pb-headline')).toContainText('Still learning')
        return `${body.status}; HR ${await metricRow(section, 'heart_rate').locator('.badge').innerText()}; reason ${body.metrics.heart_rate.reasonCodes[0]}; ${body.findings.length} findings`
      },
    },
    {
      id: 'S5',
      scenario: 'insufficient_recent_signal',
      time: '2030-04-30T11:10:00Z',
      check: 'No usable recent readings shows insufficient recent signal',
      expected: 'insufficient_signal; HR Insufficient recent signal; 0 findings',
      verify: async (body) => {
        await expect(section.locator('.pb-headline')).toHaveText(
          'Not enough recent usable readings for analysis.',
        )
        return `${body.status}; HR ${await metricRow(section, 'heart_rate').locator('.badge').innerText()}; ${body.findings.length} findings`
      },
    },
    {
      id: 'S6',
      scenario: 'ready_no_findings',
      time: '2030-04-30T11:25:00Z',
      check: 'Ready baseline with zero findings',
      expected: 'ready; 3 metrics Baseline ready; 0 findings',
      verify: async (body) => {
        await expect(section.locator('.pb-headline')).toHaveText(
          'No sustained difference from the personal baseline in the analysis window.',
        )
        const ready = await section
          .locator('.pb-metrics .badge', { hasText: 'Baseline ready' })
          .count()
        return `${body.status}; ${ready} metrics Baseline ready; ${body.findings.length} findings`
      },
    },
    {
      id: 'S7',
      scenario: 'stale_evidence',
      time: '2030-04-30T12:15:00Z',
      check: 'Stale evidence: open finding shown as last known, not current',
      expected: 'stale; HR Readings stale; finding Last known · evidence stale',
      verify: async (body) => {
        await expect(finding(section)).toHaveAttribute('data-finding-kind', 'last-known')
        await expect(finding(section)).toContainText('Not confirmed current')
        return `${body.status}; HR ${await metricRow(section, 'heart_rate').locator('.badge').innerText()}; finding ${await finding(section).locator('.badge').innerText()}`
      },
    },
    {
      id: 'S8',
      scenario: 'trend_low_coverage',
      time: '2030-04-30T12:05:00Z',
      check: 'Trend with too little coverage is withheld with the reason',
      expected: 'Trend unavailable: readings cover 65 min of the 2 hours needed',
      verify: async (body) => {
        expect(body.metrics.heart_rate.trend.reasonCodes).toEqual([
          'insufficient_timestamp_coverage',
        ])
        const text = await metricRow(section, 'heart_rate').locator('small').innerText()
        return text.slice(text.indexOf('Trend'))
      },
    },
  ]
  for (const item of cases) {
    await setReplay(request, { scenario: item.scenario, replayTime: item.time, runRef: RUN_REF })
    const exchange = await generate(page)
    expect(exchange.response.status()).toBe(200)
    await expect(section.locator('.pb-synthetic')).toContainText(LABEL)
    const actual = await item.verify(exchange.body)
    const prefix = join(
      OUT,
      'scenarios',
      `${RUN_REF}__${item.id}-${item.scenario}__replay-${tag(item.time)}`,
    )
    await section.locator('.pb-result').screenshot({ path: `${prefix}.png` })
    exportExchange(`${prefix}__response.json`, exchange, item.check)
    record({
      id: item.id,
      check: item.check,
      expected: item.expected,
      actual,
      evidence: rel(`${prefix}.png`),
    })
  }
})

test('repeated processing at the same replay time returns the same episode and result', async ({
  page,
  request,
}) => {
  await page.goto('/')
  await setReplay(request, {
    scenario: 'gap_recovery',
    replayTime: '2030-04-30T11:30:00Z',
    runRef: RUN_REF,
  })
  const first = await generate(page)
  const second = await generate(page)
  const strip = (body: AnalysisBody) => JSON.stringify({ ...body, requestId: undefined })
  const same = strip(first.body) === strip(second.body)
  const prefix = join(OUT, 'retry', `${RUN_REF}__${EP_TAG}__replay-20300430T1130Z`)
  exportExchange(`${prefix}__request-1.json`, first, 'retry check: first request')
  exportExchange(
    `${prefix}__request-2.json`,
    second,
    'retry check: second request, same replay time',
  )
  expect(first.body.requestId).not.toBe(second.body.requestId)
  expect(same).toBe(true)
  record({
    id: 'R1',
    check: 'Same request twice at the same replay time',
    expected: `both ${EPISODE} open; bodies identical except requestId`,
    actual: `${first.body.findings[0].id} ${first.body.findings[0].state} / ${second.body.findings[0].id} ${second.body.findings[0].state}; identical except requestId: ${same}`,
    pass: same && first.body.findings[0].id === EPISODE && second.body.findings[0].id === EPISODE,
    evidence: rel(`${prefix}__request-1.json`),
  })
})

test('double-click on Generate AI Analysis sends a single request (UI check)', async ({
  page,
  request,
}) => {
  await page.goto('/')
  await setReplay(request, {
    scenario: 'gap_recovery',
    replayTime: '2030-04-30T11:10:00Z',
    delayMs: 1200,
  })
  let count = 0
  page.on('request', (req) => {
    if (req.url() === ANALYSIS_URL && req.method() === 'POST') count += 1
  })
  const section = aiSection(page)
  const button = section.getByRole('button', { name: 'Generate AI Analysis' })
  await button.scrollIntoViewIfNeeded()
  const responded = page.waitForResponse(
    (r) => r.url() === ANALYSIS_URL && r.request().method() === 'POST',
  )
  await button.dblclick()
  const busy = section.getByRole('button', { name: 'Analysing…' })
  await expect(busy).toBeDisabled()
  await expect(busy).toHaveAttribute('aria-busy', 'true')
  await responded
  await expect(section.locator('.pb-result')).toHaveAttribute('aria-busy', 'false')
  await page.waitForTimeout(1500)
  await setReplay(request, { delayMs: 0 })
  expect(count).toBe(1)
  record({
    id: 'U1',
    check: 'Double-click suppression (separate UI check)',
    expected: '1 request; button disabled and aria-busy while in flight',
    actual: `${count} request; button disabled and aria-busy while in flight`,
    evidence: 'Playwright assertion (no export)',
  })
})

test('service-side off switch leaves the rest of the screen working', async ({ page, request }) => {
  await page.goto('/')
  await setReplay(request, { disabled: true })
  const exchange = await generate(page)
  await setReplay(request, { disabled: false })
  const section = aiSection(page)
  await expect(section.locator('.pb-result')).toContainText(
    'Personal baseline analysis is switched off. Health alerts and SOS continue to work independently.',
  )
  await expect(section.getByRole('heading', { name: 'Key Insights' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Personalized Insights' })).toBeVisible()
  const shot = join(OUT, 'scenarios', `${RUN_REF}__D1-service-off-switch.png`)
  await section.locator('.ai-summary').screenshot({ path: shot })
  record({
    id: 'D1',
    check: 'Service off switch (503) shows unavailable notice; layout intact',
    expected: '503; switched-off notice; Key Insights and Personalized Insights still shown',
    actual: `${exchange.response.status()}; switched-off notice; Key Insights and Personalized Insights still shown`,
    evidence: rel(shot),
  })
})

test.afterAll(async ({ request }) => {
  if (!PILOT_RUN || !existsSync(OUT)) return
  const info = await (await request.get(`${SERVICE}/__replay/info`)).json()
  write(
    join(OUT, 'source-and-settings.json'),
    JSON.stringify({ label: LABEL, runRef: RUN_REF, ...info }, null, 2),
  )
  const git = (command: string) => {
    try {
      return execSync(command, { encoding: 'utf8' }).trim()
    } catch {
      return null
    }
  }
  const distAssets = join('qa', 'personal-pilot', 'dist', 'assets')
  const frontend = existsSync(distAssets)
    ? readdirSync(distAssets)
        .filter((name) => name.endsWith('.js'))
        .map((name) => ({
          file: `assets/${name}`,
          sha256: sha(readFileSync(join(distAssets, name))),
        }))
    : []
  const passCount = rows.filter((row) => row.pass).length
  const md = [
    `# Expected vs actual - ${RUN_REF}`,
    '',
    `**${LABEL}.** Local synthetic replay; no hosted database, real caregiver data or deployment.`,
    '',
    '| ID | Check | Expected | Actual | Result | Evidence |',
    '|---|---|---|---|---|---|',
    ...rows.map(
      (row) =>
        `| ${row.id} | ${row.check} | ${row.expected} | ${row.actual} | ${row.pass ? 'PASS' : 'FAIL'} | \`${row.evidence}\` |`,
    ),
    '',
    `${passCount}/${rows.length} passed.`,
  ].join('\n')
  write(join(OUT, 'expected-vs-actual.md'), md + '\n')
  write(
    join(OUT, 'expected-vs-actual.json'),
    JSON.stringify({ label: LABEL, runRef: RUN_REF, rows }, null, 2),
  )
  write(
    join(OUT, 'run-path.md'),
    [
      `# Path that actually ran - ${RUN_REF}`,
      '',
      `**${LABEL}.**`,
      '',
      '```text',
      'Playwright (Chrome, 1440x1000 @2x)',
      '  |  POST /__replay/state {scenario, replayTime, runRef}   (control route; no CORS, browser cannot call it)',
      '  |                                                         v',
      '  |                                 Python local pilot 127.0.0.1:8787  (mode synthetic-replay)',
      '  |                                   ReplaySource: V2 eight-day fixture; only readings <= replay clock',
      '  | click "Generate AI Analysis"',
      '  v',
      'CareLink test build (vite preview 127.0.0.1:4174, VITE_PERSONAL_ANALYSIS_URL=http://127.0.0.1:8787)',
      '  CareLinkAIInsights -> usePersonalAnalysis -> fetch POST /v1/personal-analysis {patientId, deviceId}',
      '  |                                                         v',
      '  |                                 scope check (synthetic patient/device only) -> analysis.run_v2',
      '  |                                   vendored CareLink-ML-V2 (pin v2-src-6f3dc3a70bcd + patch 0001):',
      '  |                                   build_personal_dashboard -> analyze_personal_history',
      '  |                                     screen_records (per-metric quality) -> aggregate_bins (5-min UTC medians)',
      '  |                                     fit_personal_baselines (28 d, 24 h holdout, >=100 bins, >=7 days)',
      '  |                                     detect_episodes (open 3 bins >=3; resolve 3 bins <2) -> findings + lifecycle',
      '  |                                   shape_response (carelink-personal-analysis-pilot-1)',
      '  v                                                         |',
      'PersonalBaselineResult in the AI Health Summary panel  <----+  JSON (Cache-Control: no-store)',
      '```',
      '',
      'Not exercised in Milestone 1: Supabase, sign-in tokens, row-level security, the hosted database, real caregiver data, any deployment.',
      '',
      `Settings: analysis window ${JSON.stringify(info.settings.analysisWindowDays)} days; freshness ${JSON.stringify(info.settings.freshnessHours)} hours (only change from V2 defaults); baseline ${JSON.stringify(info.settings.baseline)}; episodes ${JSON.stringify(info.settings.episodes)}; trends ${JSON.stringify(info.settings.trends)}.`,
      '',
    ].join('\n'),
  )
  const files = (function walk(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
      const path = join(dir, name)
      return statSync(path).isDirectory() ? walk(path) : [path]
    })
  })(OUT)
    .filter((file) => !file.endsWith('manifest.json'))
    .map((file) => ({
      file: rel(file),
      bytes: statSync(file).size,
      sha256: sha(readFileSync(file)),
    }))
  write(
    join(OUT, 'manifest.json'),
    JSON.stringify(
      {
        label: LABEL,
        runRef: RUN_REF,
        episodeId: EPISODE,
        createdAtWallClock: new Date().toISOString(),
        replayTimes: timeline.map((item) => item.replayTimeUtc),
        result: `${passCount}/${rows.length} checks passed`,
        build: {
          gitHead: git('git rev-parse HEAD'),
          snapshotRef: 'refs/carelink-snapshots/pre-v2-m1-20261122',
          snapshotCommit: git('git rev-parse refs/carelink-snapshots/pre-v2-m1-20261122'),
          workingTree: 'uncommitted Milestone 1 changes on top of the snapshot (no commit made)',
          frontend: {
            mode: 'test',
            viteEnv: { VITE_PERSONAL_ANALYSIS_URL: SERVICE },
            jsAssets: frontend,
          },
          service: {
            version: info.serviceVersion,
            python: info.python,
            tzdata: info.tzdata,
            configSha256: info.config.configSha256,
          },
          v2Source: {
            pinId: info.vendor.pinId,
            patches: info.vendor.patches,
            vendoredFilesMatchPin: info.vendor.vendoredFilesMatchPin,
          },
        },
        files,
      },
      null,
      2,
    ),
  )
})
