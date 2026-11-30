import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { dateLabel } from '../../data/demo'
import type { InsightMetric, dailySeries } from './model'
import { metricInfo, valueLabel } from './model'

export function InsightChart({
  points,
  metric,
  small = false,
}: {
  points: ReturnType<typeof dailySeries>
  metric: InsightMetric
  small?: boolean
}) {
  const info = metricInfo[metric]
  const values = points.flatMap((point) => (point.value === null ? [] : [point.value]))
  const low = Math.min(...values)
  const high = Math.max(...values)
  // Keep normal small changes in proportion while retaining outlying values.
  const domain: [number, number] =
    metric === 'heartRate'
      ? [Math.max(0, Math.floor(low / 5) * 5 - 5), Math.ceil(high / 5) * 5 + 5]
      : metric === 'spo2'
        ? [Math.max(0, Math.floor(low) - 3), 100]
        : metric === 'temperature'
          ? [Math.floor(low) - 1, Math.ceil(high) + 1]
          : [Math.min(0, Math.floor(low)), Math.max(100, Math.ceil(high))]
  if (!points.some((point) => point.value !== null))
    return (
      <div className={small ? 'ai-spark-empty' : 'ai-chart-empty'}>
        No {info.label.toLowerCase()} readings in this period.
      </div>
    )
  return (
    <div
      className={small ? 'ai-spark' : 'ai-history-chart'}
      role="group"
      aria-label={`${info.label} ${small ? 'daily trend' : `history in ${info.unit}; use arrow keys to explore`}`}
    >
      <ResponsiveContainer width="100%" height="100%" minWidth={0}>
        <LineChart
          data={points}
          margin={
            small
              ? { top: 5, bottom: 5, left: 3, right: 3 }
              : { top: 15, right: 18, bottom: 8, left: 0 }
          }
          accessibilityLayer={!small}
        >
          {!small && <CartesianGrid vertical={false} stroke="var(--line)" strokeDasharray="3 5" />}
          <XAxis
            hide={small}
            dataKey="time"
            type="number"
            domain={['dataMin', 'dataMax']}
            tickFormatter={(value: number) => dateLabel(value)}
            tick={{ fill: 'var(--muted)', fontSize: 11 }}
            minTickGap={35}
            axisLine={false}
            tickLine={false}
          />
          <YAxis
            hide={small}
            width={48}
            domain={domain}
            allowDecimals={metric === 'temperature'}
            tick={{ fill: 'var(--muted)', fontSize: 11 }}
            tickFormatter={(value) => Number(value).toFixed(info.precision)}
            axisLine={false}
            tickLine={false}
          />
          {!small && (
            <Tooltip
              content={({ active, payload }) => {
                const point = payload?.[0]?.payload as (typeof points)[number] | undefined
                return active && point ? (
                  <div className="chart-tooltip">
                    <strong>{valueLabel(point.value, metric)}</strong>
                    <p>{dateLabel(point.time)} · Daily average (GST)</p>
                    <small>{point.count} available readings; unstable values included</small>
                  </div>
                ) : null
              }}
            />
          )}
          <Line
            type="linear"
            dataKey="value"
            stroke={info.color}
            strokeWidth={2}
            dot={small ? false : { r: 3 }}
            activeDot={small ? false : { r: 5 }}
            connectNulls={false}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  )
}
