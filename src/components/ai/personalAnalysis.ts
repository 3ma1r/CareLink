import { dateLabel, timeLabel } from '../../data/demo'
import { formatPersonalizedValue, personalizedMetric } from '../../insights/insights'

// The pilot is off unless a build sets VITE_PERSONAL_ANALYSIS_URL. When it is off the
// AI Insights screen behaves exactly as before (no request, "coming later" notice).
export const PERSONAL_ANALYSIS_URL = (import.meta.env.VITE_PERSONAL_ANALYSIS_URL ?? '')
  .trim()
  .replace(/\/+$/, '')
export const personalAnalysisEnabled = PERSONAL_ANALYSIS_URL !== ''
export const PERSONAL_ANALYSIS_CONTRACT = 'carelink-personal-analysis-pilot-1'
export const analysisMetrics = ['heart_rate', 'spo2', 'temperature'] as const
export type AnalysisMetric = (typeof analysisMetrics)[number]

export type MetricStatus =
  'ready' | 'warming_up' | 'stale' | 'insufficient_signal' | 'unavailable' | 'empty'

export interface AnalysisTrend {
  status: 'available' | 'unavailable' | 'stale' | null
  direction: string | null
  slopePerHour: number | null
  eligibleBins: number
  coverageHours: number
  reasonCodes: string[]
}
export interface AnalysisMetricResult {
  status: MetricStatus
  reasonCodes: string[]
  latest: number | null
  unit: string | null
  quality: 'good' | 'unstable' | 'missing_invalid' | string
  measuredAt: string | null
  trend: AnalysisTrend
}
export interface AnalysisFinding {
  id: string
  metric: AnalysisMetric
  direction: 'high' | 'low' | null
  state: 'open' | 'resolved'
  startTime: string | null
  openedAt: string | null
  lastObservedAt: string | null
  resolvedAt: string | null
  value: number
  baseline: number
  signedDelta: number
  unit: string
  bins: number
}
export interface PersonalAnalysisResult {
  contractVersion: string
  requestId: string
  scope: { patientId: string; deviceId: string }
  asOf: string
  dataAsOf: string | null
  status: string
  metrics: Record<AnalysisMetric, AnalysisMetricResult>
  findings: AnalysisFinding[]
  settings: {
    analysisWindowDays: number
    freshnessHours: Record<AnalysisMetric, number>
    baseline: { minDays: number; minBins: number }
    episodes: {
      startBins: number
      startDeviation: number
      resolveBins: number
      resolveDeviation: number
    }
    trends: { windowHours: number; minBins: number; minCoverageHours: number }
  }
  source: { vendorPinId?: string; modelVersion?: string; service?: string }
  run: {
    mode: string
    synthetic: boolean
    label?: string
    scenario?: string
    scenarioTitle?: string
    replayTime?: string
    runRef?: string | null
    visibleRecordCount?: number
    cutoff?: string
    latestMeasurementAt?: string | null
  }
  /** Real-data mode only (Milestone 2). */
  fetch?: {
    windowStart: string
    cutoff: string
    rowsFetched: number
    uniqueRows: number
    independentCount: number
    pages: number
    complete: boolean
  }
  coverage?: {
    metrics: Record<
      AnalysisMetric,
      {
        appStatus: string
        latestReadingAt: string | null
        latestEligibleAt: string | null
        readings36d: { good: number; unstable: number; missingInvalid: number }
        baselineStatus: string
        eligibleBaselineBins: number
        distinctEligibleDays: number
        recentEligibleBins: number
        recentEvidence: string
        baselineHistory: string
      }
    >
  }
}

export type AnalysisErrorKind =
  | 'disabled'
  | 'unavailable'
  | 'invalid'
  | 'scope'
  | 'no-device'
  | 'signin'
  | 'not-found'
  | 'withheld'
