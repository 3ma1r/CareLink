import { FlaskConical, ShieldCheck, Watch } from 'lucide-react'
import { Badge } from '../UI'
import {
  analysisHeadline,
  analysisMetrics,
  findingKind,
  findingPresentation,
  formatDelta,
  formatMetricValue,
  gstTime,
  latestCaption,
  metricLabel,
  metricPresentation,
  shortGstTime,
  trendPresentation,
  utcTime,
} from './personalAnalysis'
import type {
  AnalysisErrorDetail,
  AnalysisFinding,
  AnalysisMetric,
  PersonalAnalysisResult,
} from './personalAnalysis'
import type { PersonalAnalysisState } from './usePersonalAnalysis'

const errorText = {
  disabled:
    'Personal baseline analysis is switched off. Health alerts and SOS continue to work independently.',
  unavailable:
    'Personal baseline analysis is unavailable right now. Health alerts and SOS continue to work independently.',
  invalid:
    'The analysis response could not be verified, so nothing is shown. Health alerts and SOS continue to work independently.',
  scope:
    'The analysis response did not match the selected patient and device, so it was discarded.',
  'no-device': 'Pair a wearable before running a personal baseline analysis.',
  signin: 'Sign in again to run a personal baseline analysis. No readings were analysed.',
  'not-found':
    'This patient and wearable could not be confirmed for your account, so no readings were analysed.',
  withheld:
    'Analysis withheld: the complete 36-day reading history could not be confirmed, so no partial result is shown.',
}

function withheldDetail(detail: AnalysisErrorDetail | undefined) {
  if (!detail || detail.independentCount === undefined) return ''
  return ` Read ${detail.rowsFetched ?? 0} of ${detail.independentCount} readings${detail.reason ? ` (${detail.reason.replace(/_/g, ' ')})` : ''}.`
}

