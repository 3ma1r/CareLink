import { boundedJson, deviceIdentity, isGeneration } from '../_shared/bounded-json.ts'

type Rpc = (name: string, args: Record<string, unknown>) => Promise<{
  data: Record<string, unknown> | null; error: unknown
}>
const reply = (body: unknown, status: number) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
})
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export async function handleDeviceSos(req: Request, rpc: Rpc, dispatch: (alertId: string) => void) {
  if (req.method !== 'POST') return reply({ error_code: 'METHOD_NOT_ALLOWED' }, 405)
  const identity = deviceIdentity(req)
  if (!identity) return reply({ error_code: 'DEVICE_AUTH_FAILED' }, 401)
  if (req.headers.get('content-type')?.split(';')[0] !== 'application/json')
    return reply({ error_code: 'JSON_REQUIRED' }, 415)
  let body: Record<string, unknown>
  try { body = await boundedJson(req, 1024) }
  catch (error) { return reply({ error_code: error instanceof RangeError ? 'REQUEST_TOO_LARGE' : 'INVALID_JSON' }, error instanceof RangeError ? 413 : 400) }
  // Strict envelope: no caller-supplied patient/caregiver, readings or delivery claims.
  if (Object.keys(body).some(key => !['event_id', 'captured_at', 'pairing_generation'].includes(key)) ||
      typeof body.event_id !== 'string' || !uuid.test(body.event_id) || !isGeneration(body.pairing_generation) ||
      !(body.captured_at === null || (typeof body.captured_at === 'string' &&
        /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(body.captured_at) &&
        Number.isFinite(Date.parse(body.captured_at)) &&
        new Date(body.captured_at).toISOString().replace('.000Z', 'Z') === body.captured_at &&
        Date.parse(body.captured_at) >= 1700000000000)))
    return reply({ error_code: 'INVALID_SOS' }, 400)
  let result: Awaited<ReturnType<Rpc>>
  try { result = await rpc('ingest_carelink_sos', {
    p_device_identifier: identity.identifier, p_device_credential: identity.credential,
    p_event_id: body.event_id, p_captured_at: body.captured_at, p_pairing_generation: body.pairing_generation,
  }) } catch { return reply({ error_code: 'SOS_UNAVAILABLE' }, 503) }
  if (result.error || !result.data) return reply({ error_code: 'SOS_UNAVAILABLE' }, 503)
  const data = result.data
  if (data.ok !== true) {
    const code = data.error_code
    if (code === 'DEVICE_AUTH_FAILED') return reply({ error_code: code }, 401)
    if (['DEVICE_UNPAIRED', 'GENERATION_MISMATCH', 'EVENT_CONFLICT'].includes(String(code)))
      return reply({ error_code: code }, 409)
    if (code === 'INVALID_SOS') return reply({ error_code: code }, 400)
    return reply({ error_code: 'SOS_UNAVAILABLE' }, 503)
  }
  if (typeof data.alert_id !== 'string' || !uuid.test(data.alert_id)) return reply({ error_code: 'SOS_UNAVAILABLE' }, 503)
  // Only runs AFTER the RPC transaction committed. A failed kickoff leaves the outbox intact.
  try { dispatch(data.alert_id) } catch { /* Scheduled worker recovers durable work. */ }
  return reply({ acknowledged: true, event_id: body.event_id }, 200)
}
