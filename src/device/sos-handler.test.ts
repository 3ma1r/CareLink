import { describe, expect, it, vi } from 'vitest'
import { handleDeviceSos } from '../../supabase/functions/device-sos/handler'
import { dispatchPushDeliveries } from '../../supabase/functions/push-worker/dispatch'

const id = 'c5000000-0000-4000-8000-000000000001'
const body = { event_id: id, captured_at: null, pairing_generation: 4 }
const headers = { 'content-type': 'application/json', 'x-carelink-device-id': 'CL-SOSTEST00001', authorization: `Device ${'a'.repeat(64)}` }
const request = (value: unknown = body, h = headers) => new Request('https://synthetic.invalid/device-sos', { method: 'POST', headers: h, body: JSON.stringify(value) })
const accepted = async () => ({ data: { ok: true, alert_id: id }, error: null })

describe('authenticated SOS acceptance and immediate durable push', () => {
  it('preserves identity/null capture time and starts dispatch only after committed acceptance', async () => {
    const order: string[] = []
    const rpc = vi.fn(async (name, args) => {
      expect(name).toBe('ingest_carelink_sos')
      expect(args).toMatchObject({ p_event_id: id, p_captured_at: null, p_pairing_generation: 4 })
      order.push('commit'); return accepted()
    })
    const response = await handleDeviceSos(request(), rpc, () => { order.push('dispatch') })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ acknowledged: true, event_id: id })
    expect(order).toEqual(['commit', 'dispatch'])
    expect(response.headers.get('cache-control')).toBe('no-store')
  })
  it('does not turn kickoff failure into failed event acceptance', async () => {
    expect((await handleDeviceSos(request(), accepted, () => { throw Error('synthetic') })).status).toBe(200)
  })
  it.each(['DEVICE_UNPAIRED', 'GENERATION_MISMATCH', 'EVENT_CONFLICT', 'DEVICE_AUTH_FAILED', 'SOS_UNAVAILABLE'])('rejects %s without dispatch or private details', async error_code => {
    const dispatch = vi.fn()
    const response = await handleDeviceSos(request(), async () => ({ data: { ok: false, error_code, private: 'secret' }, error: null }), dispatch)
    expect(response.status).toBe(error_code === 'DEVICE_AUTH_FAILED' ? 401 : error_code === 'SOS_UNAVAILABLE' ? 503 : 409)
    expect(await response.json()).toEqual({ error_code })
    expect(dispatch).not.toHaveBeenCalled()
  })
  it.each([
    { ...body, patient_id: 'spoofed' }, { ...body, captured_at: '2026-02-30T00:00:00Z' },
    { ...body, event_id: 'invalid' }, { ...body, pairing_generation: null }, { ...body, pairing_generation: 4.5 },
    { ...body, captured_at: '1970-01-01T00:00:00Z' }, { ...body, captured_at: undefined },
    { ...body, measurements: [] },
  ])('rejects malformed/spoofed envelopes', async value => {
    const rpc = vi.fn(), dispatch = vi.fn()
    expect((await handleDeviceSos(request(value), rpc, dispatch)).status).toBe(400)
    expect(rpc).not.toHaveBeenCalled(); expect(dispatch).not.toHaveBeenCalled()
  })
  it('retains old offline capture times without vital time windows', async () => {
    expect((await handleDeviceSos(request({ ...body, captured_at: '2025-01-01T00:00:00Z' }), accepted, vi.fn())).status).toBe(200)
  })
  it('bounds streamed input and rejects browser auth', async () => {
    const rpc = vi.fn()
    expect((await handleDeviceSos(request({ x: 'x'.repeat(1100) }), rpc, vi.fn())).status).toBe(413)
    expect((await handleDeviceSos(request(body, { ...headers, authorization: 'Bearer browser' }), rpc, vi.fn())).status).toBe(401)
    expect(rpc).not.toHaveBeenCalled()
  })
  it('sanitizes RPC exceptions', async () => {
    const response = await handleDeviceSos(request(), async () => { throw Error('private') }, vi.fn())
    expect(response.status).toBe(503); expect(await response.text()).not.toContain('private')
  })
  it('uses targeted leases and existing completion for immediate retries, with no real network', async () => {
    const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
      if (name === 'claim_carelink_sos_push_deliveries') {
        expect(args.p_alert_id).toBe(id)
        return { data: [{ delivery_id: id, subscription_id: id, attempt_number: 1 }], error: null }
      }
      expect(name).toBe('complete_carelink_push_delivery')
      expect(args).toMatchObject({ p_delivery_id: id, p_outcome: 'retryable', p_http_status: 503 })
      return { data: true, error: null }
    })
    const send = vi.fn(async () => ({ outcome: 'retryable' as const, httpStatus: 503, errorCategory: 'temporary' as const }))
    expect(await dispatchPushDeliveries({ rpc }, { publicKey: 'synthetic', privateKey: 'synthetic', subject: 'mailto:test@example.invalid' }, id, send))
      .toMatchObject({ claimed: 1, retryable: 1 })
    expect(send).toHaveBeenCalledOnce()
  })
  it('leaves work unclaimed if immediate push is unconfigured or claim fails', async () => {
    const rpc = vi.fn()
    await expect(dispatchPushDeliveries({ rpc }, { publicKey: '', privateKey: '', subject: '' }, id)).rejects.toThrow()
    expect(rpc).not.toHaveBeenCalled()
    await expect(dispatchPushDeliveries({ rpc: async () => ({ error: true, data: null }) }, { publicKey: 'x', privateKey: 'x', subject: 'x' }, id)).rejects.toThrow()
  })
})