function Coverage({ result }: { result: PersonalAnalysisResult }) {
  const coverage = result.coverage
  if (!coverage) return null
  const { minBins, minDays } = result.settings.baseline
  return (
    <details className="pb-details pb-coverage">
      <summary>Data coverage used for this analysis</summary>
      <p id="pb-coverage-note" className="pb-coverage-note">
        Readings from {gstTime(result.fetch?.windowStart)} to {gstTime(result.asOf)} (36 days).
        Baseline needs {minBins} eligible five-minute periods on {minDays} UTC dates.
      </p>
      <div className="pb-table-scroll">
        <table aria-label="Data coverage by metric" aria-describedby="pb-coverage-note">
          <thead>
            <tr>
              <th scope="col">Metric</th>
              <th scope="col">Latest reading</th>
              <th scope="col">Good / unstable / missing</th>
              <th scope="col">Baseline periods</th>
              <th scope="col">Baseline days</th>
              <th scope="col">Recent periods (7 d)</th>
              <th scope="col">Shown as</th>
            </tr>
          </thead>
          <tbody>
            {analysisMetrics.map((metric) => {
              const item = coverage.metrics[metric]
              const counts = item.readings36d
              return (
                <tr key={metric} data-metric={metric}>
                  <th scope="row">{metricLabel(metric)}</th>
                  <td>{shortGstTime(item.latestReadingAt)}</td>
                  <td>
                    {counts.good} / {counts.unstable} / {counts.missingInvalid}
                  </td>
                  <td>
                    {item.eligibleBaselineBins} of {minBins}
                  </td>
                  <td>
                    {item.distinctEligibleDays} of {minDays}
                  </td>
                  <td>{item.recentEligibleBins}</td>
                  <td>{metricPresentation(metric, result).label}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </details>
  )
}

/** Timeline of the episode, using only the times the analysis returned. */
function Times({ finding }: { finding: AnalysisFinding }) {
  const steps: [string, string | null, string][] = [
    ['First qualifying period', finding.startTime, gstTime(finding.startTime)],
    ['Opened', finding.openedAt, gstTime(finding.openedAt)],
    ['Last eligible evidence', finding.lastObservedAt, gstTime(finding.lastObservedAt)],
    [
      'Resolved',
      finding.resolvedAt,
      finding.resolvedAt ? gstTime(finding.resolvedAt) : 'Not resolved',
    ],
  ]
  return (
    <dl className="pb-times">
      {steps.map(([label, iso, text]) => (
        <div key={label} className={iso ? 'reached' : 'pending'}>
          <dt>{label}</dt>
          <dd>{text}</dd>
        </div>
      ))}
    </dl>
  )
}

/** Baseline readiness bars, shown only when the response includes coverage counts. */
function BaselineBars({
  metric,
  result,
}: {
  metric: AnalysisMetric
  result: PersonalAnalysisResult
}) {
  const coverage = result.coverage?.metrics[metric]
  if (!coverage) return null
  const { minBins, minDays } = result.settings.baseline
  const learning = coverage.baselineStatus !== 'ready'
  const bars: [string, number, number][] = [
    ['Baseline periods', coverage.eligibleBaselineBins, minBins],
    ['Baseline days', coverage.distinctEligibleDays, minDays],
  ]
  return (
    <div className={`pb-bars ${learning ? 'learning' : 'ready'}`}>
      {learning && result.metrics[metric].status !== 'warming_up' && (
        <p className="pb-also-learning">Baseline also still learning</p>
      )}
      {bars.map(([label, value, required]) => (
        <div key={label} className="pb-bar">
          <span>{label}</span>
          <span
            className="pb-track"
            role="progressbar"
            aria-label={`${metricLabel(metric)} ${label.toLowerCase()}`}
            aria-valuemin={0}
            aria-valuemax={required}
            aria-valuenow={Math.min(value, required)}
            aria-valuetext={`${value} of ${required}`}
          >
            <span style={{ width: `${Math.min(100, (value / required) * 100)}%` }} />
          </span>
          <span className="pb-bar-count">
            {value} / {required}
          </span>
        </div>
      ))}
    </div>
  )
}

function Finding({
  finding,
  result,
}: {
  finding: AnalysisFinding
  result: PersonalAnalysisResult
}) {
  const view = findingPresentation(finding, result)
  const { episodes } = result.settings
  return (
    <article
      className={`pb-finding ${view.kind}`}
      data-episode-id={finding.id}
      data-finding-kind={view.kind}
      aria-label={`${view.title}, ${view.badge}`}
    >
      <div className="pb-finding-main">
        <header>
          <Badge tone={view.tone}>{view.badge}</Badge>
          <h5>{view.title}</h5>
        </header>
        <p>{view.text}</p>
        <Times finding={finding} />
      </div>
      <dl className="pb-evidence">
        <div>
          <dt>Strongest evidence</dt>
          <dd>{formatMetricValue(finding.metric, finding.value)}</dd>
        </div>
        <div>
          <dt>Personal baseline</dt>
          <dd>{formatMetricValue(finding.metric, finding.baseline)}</dd>
        </div>
        <div className="pb-delta">
          <dt>Difference</dt>
          <dd>{formatDelta(finding.metric, finding.signedDelta)}</dd>
        </div>
        <div>
          <dt>Five-minute periods</dt>
          <dd>{finding.bins}</dd>
        </div>
      </dl>
      <details className="pb-details">
        <summary>Finding details</summary>
        <dl>
          <div>
            <dt>Episode ID</dt>
            <dd>
              <code>{finding.id}</code>
            </dd>
          </div>
          <div>
            <dt>First qualifying period</dt>
            <dd>
              {gstTime(finding.startTime)} <small>({utcTime(finding.startTime)})</small>
            </dd>
          </div>
          <div>
            <dt>Opened</dt>
            <dd>
              {gstTime(finding.openedAt)} <small>({utcTime(finding.openedAt)})</small>
            </dd>
          </div>
          <div>
            <dt>Last eligible evidence</dt>
            <dd>
              {gstTime(finding.lastObservedAt)} <small>({utcTime(finding.lastObservedAt)})</small>
            </dd>
          </div>
          <div>
            <dt>Resolved</dt>
            <dd>
              {finding.resolvedAt ? (
                <>
                  {gstTime(finding.resolvedAt)} <small>({utcTime(finding.resolvedAt)})</small>
                </>
              ) : (
                'Not resolved'
              )}
            </dd>
          </div>
          <div>
            <dt>Strongest evidence</dt>
            <dd>{formatMetricValue(finding.metric, finding.value)}</dd>
          </div>
          <div>
            <dt>Personal baseline</dt>
            <dd>{formatMetricValue(finding.metric, finding.baseline)}</dd>
          </div>
          <div>
            <dt>Difference</dt>
            <dd>{formatDelta(finding.metric, finding.signedDelta)}</dd>
          </div>
          <div>
            <dt>Qualifying five-minute periods</dt>
            <dd>{finding.bins}</dd>
          </div>
          <div>
            <dt>Rule</dt>
            <dd>
              Opens after {episodes.startBins} consecutive periods at least{' '}
              {episodes.startDeviation} robust spreads from baseline; resolves after{' '}
              {episodes.resolveBins} consecutive periods within {episodes.resolveDeviation} robust
              spreads.
            </dd>
          </div>
          <div>
            <dt>Analysis as of</dt>
            <dd>
              {gstTime(result.asOf)} <small>({utcTime(result.asOf)})</small>
            </dd>
          </div>
        </dl>
        <p>
          A statistical difference from this patient’s own baseline, not a diagnosis. Fixed-rule
          health alerts and SOS are separate and unaffected.
        </p>
      </details>
    </article>
  )
}

function Result({ result }: { result: PersonalAnalysisResult }) {
  const { run, settings, source } = result
  return (
    <>
      {run.synthetic && (
        <p className="pb-synthetic" role="note">
          <FlaskConical size={15} />
          <span>
            <strong>{run.label ?? 'SYNTHETIC TEST - NOT REAL PATIENT DATA'}</strong>
            Replay clock {gstTime(run.replayTime)} ({utcTime(run.replayTime)}) ·{' '}
            {run.scenarioTitle ?? run.scenario}
            {run.runRef ? ` · run ${run.runRef}` : ''}. Replay readings are independent of the
            sample readings shown elsewhere on this page.
          </span>
        </p>
      )}
      {!run.synthetic && (
        <p className="pb-source" role="note">
          <Watch size={15} />
          <span>
            <strong>{run.label ?? 'Recorded wearable readings analysed locally'}</strong>
            Analysis time {gstTime(result.asOf)} · Latest measurement{' '}
            {gstTime(run.latestMeasurementAt)}
            {result.fetch
              ? ` · ${result.fetch.uniqueRows} readings from the last 36 days, matching an independent count of ${result.fetch.independentCount}`
              : ''}
            .
          </span>
        </p>
      )}
      <p className="pb-headline">{analysisHeadline(result)}</p>
      <ul className="pb-metrics" aria-label="Personal baseline status by metric">
        {analysisMetrics.map((metric) => {
          const view = metricPresentation(metric, result)
          const open = result.findings.find(
            (finding) => finding.metric === metric && finding.state === 'open',
          )
          const accent = open ? findingKind(open, result.metrics[metric]) : view.tone
          return (
            <li
              key={metric}
              data-metric={metric}
              data-status={result.metrics[metric].status}
              className={`pb-tile accent-${accent}`}
            >
              <div>
                <strong>{metricLabel(metric)}</strong>
                <Badge tone={view.tone}>{view.label}</Badge>
              </div>
              <span className="pb-tile-value">
                {formatMetricValue(metric, result.metrics[metric].latest)}
              </span>
              <p className="pb-latest">{latestCaption(metric, result)}</p>
              <p>{view.detail}</p>
              <BaselineBars metric={metric} result={result} />
              <small>{trendPresentation(metric, result)}</small>
            </li>
          )
        })}
      </ul>
      {result.findings.length > 0 && (
        <div className="pb-findings" aria-label="Personal baseline findings">
          {result.findings.map((finding) => (
            <Finding key={finding.id} finding={finding} result={result} />
          ))}
        </div>
      )}
      <Coverage result={result} />
      <footer className="pb-meta">
        <ShieldCheck size={14} />
        <small>
          Analysed as of {gstTime(result.asOf)} · readings up to {gstTime(result.dataAsOf)} ·{' '}
          {settings.analysisWindowDays}-day analysis window · stale after{' '}
          {settings.freshnessHours.heart_rate} h without an eligible reading ·{' '}
          {source.modelVersion ?? 'personal-baseline'} · source {source.vendorPinId ?? 'unknown'} ·
          request {result.requestId.slice(0, 8)}
        </small>
      </footer>
    </>
  )
}

export function PersonalBaselineResult({ state }: { state: PersonalAnalysisState }) {
  if (state.status === 'idle') return null
  return (
    <section
      className="pb-result"
      aria-labelledby="pb-title"
      aria-live="polite"
      aria-busy={state.status === 'loading'}
    >
      <header>
        <h4 id="pb-title">Personal baseline analysis</h4>
        <span className="ai-tag">V2 pilot · separate from Personalized Insights above</span>
      </header>
      {state.status === 'loading' && (
        <p role="status" className="ai-data-notice">
          Analysing the readings available now…
        </p>
      )}
      {state.status === 'error' && (
        <p role="status" className="ai-data-notice">
          {errorText[state.error]}
          {state.error === 'withheld' ? withheldDetail(state.detail) : ''}
        </p>
      )}
      {state.status === 'ready' && <Result result={state.data} />}
    </section>
  )
}
