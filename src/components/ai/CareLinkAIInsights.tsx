import { useMemo, useState } from 'react'
import type { CSSProperties, FormEvent } from 'react'
import {
  ArrowUpRight,
  ChartNoAxesCombined,
  Clock3,
  Lightbulb,
  MessageCircle,
  Send,
  ShieldCheck,
  Sparkles,
} from 'lucide-react'
import { Link } from 'react-router-dom'
import { useCare } from '../../state'
import { useAuth } from '../../auth/AuthProvider'
import { useDevice } from '../../device/DeviceProvider'
import { stamp } from '../../data/demo'
import { Segments } from '../UI'
import { BodyMonitor, QualityRing } from './BodyMonitor'
import { monitorIcons } from './icons'
import { InsightChart } from './InsightChart'
import {
  completeness,
  dailySeries,
  insightMetrics,
  insightValue,
  metricInfo,
  periodReadings,
  valueLabel,
} from './model'
import type { InsightMetric, MonitorMetric } from './model'
import { gstTime, personalAnalysisEnabled } from './personalAnalysis'
import { usePersonalAnalysis } from './usePersonalAnalysis'
import { PersonalBaselineResult } from './PersonalBaselineResult'
import './insights.css'

function AskCareLink() {
  const [draft, setDraft] = useState('')
  const [messages, setMessages] = useState<string[]>([])
  function submit(event: FormEvent) {
    event.preventDefault()
    if (!draft.trim()) return
    setMessages((previous) => [...previous.slice(-4), draft.trim()])
    setDraft('')
  }
  return (
    <section className="ai-panel ai-chat" aria-labelledby="ai-chat-title">
      <header>
        <h3 id="ai-chat-title">
          <MessageCircle size={19} />
          Ask CareLink AI
        </h3>
        <span className="ai-tag">Coming later</span>
      </header>
      <p>
        A space for questions about your patient's readings. AI integration is not connected yet.
      </p>
      <div
        className="ai-conversation"
        role="log"
        aria-label="Local conversation preview"
        aria-live="polite"
      >
        {!messages.length && (
          <div className="ai-chat-welcome">
            <Sparkles size={20} />
            <span>
              What would you like to understand?
              <small>Try a question below to preview the conversation.</small>
            </span>
          </div>
        )}
        {messages.map((message, index) => (
          <div key={index} className="ai-chat-exchange">
            <p className="ai-question">
              <strong>You</strong>
              {message}
            </p>
            <p className="ai-answer">
              <strong>CareLink AI · Preview</strong>AI answers are coming later. Your question stays
              in this page session and has not been sent or saved. You can explore the available
              readings in AI Health Story.
            </p>
          </div>
        ))}
      </div>
      <div className="ai-suggestions">
        {['How has heart rate changed?', 'What does data quality mean?'].map((question) => (
          <button type="button" key={question} onClick={() => setDraft(question)}>
            {question}
          </button>
        ))}
      </div>
      <form onSubmit={submit}>
        <label htmlFor="ai-question-input">Your question</label>
        <div className="ai-input-row">
          <input
            id="ai-question-input"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            maxLength={500}
            placeholder="Ask about the available readings…"
          />
          <button type="submit" disabled={!draft.trim()} aria-label="Preview question">
            <Send size={19} />
          </button>
        </div>
      </form>
      <footer>
        <span>Local preview · no AI request is made</span>
        {messages.length > 0 && (
          <button type="button" onClick={() => setMessages([])}>
            Clear conversation
          </button>
        )}
      </footer>
    </section>
  )
}

