import { describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '../lib/database.types'
import { coordinateLabel, emptyLocation, parseFix, readLocation } from './source'

const now = Date.parse('2026-11-09T12:00:00Z')
const fix = { latitude: -23.5, longitude: -46.6, gps_fix_at: '2026-11-09T11:59:00Z' }
const owner = {
  deviceId: 'device-a',
  patientId: 'patient-a',
  caregiverId: 'caregiver-a',
  pairedAt: '2026-10-01T00:00:00Z',
}

describe('wearable GPS validation', () => {
  it('preserves actual coordinates and the original GPS timestamp', () => {
    expect(parseFix(fix, now)).toEqual({
      coordinates: [-23.5, -46.6],
      time: Date.parse(fix.gps_fix_at),
      stale: false,
    })
    expect(coordinateLabel([-23.5, -46.6])).toBe('23.50000° S, 46.60000° W')
  })
  it.each([
    null,
    { ...fix, latitude: null },
    { ...fix, longitude: NaN },
    { ...fix, latitude: 91 },
    { ...fix, longitude: -181 },
    { ...fix, latitude: 0, longitude: 0 },
    { ...fix, gps_fix_at: null },
    { ...fix, gps_fix_at: 'bad' },
    { ...fix, gps_fix_at: '2027-01-01' },
  ])('rejects missing/invalid/future data %j', (row) => {
    expect(parseFix(row, now)).toEqual(emptyLocation)
  })
  it('ages the fix independently of wearable connectivity and retrieval time', () => {
    const old = parseFix(fix, now + 30 * 60_000)
    expect(old.stale).toBe(true)
    expect(old.time).toBe(Date.parse(fix.gps_fix_at))
  })
})

function clientFor(data: typeof fix | null, error: object | null = null) {
  const query = {
    select: vi.fn(),
    eq: vi.fn(),
    filter: vi.fn(),
    not: vi.fn(),
    gte: vi.fn(),
    lte: vi.fn(),
    or: vi.fn(),
    order: vi.fn(),
    limit: vi.fn(),
    maybeSingle: vi.fn().mockResolvedValue({ data, error }),
  }
  for (const [name, method] of Object.entries(query))
    if (name !== 'maybeSingle') method.mockReturnValue(query)
  const from = vi.fn().mockReturnValue(query)
  return { query, from, client: { from } as unknown as SupabaseClient<Database> }
}

describe('location-only authenticated read contract', () => {
  it('isolates current device, patient, caregiver and pairing and searches beyond the vitals window', async () => {
    const { client, query, from } = clientFor(fix)
    expect(await readLocation(client, owner, now)).toEqual(parseFix(fix, now))
    expect(from).toHaveBeenCalledWith('device_measurements')
    expect(query.eq).toHaveBeenCalledWith('device_id', owner.deviceId)
    expect(query.filter.mock.calls).toEqual([
      ['patient_id', 'eq', owner.patientId],
      ['caregiver_id', 'eq', owner.caregiverId],
    ])
    expect(query.gte).toHaveBeenCalledWith('measured_at', owner.pairedAt)
    expect(query.gte).toHaveBeenCalledWith('gps_fix_at', owner.pairedAt)
    expect(query.order.mock.calls).toEqual([
      ['gps_fix_at', { ascending: false }],
      ['id', { ascending: false }],
    ])
    expect(query.limit).toHaveBeenCalledWith(1)
    expect(query.not.mock.calls).toEqual([
      ['gps_fix_at', 'is', null],
      ['latitude', 'is', null],
      ['longitude', 'is', null],
    ])
    expect(query.or).toHaveBeenCalledWith('latitude.neq.0,longitude.neq.0')
  })
  it('keeps the original fix when newer non-GPS rows are excluded by the query', async () => {
    const { client } = clientFor(fix)
    expect((await readLocation(client, owner, now + 86400000)).time).toBe(
      Date.parse(fix.gps_fix_at),
    )
  })
  it('returns no fix for empty/RLS-filtered results, without substituting samples', async () => {
    expect(await readLocation(clientFor(null).client, owner, now)).toEqual(emptyLocation)
  })
  it('surfaces request errors instead of presenting an empty successful lookup', async () => {
    await expect(
      readLocation(clientFor(null, { message: 'denied' }).client, owner, now),
    ).rejects.toThrow('Unable to retrieve')
  })
})
