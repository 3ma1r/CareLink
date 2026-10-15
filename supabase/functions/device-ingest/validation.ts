import { isGeneration } from '../_shared/bounded-json.ts'

export type ReadingIssue = { field: string; reason: 'TYPE' | 'RANGE' | 'QUALITY_CONSISTENCY' | 'TIMESTAMP_WINDOW' }
export function readingIssue(v: unknown, now = Date.now()): ReadingIssue | null {
  const issue = (field: string, reason: ReadingIssue['reason']): ReadingIssue => ({ field, reason })
  if (!v || typeof v !== 'object' || Array.isArray(v)) return issue('measurement', 'TYPE')
  const x = v as Record<string, unknown>
  if ('pairing_generation' in x && !isGeneration(x.pairing_generation)) return issue('pairing_generation', 'TYPE')
  if (
    typeof x.message_id !== 'string' ||
    x.message_id.length < 8 ||
    x.message_id.length > 80 ||
    typeof x.measured_at !== 'string'
  )
    return issue(typeof x.message_id !== 'string' || x.message_id.length < 8 || x.message_id.length > 80 ? 'message_id' : 'measured_at', 'TYPE')
  if (!['good', 'unstable', 'missing'].includes(String(x.quality ?? 'missing'))) return issue('quality', 'TYPE')
  if (x.confirmed_fall != null && typeof x.confirmed_fall !== 'boolean') return issue('confirmed_fall', 'TYPE')
  const range = (key: string, minimum: number, maximum: number) =>
    x[key] == null ||
    (typeof x[key] === 'number' &&
      Number.isFinite(x[key]) &&
      x[key] >= minimum &&
      x[key] <= maximum)
  for (const [key, minimum, maximum] of [['heart_rate', 20, 250], ['spo2', 50, 100],
    ['sensor_temperature', -20, 85], ['movement', 0, 1e6], ['battery_percent', 0, 100]] as const)
    if (!range(key, minimum, maximum)) return issue(key, 'RANGE')
  const qualityKeys = ['heart_rate_quality', 'spo2_quality', 'temperature_quality']
  const supplied = qualityKeys.filter((key) => x[key] != null)
  if (supplied.length !== 0 && supplied.length !== qualityKeys.length) return issue('metric_qualities', 'QUALITY_CONSISTENCY')
  if (supplied.length) {
    const qualities = qualityKeys.map((key) => String(x[key]))
    if (qualities.some((quality) => !['good', 'unstable', 'missing'].includes(quality)))
      return issue('metric_qualities', 'TYPE')
    const valueKeys = ['heart_rate', 'spo2', 'sensor_temperature']
    if (
      qualities.some((quality, index) => (x[valueKeys[index]] == null) !== (quality === 'missing'))
    )
      return issue('metric_qualities', 'QUALITY_CONSISTENCY')
    const expected = qualities.every((quality) => quality === 'missing')
      ? 'missing'
      : qualities.every((quality) => quality === 'good')
        ? 'good'
        : 'unstable'
    if (String(x.quality ?? 'missing') !== expected) return issue('quality', 'QUALITY_CONSISTENCY')
  }
  const hasLat = x.latitude != null
  const hasLng = x.longitude != null
  const hasFix = x.gps_fix_at != null
  if (hasLat || hasLng || hasFix) {
    if (!(
      hasLat &&
      hasLng &&
      hasFix &&
      range('latitude', -90, 90) &&
      range('longitude', -180, 180) &&
      typeof x.gps_fix_at === 'string'
    ))
      return issue('gps', 'TYPE')
  }
  const time = Date.parse(x.measured_at)
  return Number.isFinite(time) && time >= now - 30 * 86400000 && time <= now + 5 * 60000
    ? null : issue('measured_at', 'TIMESTAMP_WINDOW')
}

export function validReading(v: unknown) { return readingIssue(v) === null }
