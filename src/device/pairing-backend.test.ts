import { describe, expect, it, vi } from 'vitest'
import { handlePairingState } from '../../supabase/functions/device-pairing-state/handler'
import { handlePairDevice } from '../../supabase/functions/pair-device/handler'
import { boundedJson } from '../../supabase/functions/_shared/bounded-json'

const origin = 'https://carelink.example'
const request = (body: unknown = {}, headers: Record<string, string> = {}) => new Request('https://edge.example', {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
})
const deviceHeaders = { 'x-carelink-device-id': 'CL-SYNTHETIC001', authorization: `Device ${'a'.repeat(64)}` }
const browserHeaders = { origin, authorization: 'Bearer synthetic-test-token', apikey: 'sb_publishable_synthetic', 'x-client-info': 'supabase-js-test' }
const rpc = vi.fn(async () => ({ error: null, data: { ok: true, state: 'paired', pairing_generation: 1, generation_required: false } }))
const verifyUser = vi.fn(async () => '11111111-1111-4111-8111-111111111111')
const browser = (req: Request) => handlePairDevice(req, { origins: origin, verifyUser, rpc })

describe('Part A physical-device API', () => {
  it('rejects caregiver JWT auth before querying the database', async () => {
    rpc.mockClear()
    expect((await handlePairingState(request({}, browserHeaders), rpc)).status).toBe(401)
    expect(rpc).not.toHaveBeenCalled()
  })
  it('allow-lists paired fields and never returns a code or secret', async () => {
    const result = await handlePairingState(request({}, deviceHeaders), async () => ({ error: null,
      data: { ok: true, state: 'paired', pairing_generation: 7, generation_required: true,
        pairing_code: 'not-returned', credential_hash: 'not-returned', patient_id: 'not-returned' },
    }))
    expect(await result.json()).toEqual({ protocol_version: 1, state: 'paired', pairing_generation: 7, generation_required: true })
    expect(result.headers.get('cache-control')).toBe('no-store')
  })
  it('returns the session only to an authenticated device', async () => {
    const result = await handlePairingState(request({}, deviceHeaders), async () => ({ error: null,
      data: { ok: true, state: 'unpaired', pairing_generation: 2, generation_required: true,
        pairing_code: '000001', expires_at: '2026-10-08T00:10:00Z', credential_hash: 'not-returned' },
    }))
    const data = await result.json()
    expect(data.pairing_code).toBe('000001')
    expect(data.credential_hash).toBeUndefined()
  })
  it.each([null, [], { expected_generation: '1' }, { activate_generation_protocol: true }, { activate_generation_protocol: null }, { unexpected: true }])('rejects invalid body %j', async body => {
    expect((await handlePairingState(request(body, deviceHeaders), rpc)).status).toBe(400)
  })
  it('maps auth/rate/generation/service errors without details', async () => {
    for (const [error_code, status] of [['DEVICE_AUTH_FAILED', 401], ['RATE_LIMITED', 429], ['GENERATION_MISMATCH', 409]] as const) {
      const result = await handlePairingState(request({}, deviceHeaders), async () => ({ error: null, data: { ok: false, error_code } }))
      expect(result.status).toBe(status)
    }
    const result = await handlePairingState(request({}, deviceHeaders), async () => ({ error: 'private credential detail', data: null }))
    expect(result.status).toBe(503)
    expect(await result.text()).not.toContain('private credential')
  })
})

describe('browser JWT and exact-origin CORS', () => {
  it('allows x-client-info preflight only for exact configured origins', async () => {
    for (const [testOrigin, expected] of [[origin, 204], [`${origin}.evil.example`, 403], ['https://untrusted.example', 403]] as const) {
      const result = await browser(new Request('https://edge.example', { method: 'OPTIONS', headers: {
        origin: testOrigin, 'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization, apikey, content-type, x-client-info',
      } }))
      expect(result.status).toBe(expected)
      expect(result.headers.get('access-control-allow-origin')).toBe(expected === 204 ? origin : null)
    }
  })
  it('rejects untrusted POSTs before JWT verification or mutation', async () => {
    verifyUser.mockClear(); rpc.mockClear()
    expect((await browser(request({}, { ...browserHeaders, origin: 'https://evil.example' }))).status).toBe(403)
    expect(verifyUser).not.toHaveBeenCalled(); expect(rpc).not.toHaveBeenCalled()
  })
  it('uses verified identity, not a body-supplied user ID', async () => {
    const result = await handlePairDevice(request({ action: 'unpair', device_id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', p_user_id: 'attacker' }, browserHeaders), {
      origins: origin, verifyUser, rpc: async (_name, args) => {
        expect(args.p_user_id).toBe('11111111-1111-4111-8111-111111111111')
        return { data: true, error: null }
      },
    })
    expect(result.status).toBe(200)
    expect(result.headers.get('access-control-allow-origin')).toBe(origin)
  })
  it('retains allowed-origin CORS on auth errors without JWT leakage', async () => {
    const result = await handlePairDevice(request({}, browserHeaders), { origins: origin, verifyUser: async () => null, rpc })
    expect(result.status).toBe(401)
    expect(result.headers.get('access-control-allow-origin')).toBe(origin)
    expect(await result.text()).not.toContain('synthetic-test-token')
  })
})

describe('bounded streaming JSON parsing', () => {
  it('rejects excess bytes without content-length, null and array bodies', async () => {
    await expect(boundedJson(request({ text: 'x'.repeat(3000) }), 1024)).rejects.toBeInstanceOf(RangeError)
    await expect(boundedJson(request(null), 1024)).rejects.toBeInstanceOf(SyntaxError)
    await expect(boundedJson(request([]), 1024)).rejects.toBeInstanceOf(SyntaxError)
  })
})
