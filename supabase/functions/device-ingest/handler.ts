import { boundedJson, deviceIdentity } from '../_shared/bounded-json.ts'
import { readingIssue } from './validation.ts'

type Rpc = (name: string, args: Record<string, unknown>) => Promise<{
  data: Record<string, unknown> | null; error: unknown
}>
const response = (body: unknown, status: number) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
})
const fields = ['measurement', 'message_id', 'measured_at', 'pairing_generation', 'quality',
  'metric_qualities', 'confirmed_fall', 'heart_rate', 'spo2', 'sensor_temperature', 'movement', 'battery_percent', 'gps']
const reasons = ['TYPE', 'RANGE', 'QUALITY_CONSISTENCY', 'TIMESTAMP_WINDOW', 'DATABASE_CONSTRAINT']

export async function handleDeviceIngest(req: Request, rpc: Rpc, logDiagnostic?: (diagnostic: Record<string, unknown>) => void) {
  // Observability must never replace the original response with another failure.
  const log = (diagnostic: Record<string, unknown>) => {
    try { logDiagnostic?.(diagnostic) } catch { /* Never log the sink's raw error. */ }
  }
  const invalid = (diagnostic: Record<string, unknown>, metadata = diagnostic) => {
    log(metadata)
    return response(diagnostic, 400)
  }
  if (req.method !== 'POST') return response({ error_code: 'METHOD_NOT_ALLOWED' }, 405)
  if (req.headers.get('content-type')?.split(';')[0] !== 'application/json')
    return response({ error_code: 'JSON_REQUIRED' }, 415)
  if (Number(req.headers.get('content-length') ?? 0) > 32768)
    return response({ error_code: 'REQUEST_TOO_LARGE' }, 413)
  const identity = deviceIdentity(req)
  if (!identity) return response({ error_code: 'DEVICE_AUTH_FAILED' }, 401)
  let body: Record<string, unknown>
  try { body = await boundedJson(req, 32768) }
  catch (error) {
    return error instanceof RangeError ? response({ error_code: 'REQUEST_TOO_LARGE' }, 413)
      : invalid({ error_code: 'INVALID_JSON', stage: 'edge' })
  }
  const measurements = body.measurements
  if (!Array.isArray(measurements) || measurements.length < 1 || measurements.length > 10)
    return invalid({ error_code: 'INVALID_BATCH', stage: 'edge', field: 'measurements' })
  if (typeof (body.firmware_version ?? '') !== 'string' || String(body.firmware_version ?? '').length > 40)
    return invalid({ error_code: 'INVALID_BATCH', stage: 'edge', field: 'firmware_version' })
  const rejected = (diagnostic: Record<string, unknown>) => {
    // The caller receives only allow-listed labels/counts, never request/SQL data.
    const metadata: Record<string, unknown> = { ...diagnostic, batch_count: measurements.length }
    if (typeof diagnostic.row_index === 'number') {
      const row = measurements[diagnostic.row_index]
      const generation = row && typeof row === 'object' ? row.pairing_generation : undefined
      if (typeof generation === 'number' && Number.isInteger(generation) && generation >= 1 && generation <= 2147483647)
        metadata.capture_generation = generation
    }
    return invalid(diagnostic, metadata)
  }
  const now = Date.now()
  for (let row = 0; row < measurements.length; row++) {
    const issue = readingIssue(measurements[row], now)
    if (issue) return rejected({ error_code: 'INVALID_MEASUREMENT', stage: 'edge', row_index: row, ...issue })
  }
  let result: Awaited<ReturnType<Rpc>>
  try {
    result = await rpc('ingest_carelink_measurements', {
      p_device_identifier: identity.identifier, p_device_credential: identity.credential,
      p_firmware_version: String(body.firmware_version ?? ''), p_measurements: measurements,
    })
  } catch {
    log({ error_code: 'INGEST_UNAVAILABLE', stage: 'database', reason: 'RPC_EXCEPTION' })
    return response({ error_code: 'INGEST_UNAVAILABLE', stage: 'database' }, 503)
  }
  // Never forward raw SQL errors, request data or arbitrary RPC diagnostic strings.
  if (result.error || result.data?.error_code === 'INGEST_UNAVAILABLE') {
    log({ error_code: 'INGEST_UNAVAILABLE', stage: 'database', reason: result.error ? 'RPC_ERROR' : 'RPC_UNAVAILABLE' })
    return response({ error_code: 'INGEST_UNAVAILABLE', stage: 'database' }, 503)
  }
  const data = result.data
  if (!data?.ok) {
    if (data?.invalid_payload) {
      const diagnostic: Record<string, unknown> = { error_code: 'MEASUREMENT_REJECTED', stage: 'database' }
      if (typeof data.row_index === 'number' && Number.isInteger(data.row_index) && data.row_index >= 0 && data.row_index < measurements.length)
        diagnostic.row_index = data.row_index
      if (typeof data.field === 'string' && fields.includes(data.field)) diagnostic.field = data.field
      if (typeof data.reason === 'string' && reasons.includes(data.reason)) diagnostic.reason = data.reason
      return rejected(diagnostic)
    }
    if (typeof data?.error_code === 'string' && ['DEVICE_UNPAIRED', 'GENERATION_REQUIRED', 'GENERATION_MISMATCH'].includes(data.error_code))
      return response({ error_code: data.error_code }, 409)
    return response({ error_code: 'DEVICE_AUTH_FAILED' }, 401)
  }
  return response({ inserted: data.inserted, duplicates: data.duplicates }, 200)
}