export interface AnalysisErrorDetail {
  reason?: string
  rowsFetched?: number
  independentCount?: number
}
export class PersonalAnalysisError extends Error {
  constructor(
    readonly kind: AnalysisErrorKind,
    readonly detail: AnalysisErrorDetail = {},
  ) {
    super(kind)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Validates the response shape and that it belongs to the patient/device that asked. */
export function parsePersonalAnalysis(
  value: unknown,
  scope: { patientId: string; deviceId: string },
): PersonalAnalysisResult {
  if (!isRecord(value) || value.contractVersion !== PERSONAL_ANALYSIS_CONTRACT)
    throw new PersonalAnalysisError('invalid')
  const responseScope = value.scope
  if (
    !isRecord(responseScope) ||
    responseScope.patientId !== scope.patientId ||
    responseScope.deviceId !== scope.deviceId
  )
    throw new PersonalAnalysisError('scope')
  const metrics = value.metrics
  if (!isRecord(metrics) || analysisMetrics.some((metric) => !isRecord(metrics[metric])))
    throw new PersonalAnalysisError('invalid')
  if (
    !Array.isArray(value.findings) ||
    value.findings.some(
      (item) =>
        !isRecord(item) ||
        (item.state !== 'open' && item.state !== 'resolved') ||
        !analysisMetrics.includes(item.metric as AnalysisMetric),
    )
  )
    throw new PersonalAnalysisError('invalid')
  if (!isRecord(value.settings) || !isRecord(value.run)) throw new PersonalAnalysisError('invalid')
  return value as unknown as PersonalAnalysisResult
}

export async function requestPersonalAnalysis(
  scope: { patientId: string; deviceId: string },
  { signal, token }: { signal: AbortSignal; token?: string },
): Promise<PersonalAnalysisResult> {
  const response = await fetch(`${PERSONAL_ANALYSIS_URL}/v1/personal-analysis`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(scope),
    cache: 'no-store',
    credentials: 'omit',
    signal,
  })
  if (!response.ok) {
    // Always read the small error body so the request completes cleanly before reporting.
    const body: unknown = await response.json().catch(() => null)
    if (response.status === 409) {
      const fetchDetail = isRecord(body) && isRecord(body.fetch) ? body.fetch : {}
      throw new PersonalAnalysisError('withheld', {
        reason: isRecord(body) && typeof body.reason === 'string' ? body.reason : undefined,
        rowsFetched:
          typeof fetchDetail.uniqueRows === 'number'
            ? fetchDetail.uniqueRows
            : typeof fetchDetail.rowsFetched === 'number'
              ? fetchDetail.rowsFetched
              : undefined,
        independentCount:
          typeof fetchDetail.independentCount === 'number'
            ? fetchDetail.independentCount
            : undefined,
      })
    }
    const kinds: Record<number, AnalysisErrorKind> = {
      401: 'signin',
      404: 'not-found',
      503: 'disabled',
    }
    throw new PersonalAnalysisError(kinds[response.status] ?? 'unavailable')
  }
  return parsePersonalAnalysis(await response.json(), scope)
}

// --- Presentation -----------------------------------------------------------------

export function gstTime(iso: string | null | undefined) {
  if (!iso) return 'Unavailable'
  const time = Date.parse(iso)
  return Number.isFinite(time) ? `${dateLabel(time, true)} · ${timeLabel(time)} GST` : 'Unavailable'
}
/** Compact GST time for narrow table cells, e.g. "17 Nov · 18:28 GST". */
export function shortGstTime(iso: string | null | undefined) {
  if (!iso) return 'Unavailable'
  const time = Date.parse(iso)
  return Number.isFinite(time) ? `${dateLabel(time)} · ${timeLabel(time)} GST` : 'Unavailable'
}
export function utcTime(iso: string | null | undefined) {
  return iso ? `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC` : 'Unavailable'
}
export function metricLabel(metric: AnalysisMetric) {
  return personalizedMetric[metric].label
}
export function formatMetricValue(metric: AnalysisMetric, value: number | null) {
  return value === null ? 'Unavailable' : formatPersonalizedValue(metric, value)
}
/** Metric name for use mid-sentence: lower case, except the SpO₂ symbol. */
export function inlineLabel(metric: AnalysisMetric) {
  return metric === 'spo2' ? metricLabel(metric) : metricLabel(metric).toLowerCase()
}
export function formatDelta(metric: AnalysisMetric, delta: number) {
  const sign = delta > 0 ? '+' : delta < 0 ? '−' : ''
  const magnitude = formatPersonalizedValue(metric, Math.abs(delta))
  return metric === 'spo2'
    ? `${sign}${magnitude.replace('%', 'percentage points')}`
    : `${sign}${magnitude}`
}
function hours(value: number) {
  return `${value} ${value === 1 ? 'hour' : 'hours'}`
}

export type FindingKind = 'current' | 'last-known' | 'resolved'

/**
 * Current: open and the metric still has fresh eligible evidence.
 * Last known: open, but the metric's evidence is stale or no longer usable.
 * Resolved: closed by the recovery rule; historical context only.
 */
export function findingKind(
  finding: AnalysisFinding,
  metric: AnalysisMetricResult | undefined,
): FindingKind {
  if (finding.state === 'resolved') return 'resolved'
  return metric?.status === 'ready' ? 'current' : 'last-known'
}

export function findingPresentation(finding: AnalysisFinding, result: PersonalAnalysisResult) {
  const metric = result.metrics[finding.metric]
  const kind = findingKind(finding, metric)
  const label = metricLabel(finding.metric)
  const higher = finding.direction === 'low' ? 'lower' : 'higher'
  const title = `${label} ${higher} than personal baseline`
  const freshness = hours(result.settings.freshnessHours[finding.metric])
  if (kind === 'resolved')
    return {
      kind,
      title,
      badge: 'Resolved · historical',
      tone: 'muted' as const,
      text: `Historical: resolved at ${gstTime(finding.resolvedAt)} after ${result.settings.episodes.resolveBins} consecutive five-minute periods close to the personal baseline. Shown for context; it is no longer current.`,
    }
  if (kind === 'last-known')
    return {
      kind,
      title,
      badge:
        metric.status === 'stale' ? 'Last known · evidence stale' : 'Last known · not confirmed',
      tone: 'amber' as const,
      text:
        metric.status === 'stale'
          ? `Not confirmed current. This finding was still open at the last eligible evidence (${gstTime(finding.lastObservedAt)}). No eligible ${inlineLabel(finding.metric)} reading has arrived within the ${freshness} freshness limit, so its present state is unknown.`
          : `Not confirmed current. This finding was still open at the last eligible evidence (${gstTime(finding.lastObservedAt)}), but recent ${inlineLabel(finding.metric)} readings cannot be used, so its present state is unknown.`,
    }
  return {
    kind,
    title,
    badge: 'Current',
    tone: 'red' as const,
    text: `Current: ${inlineLabel(finding.metric)} has been ${higher} than this patient's personal baseline since ${gstTime(finding.startTime)}, confirmed at ${gstTime(finding.openedAt)}. Latest eligible evidence: ${gstTime(finding.lastObservedAt)}.`,
  }
}

export function metricPresentation(metric: AnalysisMetric, result: PersonalAnalysisResult) {
  const item = result.metrics[metric]
  const label = inlineLabel(metric)
  const unstable = item.quality === 'unstable'
  const { minDays, minBins } = result.settings.baseline
  switch (item.status) {
    case 'ready':
      return {
        label: 'Baseline ready',
        tone: 'teal' as const,
        detail: unstable
          ? 'Analysed. The latest reading is unstable and was not used; earlier eligible readings were.'
          : 'Analysed against this patient’s personal baseline.',
      }
    case 'warming_up': {
      const needs = [
        item.reasonCodes.includes('insufficient_distinct_days') &&
          `eligible readings on at least ${minDays} different days (UTC)`,
        item.reasonCodes.includes('insufficient_eligible_bins') &&
          `at least ${minBins} eligible five-minute periods`,
      ].filter(Boolean)
      return {
        label: 'Learning baseline',
        tone: 'muted' as const,
        detail: `Still learning this patient’s baseline. Needs ${needs.join(' and ') || 'more eligible history'} before the analysis window. No findings are possible yet.`,
      }
    }
    case 'stale':
      return {
        label: 'Readings stale',
        tone: 'amber' as const,
        detail: `No eligible ${label} reading within the last ${hours(result.settings.freshnessHours[metric])}. Latest reading: ${gstTime(item.measuredAt)}.`,
      }
    case 'insufficient_signal':
      return {
        label: unstable ? 'Withheld · unstable readings' : 'Insufficient recent signal',
        tone: 'amber' as const,
        detail: unstable
          ? `Recent ${label} readings are marked unstable and were withheld from analysis.`
          : `No usable ${label} readings in the ${result.settings.analysisWindowDays}-day analysis window.`,
      }
    default:
      return {
        label: 'Unavailable',
        tone: 'muted' as const,
        detail: 'No analysis for this metric.',
      }
  }
}

export function latestPresentation(metric: AnalysisMetric, result: PersonalAnalysisResult) {
  const item = result.metrics[metric]
  if (item.latest === null) return 'Latest: unavailable'
  const value = formatMetricValue(metric, item.latest)
  return item.quality === 'unstable'
    ? `Latest: ${value} · unstable, withheld from analysis`
    : `Latest: ${value} · ${gstTime(item.measuredAt)}`
}

/** Caption under the large latest value in a metric tile (the value itself is shown above). */
export function latestCaption(metric: AnalysisMetric, result: PersonalAnalysisResult) {
  const item = result.metrics[metric]
  if (item.latest === null) return 'No latest reading'
  return item.quality === 'unstable'
    ? 'Latest reading · unstable, withheld from analysis'
    : `Latest reading · ${gstTime(item.measuredAt)}`
}

export function trendPresentation(metric: AnalysisMetric, result: PersonalAnalysisResult) {
  const trend = result.metrics[metric].trend
  const { windowHours, minBins, minCoverageHours } = result.settings.trends
  if (trend.status === 'available') return `Trend (last ${hours(windowHours)}): ${trend.direction}`
  if (trend.status === 'stale') return 'Trend unavailable: readings stale'
  const parts: string[] = []
  if (trend.reasonCodes.includes('insufficient_eligible_bins'))
    parts.push(`${trend.eligibleBins} of ${minBins} five-minute periods`)
  if (trend.reasonCodes.includes('insufficient_timestamp_coverage'))
    parts.push(
      `readings cover ${Math.round(trend.coverageHours * 60)} min of the ${hours(minCoverageHours)} needed`,
    )
  return parts.length ? `Trend unavailable: ${parts.join('; ')}` : 'Trend unavailable'
}

export function analysisHeadline(result: PersonalAnalysisResult) {
  const kinds = result.findings.map((finding) =>
    findingKind(finding, result.metrics[finding.metric]),
  )
  const count = (kind: FindingKind) => kinds.filter((item) => item === kind).length
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
  const statuses = analysisMetrics.map((metric) => result.metrics[metric].status)
  if (result.status === 'empty') return 'No readings were available for analysis.'
  if (count('current'))
    return `${plural(count('current'), 'current finding')} to review${count('resolved') ? `; ${count('resolved')} resolved` : ''}.`
  if (count('last-known'))
    return `No confirmed current finding. ${plural(count('last-known'), 'finding')} still open at the last eligible evidence; readings are stale.`
  if (count('resolved'))
    return `No current finding. ${plural(count('resolved'), 'earlier finding')} resolved.`
  if (statuses.includes('ready'))
    return 'No sustained difference from the personal baseline in the analysis window.'
  if (statuses.every((status) => status === 'warming_up'))
    return 'Still learning this patient’s personal baseline. No findings yet.'
  if (statuses.includes('stale')) return 'Readings are stale. No current analysis is possible.'
  return 'Not enough recent usable readings for analysis.'
}
