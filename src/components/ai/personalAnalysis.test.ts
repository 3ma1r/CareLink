import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  requestPersonalAnalysis,
  analysisHeadline,
  findingKind,
  findingPresentation,
  gstTime,
  latestPresentation,
  metricPresentation,
  parsePersonalAnalysis,
  PersonalAnalysisError,
  personalAnalysisEnabled,
  trendPresentation,
} from './personalAnalysis'
import type {
  AnalysisFinding,
  AnalysisMetricResult,
  PersonalAnalysisResult,
} from './personalAnalysis'

// SYNTHETIC TEST - NOT REAL PATIENT DATA
const scope = { patientId: 'patient-a', deviceId: 'device-a' }
const trend = {
  status: 'unavailable' as const,
  direction: 'unavailable',
  slopePerHour: null,
  eligibleBins: 3,
  coverageHours: 0.1667,
  reasonCodes: ['insufficient_eligible_bins', 'insufficient_timestamp_coverage'],
}
const metric = (overrides: Partial<AnalysisMetricResult> = {}): AnalysisMetricResult => ({
  status: 'ready',
  reasonCodes: [],
  latest: 80,
  unit: 'bpm',
  quality: 'good',
  measuredAt: '2030-04-30T11:10:00Z',
  trend,
  ...overrides,
})
const finding = (overrides: Partial<AnalysisFinding> = {}): AnalysisFinding => ({
  id: 'heart_rate:high:1903777200',
  metric: 'heart_rate',
  direction: 'high',
  state: 'open',
  startTime: '2030-04-30T11:00:00Z',
  openedAt: '2030-04-30T11:10:00Z',
  lastObservedAt: '2030-04-30T11:10:00Z',
  resolvedAt: null,
  value: 80,
  baseline: 70,
  signedDelta: 10,
  unit: 'bpm',
  bins: 3,
  ...overrides,
})
function response(
  overrides: Partial<PersonalAnalysisResult> = {},
  metrics: Partial<PersonalAnalysisResult['metrics']> = {},
): PersonalAnalysisResult {
  return {
    contractVersion: 'carelink-personal-analysis-pilot-1',
    requestId: 'request-1',
    scope,
    asOf: '2030-04-30T11:10:00Z',
    dataAsOf: '2030-04-30T11:10:00Z',
    status: 'ready',
    metrics: {
      heart_rate: metric(),
      spo2: metric({ latest: 97, unit: '%' }),
      temperature: metric({ latest: 33, unit: '°C' }),
      ...metrics,
    },
    findings: [finding()],
    settings: {
      analysisWindowDays: 7,
      freshnessHours: { heart_rate: 1, spo2: 1, temperature: 1 },
      baseline: { minDays: 7, minBins: 100 },
      episodes: { startBins: 3, startDeviation: 3, resolveBins: 3, resolveDeviation: 2 },
      trends: { windowHours: 6, minBins: 12, minCoverageHours: 2 },
    },
    source: { vendorPinId: 'v2-src-6f3dc3a70bcd', modelVersion: 'personal-baseline-v1' },
    run: { mode: 'synthetic-replay', synthetic: true },
    ...overrides,
  }
}

