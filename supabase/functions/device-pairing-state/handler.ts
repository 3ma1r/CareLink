import { boundedJson, deviceIdentity, isGeneration } from '../_shared/bounded-json.ts'

type Rpc = (name: string, args: Record<string, unknown>) => Promise<{
  data: Record<string, unknown> | null; error: unknown
}>
const respond = (body: unknown, status: number, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: {
    'content-type': 'application/json', 'cache-control': 'no-store', ...headers,
  } })

export async function handlePairingState(req: Request, rpc: Rpc) {
  if (req.method !== 'POST') return respond({ error_code: 'METHOD_NOT_ALLOWED' }, 405)
  if (req.headers.get('content-type')?.split(';')[0].trim() !== 'application/json')
    return respond({ error_code: 'JSON_REQUIRED' }, 415)
  const identity = deviceIdentity(req)
  if (!identity) return respond({ error_code: 'DEVICE_AUTH_FAILED' }, 401)
  try {
    const body = await boundedJson(req, 1024)
    const activate = 'activate_generation_protocol' in body ? body.activate_generation_protocol : false
    if (Object.keys(body).some(key => !['activate_generation_protocol', 'expected_generation'].includes(key)) ||
      typeof activate !== 'boolean' ||
      ('expected_generation' in body && !isGeneration(body.expected_generation)) ||
      (activate && !isGeneration(body.expected_generation)))
      return respond({ error_code: 'INVALID_REQUEST' }, 400)
    const result = await rpc('carelink_device_pairing_state', {
      p_device_identifier: identity.identifier, p_device_credential: identity.credential,
      p_activate_generation_protocol: activate, p_expected_generation: body.expected_generation ?? null,
    })
    if (result.error || !result.data) return respond({ error_code: 'SERVICE_UNAVAILABLE' }, 503)
    const data = result.data
    if (!data.ok) {
      if (data.error_code === 'RATE_LIMITED') {
        const retry = Math.max(2, Math.min(30, Number(data.retry_after_seconds) || 2))
        return respond({ error_code: 'RATE_LIMITED', retry_after_seconds: retry }, 429, { 'retry-after': String(retry) })
      }
      if (data.error_code === 'GENERATION_MISMATCH') return respond({ error_code: 'GENERATION_MISMATCH' }, 409)
      return respond({ error_code: 'DEVICE_AUTH_FAILED' }, 401)
    }
    // Explicit allow-list: never forward RPC internals or patient/credential fields.
    const response: Record<string, unknown> = {
      protocol_version: 1, state: data.state, pairing_generation: data.pairing_generation,
      generation_required: data.generation_required,
    }
    if (data.state === 'unpaired') { response.pairing_code = data.pairing_code; response.expires_at = data.expires_at }
    return respond(response, 200)
  } catch (error) {
    if (error instanceof RangeError) return respond({ error_code: 'REQUEST_TOO_LARGE' }, 413)
    if (error instanceof SyntaxError || error instanceof TypeError) return respond({ error_code: 'INVALID_REQUEST' }, 400)
    return respond({ error_code: 'SERVICE_UNAVAILABLE' }, 503)
  }
}
