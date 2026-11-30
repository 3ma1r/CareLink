import type { CSSProperties } from 'react'
import { monitorIcons } from './icons'
import { metricInfo } from './model'
import type { MonitorMetric } from './model'

const orbitOrder: MonitorMetric[] = ['heartRate', 'spo2', 'fall', 'temperature', 'movement', 'sos']

export function QualityRing({
  percent,
  compact = false,
}: {
  percent: number | null
  compact?: boolean
}) {
  return (
    <div
      className={`ai-quality-ring ${compact ? 'compact' : ''}`}
      role="img"
      aria-label={`Loaded measurement completeness: ${percent === null ? 'unavailable' : `${percent}%`}`}
    >
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle cx="50" cy="50" r="44" className="ai-ring-track" />
        <circle
          cx="50"
          cy="50"
          r="44"
          pathLength="100"
          strokeDasharray={`${percent ?? 0} 100`}
          className="ai-ring-value"
        />
      </svg>
      <span>
        <strong>{percent === null ? '—' : `${percent}%`}</strong>
        <small>{percent === null ? 'No data' : 'Complete fields'}</small>
      </span>
    </div>
  )
}

export function BodyMonitor({
  theme,
  selected,
  onSelect,
  labels,
  percent,
}: {
  theme: 'light' | 'dark'
  selected: MonitorMetric
  onSelect: (metric: MonitorMetric) => void
  labels: Record<MonitorMetric, string>
  percent: number | null
}) {
  return (
    <div className="ai-body-panel">
      <p className="ai-overline">CONNECTED CARE / INTERACTIVE VIEW</p>
      <div className="ai-body-stage">
        <svg
          className="ai-orbits"
          viewBox="0 0 400 620"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <ellipse cx="200" cy="310" rx="175" ry="270" transform="rotate(-13 200 310)" />
          <ellipse cx="200" cy="310" rx="175" ry="270" transform="rotate(20 200 310)" />
          <ellipse
            cx="200"
            cy="310"
            rx="192"
            ry="100"
            transform="rotate(28 200 310)"
            strokeDasharray="2 8"
          />
          <circle cx="35" cy="190" r="4" />
          <circle cx="365" cy="425" r="4" />
          <circle cx="310" cy="85" r="2" />
        </svg>
        <img
          className="ai-human"
          src={`/images/carelink-human-${theme}.png`}
          alt=""
          width="1024"
          height="1536"
          loading="lazy"
          decoding="async"
        />
        {orbitOrder.map((metric, index) => {
          const Icon = monitorIcons[metric]
          return (
            <button
              key={metric}
              type="button"
              className={`ai-orbit-button ai-orbit-${index}`}
              style={{ '--metric-color': metricInfo[metric].color } as CSSProperties}
              aria-label={`Explore ${metricInfo[metric].label}`}
              aria-pressed={selected === metric}
              aria-controls="ai-selected-detail"
              onClick={() => onSelect(metric)}
            >
              <span className="ai-orbit-icon">
                <Icon size={25} />
              </span>
              <strong>{metricInfo[metric].label}</strong>
              <small>{labels[metric]}</small>
            </button>
          )
        })}
        <div className="ai-body-quality">
          <QualityRing percent={percent} compact />
          <span>Monitoring Data Quality</span>
        </div>
      </div>
      <p className="ai-body-caption">
        Select a metric to explore its available readings.
        <br />
        Illustration only · not an anatomical assessment
      </p>
    </div>
  )
}
