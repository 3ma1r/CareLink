import { DAY, dateKey, dayStart, validValue } from '../../data/demo'
import type { Reading } from '../../data/demo'

export const insightMetrics = ['heartRate', 'spo2', 'temperature', 'movement'] as const
export type InsightMetric = (typeof insightMetrics)[number]
export type MonitorMetric = InsightMetric | 'fall' | 'sos'
export const metricInfo = {
  heartRate: { label: 'Heart Rate', unit: 'bpm', color: 'var(--coral)', precision: 0 },
  spo2: { label: 'SpO₂', unit: '%', color: 'var(--blue)', precision: 0 },
  temperature: { label: 'Temperature', unit: '°C', color: 'var(--amber)', precision: 1 },
  movement: { label: 'Movement', unit: 'sensor units', color: 'var(--accent)', precision: 1 },
  fall: { label: 'Fall Detection', unit: '', color: 'var(--accent)', precision: 0 },
  sos: { label: 'SOS', unit: '', color: 'var(--ai-purple)', precision: 0 },
} as const

export function insightValue(row: Reading, metric: InsightMetric): number | null {
  if (metric === 'movement')
    return row.movement !== null && Number.isFinite(row.movement) ? row.movement : null
  return row.quality[metric] === 'Missing' ? null : validValue(row, metric)
}
export function valueLabel(value: number | null, metric: InsightMetric) {
  return value === null
    ? 'Unavailable'
    : `${value.toFixed(metricInfo[metric].precision)} ${metricInfo[metric].unit}`
}
export function periodReadings(readings: Reading[], now: number, days: number) {
  return readings.filter(
    (row) => row.time >= dayStart(dateKey(now)) - (days - 1) * DAY && row.time <= now,
  )
}
export function completeness(readings: Reading[]) {
  const total = readings.length * insightMetrics.length
  let present = 0
  let goodVitals = 0
  let unstableVitals = 0
  for (const row of readings)
    for (const metric of insightMetrics) {
      if (insightValue(row, metric) === null) continue
      present++
      if (metric !== 'movement') {
        if (row.quality[metric] === 'Good') goodVitals++
        if (row.quality[metric] === 'Unstable') unstableVitals++
      }
    }
  return {
    total,
    present,
    goodVitals,
    unstableVitals,
    percent: total ? Math.round((present / total) * 100) : null,
  }
}
// One point per GST calendar day, including explicit gaps. Bounded to 90 points.
export function dailySeries(readings: Reading[], now: number, days: number, metric: InsightMetric) {
  const buckets = new Map<string, { sum: number; count: number }>()
  for (const row of periodReadings(readings, now, days)) {
    const value = insightValue(row, metric)
    if (value === null) continue
    const key = dateKey(row.time)
    const bucket = buckets.get(key) ?? { sum: 0, count: 0 }
    bucket.sum += value
    bucket.count++
    buckets.set(key, bucket)
  }
  const today = dayStart(dateKey(now))
  return Array.from({ length: days }, (_, i) => {
    const time = today - (days - 1 - i) * DAY
    const bucket = buckets.get(dateKey(time))
    return { time, value: bucket ? bucket.sum / bucket.count : null, count: bucket?.count ?? 0 }
  })
}