describe('V2 personal-baseline pilot presentation', () => {
  it('is off unless a build provides the service URL', () => {
    expect(personalAnalysisEnabled).toBe(false)
  })

  it('shows times in GST with the year', () => {
    expect(gstTime('2030-04-30T11:10:00Z')).toBe('30 April 2030 · 15:10 GST')
    expect(gstTime(null)).toBe('Unavailable')
  })

  it('distinguishes current, last-known (stale) and resolved findings', () => {
    const current = response()
    expect(findingKind(current.findings[0], current.metrics.heart_rate)).toBe('current')
    expect(findingPresentation(current.findings[0], current).text).toContain(
      'since 30 April 2030 · 15:00 GST, confirmed at 30 April 2030 · 15:10 GST',
    )

    const stale = response({}, { heart_rate: metric({ status: 'stale' }) })
    const staleView = findingPresentation(stale.findings[0], stale)
    expect(staleView.kind).toBe('last-known')
    expect(staleView.badge).toBe('Last known · evidence stale')
    expect(staleView.text).toContain('Not confirmed current')
    expect(staleView.text).toContain('1 hour freshness limit')
    expect(
      metricPresentation('spo2', response({}, { spo2: metric({ status: 'stale' }) })).detail,
    ).toContain('No eligible SpO₂ reading')

    const resolved = response({
      findings: [finding({ state: 'resolved', resolvedAt: '2030-04-30T11:45:00Z' })],
    })
    const resolvedView = findingPresentation(resolved.findings[0], resolved)
    expect(resolvedView.kind).toBe('resolved')
    expect(resolvedView.badge).toBe('Resolved · historical')
    expect(resolvedView.text).toContain('resolved at 30 April 2030 · 15:45 GST')
    expect(analysisHeadline(resolved)).toBe('No current finding. 1 earlier finding resolved.')
  })

  it('labels an unstable heart rate as withheld while temperature stays analysed', () => {
    const result = response(
      { findings: [] },
      {
        heart_rate: metric({
          status: 'insufficient_signal',
          quality: 'unstable',
          reasonCodes: ['no_eligible_observations', 'sensor_quality_flag_bad'],
        }),
      },
    )
    expect(metricPresentation('heart_rate', result).label).toBe('Withheld · unstable readings')
    expect(latestPresentation('heart_rate', result)).toContain('unstable, withheld from analysis')
    expect(metricPresentation('temperature', result).label).toBe('Baseline ready')
  })

  it('explains learning, insufficient signal and low trend coverage', () => {
    const learning = response(
      { findings: [], status: 'warming_up' },
      {
        heart_rate: metric({ status: 'warming_up', reasonCodes: ['insufficient_distinct_days'] }),
        spo2: metric({ status: 'warming_up', reasonCodes: ['insufficient_distinct_days'] }),
        temperature: metric({ status: 'warming_up', reasonCodes: ['insufficient_distinct_days'] }),
      },
    )
    expect(metricPresentation('heart_rate', learning).detail).toContain('at least 7 different days')
    expect(analysisHeadline(learning)).toContain('Still learning')

    const quiet = response(
      { findings: [] },
      {
        heart_rate: metric({ status: 'insufficient_signal', quality: 'missing_invalid' }),
      },
    )
    expect(metricPresentation('heart_rate', quiet).label).toBe('Insufficient recent signal')

    const coverage = response(
      {},
      {
        heart_rate: metric({
          trend: {
            ...trend,
            eligibleBins: 14,
            coverageHours: 1.0833,
            reasonCodes: ['insufficient_timestamp_coverage'],
          },
        }),
      },
    )
    expect(trendPresentation('heart_rate', coverage)).toBe(
      'Trend unavailable: readings cover 65 min of the 2 hours needed',
    )
  })

  it('rejects malformed responses and responses for another patient or device', () => {
    expect(parsePersonalAnalysis(response(), scope).requestId).toBe('request-1')
    expect(() => parsePersonalAnalysis({ ...response(), contractVersion: 'x' }, scope)).toThrow(
      PersonalAnalysisError,
    )
    try {
      parsePersonalAnalysis(response(), { ...scope, deviceId: 'device-b' })
      throw new Error('expected a scope error')
    } catch (error) {
      expect((error as PersonalAnalysisError).kind).toBe('scope')
    }
    expect(() =>
      parsePersonalAnalysis({ ...response(), findings: [{ ...finding(), state: 'maybe' }] }, scope),
    ).toThrow(PersonalAnalysisError)
  })
})

describe('V2 pilot error responses', () => {
  afterEach(() => vi.unstubAllGlobals())
  const reply = (status: number, body: unknown) =>
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(body), { status })),
    )
  const ask = () =>
    requestPersonalAnalysis(scope, { signal: new AbortController().signal, token: 'session' })

  it('reports a withheld (incomplete) read with its counts and never a partial result', async () => {
    reply(409, {
      error: 'Analysis withheld',
      reason: 'incomplete_read',
      fetch: { uniqueRows: 990, independentCount: 1000 },
    })
    await expect(ask()).rejects.toMatchObject({
      kind: 'withheld',
      detail: { reason: 'incomplete_read', rowsFetched: 990, independentCount: 1000 },
    })
  })

  it('maps signed-out, not-found and switched-off responses', async () => {
    for (const [status, kind] of [
      [401, 'signin'],
      [404, 'not-found'],
      [503, 'disabled'],
      [502, 'unavailable'],
    ] as const) {
      reply(status, { error: 'x' })
      await expect(ask()).rejects.toMatchObject({ kind })
    }
  })
})
