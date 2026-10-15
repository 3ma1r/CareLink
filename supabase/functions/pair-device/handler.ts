import { boundedJson } from '../_shared/bounded-json.ts'
import { CORS_ALLOWED_HEADERS, corsHeadersForOrigins } from '../_shared/cors.ts'

type Dependencies = {
  origins: string | undefined
  verifyUser: (authorization: string) => Promise<string | null>
  rpc: (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>
}

export async function handlePairDevice(req: Request, deps: Dependencies) {
  const headers = corsHeadersForOrigins(req.headers.get('origin'), deps.origins) as Record<string, string>
  const reply = (body: unknown, status: number) => new Response(JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
  })
  if (req.headers.has('origin') && !('Access-Control-Allow-Origin' in headers))
    return reply({ error: 'Origin not allowed', error_code: 'ORIGIN_NOT_ALLOWED' }, 403)
  if (req.method === 'OPTIONS') {
    const requested = (req.headers.get('access-control-request-headers') ?? '').toLowerCase().split(',').map(x => x.trim()).filter(Boolean)
    if (!('Access-Control-Allow-Origin' in headers) ||
      (req.headers.get('access-control-request-method') ?? 'POST') !== 'POST' ||
      requested.some(x => !CORS_ALLOWED_HEADERS.split(', ').includes(x)))
      return reply({ error: 'Origin not allowed', error_code: 'ORIGIN_NOT_ALLOWED' }, 403)
    return new Response(null, { status: 204, headers: { ...headers, 'cache-control': 'no-store' } })
  }
  if (req.method !== 'POST') return reply({ error: 'Method not allowed', error_code: 'METHOD_NOT_ALLOWED' }, 405)
  if (req.headers.get('content-type')?.split(';')[0].trim() !== 'application/json')
    return reply({ error: 'JSON required', error_code: 'JSON_REQUIRED' }, 415)
  const authorization = req.headers.get('authorization') ?? ''
  if (!authorization.startsWith('Bearer ') || authorization.length > 8192)
    return reply({ error: 'Authentication required', error_code: 'AUTH_REQUIRED' }, 401)
  try {
    const userId = await deps.verifyUser(authorization)
    if (!userId) return reply({ error: 'Authentication required', error_code: 'AUTH_REQUIRED' }, 401)
    const body = await boundedJson(req, 2048)
    if (body.action === 'unpair') {
      if (typeof body.device_id !== 'string' || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(body.device_id))
        return reply({ error: 'Invalid request', error_code: 'INVALID_REQUEST' }, 400)
      const result = await deps.rpc('unpair_carelink_device', { p_user_id: userId, p_device_id: body.device_id })
      if (result.error) return reply({ error: 'Unable to process pairing request', error_code: 'SERVICE_UNAVAILABLE' }, 503)
      if (result.data !== true) return reply({ error: 'Unable to unpair wearable', error_code: 'UNPAIR_FAILED' }, 400)
      return reply({ ok: true }, 200)
    }
    if (body.action != null || typeof body.device_id !== 'string' || typeof body.pairing_code !== 'string' ||
      !/^CL-[A-Z0-9]{12}$/.test(body.device_id.trim().toUpperCase()) ||
      !/^(\d{6}|[A-F0-9]{10})$/.test(body.pairing_code.trim().toUpperCase()))
      return reply({ error: 'Invalid pairing details', error_code: 'PAIRING_FAILED' }, 400)
    const result = await deps.rpc('pair_carelink_device', { p_user_id: userId,
      p_device_identifier: body.device_id.trim().toUpperCase(), p_pairing_code: body.pairing_code.trim().toUpperCase(),
    })
    if (result.error) return reply({ error: 'Unable to process pairing request', error_code: 'SERVICE_UNAVAILABLE' }, 503)
    const data = result.data as { ok?: boolean; device_identifier?: string } | null
    if (!data?.ok) return reply({ error: 'Invalid pairing details', error_code: 'PAIRING_FAILED' }, 400)
    return reply({ ok: true, device_identifier: data.device_identifier }, 200)
  } catch (error) {
    if (error instanceof RangeError) return reply({ error: 'Request too large', error_code: 'REQUEST_TOO_LARGE' }, 413)
    if (error instanceof SyntaxError || error instanceof TypeError)
      return reply({ error: 'Invalid request', error_code: 'INVALID_REQUEST' }, 400)
    return reply({ error: 'Unable to process pairing request', error_code: 'SERVICE_UNAVAILABLE' }, 503)
  }
}