function InsightsContent() {
  const care = useCare()
  const device = useDevice()
  const { patient } = useAuth()
  // Inert until Generate AI Analysis is pressed, and only when the pilot is enabled.
  const analysis = usePersonalAnalysis(patient?.id, device.device?.id)
  const analysing = personalAnalysisEnabled && analysis.state.status === 'loading'
  const [selected, setSelected] = useState<MonitorMetric>('heartRate')
  const [storyMetric, setStoryMetric] = useState<InsightMetric>('heartRate')
  const [period, setPeriod] = useState('7D')
  const [analysisNotice, setAnalysisNotice] = useState(false)
  const days = Number.parseInt(period)
  // Reuse the existing owner-scoped provider. No new queries or analysis calls.
  const rows = useMemo(
    () => periodReadings(care.readings, care.dataNow, days),
    [care.readings, care.dataNow, days],
  )
  const quality = useMemo(() => completeness(rows), [rows])
  const series = useMemo(
    () =>
      Object.fromEntries(
        insightMetrics.map((metric) => [metric, dailySeries(rows, care.dataNow, days, metric)]),
      ) as Record<InsightMetric, ReturnType<typeof dailySeries>>,
    [rows, care.dataNow, days],
  )
  const latest = rows.at(-1)
  const labels = Object.fromEntries(
    insightMetrics.map((metric) => [
      metric,
      valueLabel(latest ? insightValue(latest, metric) : null, metric),
    ]),
  ) as Record<MonitorMetric, string>
  const eventStatus = (type: 'fall' | 'sos') => {
    if (care.alertError) return 'Status unavailable'
    if (care.alertsLoading) return 'Loading alerts'
    const count = care.alerts.filter(
      (alert) => alert.type === type && alert.status === 'Active',
    ).length
    return count ? `${count} active ${count === 1 ? 'alert' : 'alerts'}` : 'No active alerts loaded'
  }
  labels.fall = eventStatus('fall')
  labels.sos = eventStatus('sos')
  function select(metric: MonitorMetric) {
    setSelected(metric)
    if (metric !== 'fall' && metric !== 'sos') setStoryMetric(metric)
  }
  const selectedEvent = selected === 'fall' || selected === 'sos'
  const SelectedIcon = monitorIcons[selected]
  const stale = !!latest && care.dataNow - latest.time > 5 * 60_000
  return (
    <section className="carelink-ai" aria-labelledby="carelink-ai-title">
      <header className="ai-section-heading">
        <div>
          <span className="ai-overline">A CLEARER PICTURE OF CARE</span>
          <h2 id="carelink-ai-title">
            <Sparkles size={24} />
            CareLink AI Insights
          </h2>
          <p>Your wearable data, brought together. A foundation for future AI support.</p>
        </div>
        <div className="ai-heading-side">
          {!personalAnalysisEnabled && <span className="ai-tag">AI integration coming later</span>}
          <div className={`ai-source-note${stale ? ' stale' : ''}`}>
            <Clock3 size={15} />
            <span>
              {care.sampleMode ? 'Test mode · sample readings' : 'Available wearable readings'} ·{' '}
              {latest
                ? `Last measured ${stamp(latest.time)}${stale ? ' · Readings may be stale' : ''}`
                : 'No measurements in this period'}
            </span>
          </div>
        </div>
      </header>
      {!care.sampleMode && (device.loading || device.error || !care.online) && (
        <p className="ai-data-notice" role="status">
          {device.error
            ? 'Unable to refresh wearable data. Any displayed readings are previously loaded data.'
            : !care.online
              ? 'You are offline. Showing previously loaded readings only.'
              : 'Refreshing available wearable readings…'}
        </p>
      )}
      <section className="ai-panel ai-summary ai-hero" aria-labelledby="ai-summary-title">
        <header>
          <h3 id="ai-summary-title">
            <Sparkles size={19} />
            AI Health Summary
          </h3>
          <span className="ai-tag">Data overview</span>
        </header>
        <div className="ai-hero-grid">
          <div className="ai-hero-main">
            <div className="ai-summary-observation">
              <span className="ai-summary-symbol">
                <Sparkles size={25} />
              </span>
              <div>
                <h4>
                  {rows.length
                    ? `${rows.length.toLocaleString()} loaded measurements to explore`
                    : 'Your next chapter starts with a reading'}
                </h4>
                <p>
                  {rows.length
                    ? `This ${period} view contains ${quality.present.toLocaleString()} available metric fields out of ${quality.total.toLocaleString()}. Explore each metric below to see the recorded pattern.`
                    : 'Wearable measurements will appear here when they are available. No health conclusions can be drawn from an empty history.'}
                </p>
                <ul>
                  <li>{quality.unstableVitals} available vital fields marked unstable.</li>
                  <li>Missing values are left as gaps, never estimated.</li>
                </ul>
              </div>
            </div>
            <div className="ai-recommendation">
              <Lightbulb size={18} />
              <p>
                Suggested next step: review measurement quality and the existing Personalized
                Insights above for context.
              </p>
            </div>
          </div>
          <footer className="ai-hero-action">
            {personalAnalysisEnabled && (
              <div>
                <h4>Personal baseline analysis</h4>
                <p>
                  Compares the readings with this patient’s own baseline. Runs only when you ask,
                  separately from Personalized Insights and health alerts.
                </p>
              </div>
            )}
            <button
              type="button"
              className="button secondary"
              onClick={
                personalAnalysisEnabled ? () => void analysis.run() : () => setAnalysisNotice(true)
              }
              disabled={analysing}
              aria-busy={analysing || undefined}
            >
              <Sparkles size={16} />
              {analysing ? 'Analysing…' : 'Generate AI Analysis'}
            </button>
            <small>
              {latest ? `Data timestamp · ${stamp(latest.time)}` : 'Data timestamp unavailable'}
              <br />
              {personalAnalysisEnabled
                ? 'Descriptive overview · personal baseline analysis runs on request'
                : 'Descriptive overview · no AI analysis generated'}
            </small>
            {analysis.state.status === 'ready' && (
              <small className="ai-last-run">
                <Clock3 size={13} />
                Last analysis as of {gstTime(analysis.state.data.asOf)}
              </small>
            )}
          </footer>
        </div>
        {personalAnalysisEnabled ? (
          <PersonalBaselineResult state={analysis.state} />
        ) : (
          analysisNotice && (
            <p role="status" className="ai-data-notice">
              AI analysis is coming later. No model was called, and no analysis has been generated.
            </p>
          )
        )}
      </section>
      <div className="ai-layout">
        <div className="ai-visual-column">
          <BodyMonitor
            theme={care.resolvedTheme}
            selected={selected}
            onSelect={select}
            labels={labels}
            percent={quality.percent}
          />
          <div id="ai-selected-detail" className="ai-panel ai-selected-detail" aria-live="polite">
            <h3>
              <SelectedIcon size={19} />
              {metricInfo[selected].label}
            </h3>
            <strong>{labels[selected]}</strong>
            {selectedEvent ? (
              <>
                <p>
                  {care.alertError || care.alertsLoading
                    ? 'Alert status cannot currently be confirmed.'
                    : 'Status reflects loaded CareLink alerts, not a guarantee of continuous detection or phone receipt.'}
                </p>
                <Link to="/alerts" className="ai-text-link">
                  Open Alerts <ArrowUpRight size={15} />
                </Link>
              </>
            ) : (
              <>
                <p>
                  {selected === 'movement'
                    ? 'Movement is the wearable sensor measure, not steps or exercise minutes.'
                    : `Latest measurement quality: ${latest ? latest.quality[selected] : 'Unavailable'}. Unstable values remain visible and should be interpreted cautiously.`}
                </p>
                <small>
                  {latest
                    ? `Measured ${stamp(latest.time)}`
                    : 'Values are not estimated when readings are missing.'}
                </small>
              </>
            )}
          </div>
        </div>
        <div className="ai-content-column">
          <section aria-labelledby="ai-key-title">
            <header className="ai-subheading">
              <h3 id="ai-key-title">
                <ChartNoAxesCombined size={19} />
                Key Insights
              </h3>
              <small>Choose a metric</small>
            </header>
            <div className="ai-key-grid">
              {insightMetrics.map((metric) => {
                const Icon = monitorIcons[metric]
                const values = rows.flatMap((row) => {
                  const value = insightValue(row, metric)
                  return value === null ? [] : [value]
                })
                const average = values.length
                  ? values.reduce((a, b) => a + b, 0) / values.length
                  : null
                return (
                  <article
                    className={`ai-key-card ${selected === metric ? 'selected' : ''}`}
                    key={metric}
                    style={{ '--metric-color': metricInfo[metric].color } as CSSProperties}
                  >
                    <button
                      type="button"
                      onClick={() => select(metric)}
                      aria-pressed={selected === metric}
                      aria-controls="ai-selected-detail"
                    >
                      <span>
                        <Icon size={17} />
                        {metricInfo[metric].label}
                      </span>
                      <ArrowUpRight size={14} />
                      <strong>
                        {latest ? valueLabel(insightValue(latest, metric), metric) : 'Unavailable'}
                      </strong>
                    </button>
                    <small>Average: {valueLabel(average, metric)}</small>
                    <span className="ai-metric-status">
                      {!values.length
                        ? 'Awaiting readings'
                        : metric === 'movement'
                          ? 'Sensor readings'
                          : latest && insightValue(latest, metric) !== null
                            ? `${latest.quality[metric]} quality`
                            : 'Latest unavailable'}
                    </span>
                    <InsightChart points={series[metric]} metric={metric} small />
                    <details>
                      <summary>Details</summary>
                      <p>
                        {values.length} of {rows.length} loaded measurements have an available
                        value. Daily averages include unstable readings.
                        {metric === 'movement'
                          ? ' This is not a step count; movement quality is not independently scored.'
                          : ''}
                      </p>
                    </details>
                  </article>
                )
              })}
            </div>
          </section>
          <section className="ai-panel ai-story" aria-labelledby="ai-story-title">
            <header>
              <h3 id="ai-story-title">
                <ChartNoAxesCombined size={19} />
                AI Health Story
              </h3>
              <Segments
                label="AI history period"
                value={period}
                onChange={setPeriod}
                options={['7D', '30D', '90D'].map((value) => ({ value, label: value }))}
              />
            </header>
            <p>Recorded history · daily averages, with each metric's own units and scale.</p>
            <div className="ai-metric-tabs" role="group" aria-label="AI history metric">
              {insightMetrics.map((metric) => (
                <button
                  type="button"
                  key={metric}
                  aria-pressed={storyMetric === metric}
                  onClick={() => setStoryMetric(metric)}
                >
                  <i style={{ background: metricInfo[metric].color }} />
                  {metricInfo[metric].label}
                </button>
              ))}
            </div>
            <h4>
              {metricInfo[storyMetric].label} · {metricInfo[storyMetric].unit}
            </h4>
            <InsightChart points={series[storyMetric]} metric={storyMetric} />
            <p className="ai-chart-note">
              {period === '90D'
                ? 'Limited coverage: the dashboard loads up to 30 days, not a complete 90-day history. '
                : ''}
              Charts use the dashboard's loaded data (up to 2,000 history readings and the latest
              reading). Gaps are not evidence of inactivity. Hover or use arrow keys to explore.
            </p>
          </section>
        </div>
      </div>
      <div className="ai-bottom-grid">
        <AskCareLink />
        <section className="ai-panel ai-reliability" aria-labelledby="ai-reliability-title">
          <header>
            <h3 id="ai-reliability-title">
              <ShieldCheck size={19} />
              Data Reliability
            </h3>
            <span className="ai-tag">{period} view</span>
          </header>
          <div className="ai-reliability-overview">
            <QualityRing percent={quality.percent} />
            <div>
              <h4>Loaded measurement completeness</h4>
              <p>
                {quality.present.toLocaleString()} / {quality.total.toLocaleString()} available
                fields
              </p>
              <small>
                Heart rate, SpO₂, temperature and movement across {rows.length.toLocaleString()}{' '}
                loaded records.
              </small>
            </div>
          </div>
          <dl>
            <div>
              <dt>Good-quality vital fields</dt>
              <dd>{quality.goodVitals.toLocaleString()}</dd>
            </div>
            <div>
              <dt>Unstable vital fields</dt>
              <dd>{quality.unstableVitals.toLocaleString()}</dd>
            </div>
            <div>
              <dt>Missing / invalid fields</dt>
              <dd>{(quality.total - quality.present).toLocaleString()}</dd>
            </div>
          </dl>
          <p>
            This is a field-completeness calculation, not an AI confidence score, clinical accuracy
            score or monitoring uptime. Movement has no independent quality flag. Fall and SOS
            events are not included in this percentage.
          </p>
        </section>
      </div>
    </section>
  )
}

export function CareLinkAIInsights() {
  const { patient } = useAuth()
  const { device } = useDevice()
  // Discard local questions and selections if the patient or paired device changes.
  return <InsightsContent key={`${patient?.id ?? 'none'}:${device?.id ?? 'none'}`} />
}
