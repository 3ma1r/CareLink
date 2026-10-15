import { describe, expect, it, vi } from 'vitest'
import { handleDeviceIngest } from '../../supabase/functions/device-ingest/handler'
import { readingIssue } from '../../supabase/functions/device-ingest/validation'

const headers = { 'content-type': 'application/json', 'x-carelink-device-id': 'CL-SYNTHETIC001', authorization: `Device ${'a'.repeat(64)}` }
const row = (index = 0) => ({ message_id: `synthetic-message-${index}`, measured_at: new Date(Date.now() - 60000).toISOString(),
  pairing_generation: 4, heart_rate: null, spo2: null, sensor_temperature: 24.87, movement: 0,
  heart_rate_quality: 'missing', spo2_quality: 'missing', temperature_quality: 'good', quality: 'unstable' })
const request = (measurements: unknown, extra = {}, requestHeaders = headers) => new Request('https://edge.example', {
  method: 'POST', headers: requestHeaders, body: JSON.stringify({ measurements, firmware_version: 'synthetic', ...extra }),
})

describe('privacy-safe measurement ingestion', () => {
  it('keeps a diagnostic sink failure from masking an underlying rejection', async () => {
    const log = vi.fn(() => { throw new Error('private-log-failure') })
    const response = await handleDeviceIngest(request([{ ...row(), heart_rate_quality: 'good' }]), vi.fn(), log)
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error_code: 'INVALID_MEASUREMENT', stage: 'edge', row_index: 0, field: 'metric_qualities', reason: 'QUALITY_CONSISTENCY' })
  })
  it('contains thrown RPC/client errors and logs only static fault labels', async () => {
    const log = vi.fn()
    const response = await handleDeviceIngest(request([row()]), async () => { throw new Error('private-client-failure') }, log)
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error_code: 'INGEST_UNAVAILABLE', stage: 'database' })
    expect(log).toHaveBeenCalledWith({ error_code: 'INGEST_UNAVAILABLE', stage: 'database', reason: 'RPC_EXCEPTION' })
  })
  it('contains a failed diagnostic sink while reporting an RPC fault', async () => {
    const response = await handleDeviceIngest(request([row()]), async () => { throw new Error('private-rpc-failure') }, () => { throw new Error('private-log-failure') })
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error_code: 'INGEST_UNAVAILABLE', stage: 'database' })
  })
  it('keeps database row rejections intact when the diagnostic sink throws', async () => {
    const response = await handleDeviceIngest(request([row()]), async () => ({
      data: { ok: false, invalid_payload: true, row_index: 0, field: 'measured_at', reason: 'TIMESTAMP_WINDOW' }, error: null,
    }), () => { throw new Error('private-log-failure') })
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error_code: 'MEASUREMENT_REJECTED', stage: 'database', row_index: 0, field: 'measured_at', reason: 'TIMESTAMP_WINDOW' })
  })
  it.each([1, 5])('passes %i current-generation rows unchanged, including null metrics and low temperature', async count => {
    const measurements = Array.from({ length: count }, (_, i) => row(i))
    const rpc = vi.fn(async (_name, args) => {
      expect(args.p_measurements).toEqual(measurements)
      return { data: { ok: true, inserted: count, duplicates: 0 }, error: null }
    })
    const response = await handleDeviceIngest(request(measurements), rpc)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ inserted: count, duplicates: 0 })
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(rpc).toHaveBeenCalledOnce()
  })
  it('preserves fractional HR, finite unstable values and retry identity', async () => {
    const measurements = [{ ...row(), heart_rate: 73.2, heart_rate_quality: 'unstable' }]
    const rpc = vi.fn(async (_name, args) => {
      expect(args.p_measurements).toEqual(measurements)
      return { data: { ok: true, inserted: 0, duplicates: 1 }, error: null }
    })
    for (let retry = 0; retry < 2; retry++) expect((await handleDeviceIngest(request(measurements), rpc)).status).toBe(200)
  })
  it.each([-31 * 86400000, 6 * 60000])('rejects invalid capture windows without an RPC or values in diagnostics (%i)', async offset => {
    const rpc = vi.fn()
    const response = await handleDeviceIngest(request([row(), { ...row(1), measured_at: new Date(Date.now() + offset).toISOString() }]), rpc)
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error_code: 'INVALID_MEASUREMENT', stage: 'edge', row_index: 1, field: 'measured_at', reason: 'TIMESTAMP_WINDOW' })
    expect(rpc).not.toHaveBeenCalled()
  })
  it('identifies inconsistent null/quality and invalid generation types without exposing data', () => {
    expect(readingIssue({ ...row(), heart_rate_quality: 'good' })?.field).toBe('metric_qualities')
    expect(readingIssue({ ...row(), quality: 'good' })?.field).toBe('quality')
    for (const generation of [null, '4', 0, 4.5]) expect(readingIssue({ ...row(), pairing_generation: generation })?.field).toBe('pairing_generation')
  })
  it.each(['GENERATION_REQUIRED', 'GENERATION_MISMATCH', 'DEVICE_UNPAIRED'])('preserves generation/ownership rejection %s', async error_code => {
    const response = await handleDeviceIngest(request([row()]), async () => ({ data: { ok: false, error_code }, error: null }))
    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({ error_code })
  })
  it('rejects browser/unauthenticated requests before the RPC', async () => {
    const rpc = vi.fn()
    expect((await handleDeviceIngest(request([row()], {}, { ...headers, authorization: 'Bearer private-token' }), rpc)).status).toBe(401)
    expect(rpc).not.toHaveBeenCalled()
  })
  it('logs only static labels for malformed JSON and edge row failures', async () => {
    const log = vi.fn(), rpc = vi.fn()
    const malformed = new Request('https://edge.example', { method: 'POST', headers, body: '{private-invalid-content' })
    expect((await handleDeviceIngest(malformed, rpc, log)).status).toBe(400)
    expect((await handleDeviceIngest(request([{ ...row(), heart_rate_quality: 'good' }]), rpc, log)).status).toBe(400)
    expect(log.mock.calls).toEqual([
      [{ error_code: 'INVALID_JSON', stage: 'edge' }],
      [{ error_code: 'INVALID_MEASUREMENT', stage: 'edge', row_index: 0, field: 'metric_qualities', reason: 'QUALITY_CONSISTENCY', batch_count: 1, capture_generation: 4 }],
    ])
    expect(rpc).not.toHaveBeenCalled()
  })
  it.each([[], Array.from({ length: 11 }, (_, i) => row(i)), null])('rejects invalid batch size', async measurements => {
    const rpc = vi.fn()
    expect((await handleDeviceIngest(request(measurements), rpc)).status).toBe(400)
    expect(rpc).not.toHaveBeenCalled()
  })
  it('allows only fixed database diagnostic labels and bounded row indexes', async () => {
    const log = vi.fn()
    for (const diagnostic of [
      { row_index: 0, field: 'measured_at', reason: 'TIMESTAMP_WINDOW' },
      { row_index: 40, field: 'private-field', reason: 'private-value' },
    ]) {
      const response = await handleDeviceIngest(request([row()]), async () => ({ data: { ok: false, invalid_payload: true, ...diagnostic, message: 'private-sql-detail' }, error: null }), log)
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual(diagnostic.row_index === 0
        ? { error_code: 'MEASUREMENT_REJECTED', stage: 'database', ...diagnostic }
        : { error_code: 'MEASUREMENT_REJECTED', stage: 'database' })
    }
    expect(log.mock.calls).toEqual([
      [{ error_code: 'MEASUREMENT_REJECTED', stage: 'database', row_index: 0, field: 'measured_at', reason: 'TIMESTAMP_WINDOW', batch_count: 1, capture_generation: 4 }],
      [{ error_code: 'MEASUREMENT_REJECTED', stage: 'database', batch_count: 1 }],
    ])
  })
  it('separates backend faults from bad measurements without returning raw errors', async () => {
    for (const result of [{ data: null, error: 'private-sql-detail' }, { data: { ok: false, error_code: 'INGEST_UNAVAILABLE' }, error: null }]) {
      const log = vi.fn()
      const response = await handleDeviceIngest(request([row()]), async () => result, log)
      expect(response.status).toBe(503)
      expect(await response.json()).toEqual({ error_code: 'INGEST_UNAVAILABLE', stage: 'database' })
      expect(log).toHaveBeenCalledWith({ error_code: 'INGEST_UNAVAILABLE', stage: 'database', reason: result.error ? 'RPC_ERROR' : 'RPC_UNAVAILABLE' })
    }
  })
})
