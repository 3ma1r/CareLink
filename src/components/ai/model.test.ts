import { describe, expect, it } from 'vitest'
import { completeness, dailySeries, insightValue, periodReadings } from './model'
import { DAY } from '../../data/demo'
import type { Reading } from '../../data/demo'

const now = Date.parse('2026-11-09T12:00:00+04:00')
const row: Reading = {
  id: 'synthetic',
  time: now,
  heartRate: 72,
  spo2: 98,
  temperature: 36.5,
  movement: 0,
  quality: { heartRate: 'Good', spo2: 'Good', temperature: 'Good' },
}
describe('AI Insights data presentation', () => {
  it('has no invented score for empty history', () => {
    expect(completeness([]).percent).toBeNull()
    expect(dailySeries([], now, 90, 'heartRate')).toHaveLength(90)
    expect(dailySeries([], now, 90, 'heartRate').every((point) => point.value === null)).toBe(true)
  })
  it('counts only finite available fields; zero movement is a real value', () => {
    expect(completeness([row])).toMatchObject({ percent: 100, goodVitals: 3 })
    const missing: Reading = {
      ...row,
      spo2: 101,
      temperature: NaN,
      quality: { ...row.quality, heartRate: 'Missing' },
    }
    expect(completeness([missing])).toMatchObject({
      total: 4,
      present: 1,
      percent: 25,
      goodVitals: 0,
    })
    expect(insightValue({ ...row, movement: Infinity }, 'movement')).toBeNull()
  })
  it('includes unstable data honestly without counting it as good quality', () => {
    expect(
      completeness([{ ...row, quality: { ...row.quality, heartRate: 'Unstable' } }]),
    ).toMatchObject({ percent: 100, goodVitals: 2, unstableVitals: 1 })
  })
  it('aggregates by GST day without filling gaps or including future/out-of-period values', () => {
    const rows = [
      row,
      { ...row, id: 'second', heartRate: 80 },
      { ...row, time: now - 3 * DAY },
      { ...row, time: now + DAY },
      { ...row, time: now - 8 * DAY },
    ]
    const points = dailySeries(rows, now, 7, 'heartRate')
    expect(points.at(-1)).toMatchObject({ value: 76, count: 2 })
    expect(points.at(-2)).toMatchObject({ value: null, count: 0 })
    expect(periodReadings(rows, now, 7)).toHaveLength(3)
    expect(rows).toHaveLength(5)
  })
})
