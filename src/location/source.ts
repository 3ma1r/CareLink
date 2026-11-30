import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '../lib/database.types'
import type { LocationFix } from '../data/demo'
import { validCoordinates } from '../data/demo'

export const emptyLocation: LocationFix = { coordinates: null, time: null, stale: false }
export type LocationOwner = {
  deviceId: string
  patientId: string
  caregiverId: string
  pairedAt: string | null
}
export function parseFix(
  row: { latitude: number | null; longitude: number | null; gps_fix_at: string | null } | null,
  now = Date.now(),
): LocationFix {
  if (!row || row.latitude === null || row.longitude === null || !row.gps_fix_at)
    return emptyLocation
  const coordinates: [number, number] = [row.latitude, row.longitude]
  const time = Date.parse(row.gps_fix_at)
  if (!validCoordinates(coordinates) || !Number.isFinite(time) || time > now) return emptyLocation
  return { coordinates, time, stale: now - time > 15 * 60_000 }
}

// Independent of the shared vitals history window/cap. RLS remains authoritative;
// explicit immutable ownership filters also isolate this patient's history.
export async function readLocation(
  client: SupabaseClient<Database>,
  owner: LocationOwner,
  now = Date.now(),
): Promise<LocationFix> {
  let query = client
    .from('device_measurements')
    .select('latitude,longitude,gps_fix_at')
    .eq('device_id', owner.deviceId)
    .filter('patient_id', 'eq', owner.patientId)
    .filter('caregiver_id', 'eq', owner.caregiverId)
    .not('gps_fix_at', 'is', null)
    .not('latitude', 'is', null)
    .not('longitude', 'is', null)
    .gte('latitude', -90)
    .lte('latitude', 90)
    .gte('longitude', -180)
    .lte('longitude', 180)
    .or('latitude.neq.0,longitude.neq.0')
    .lte('gps_fix_at', new Date(now).toISOString())
  // A re-pair must not resurrect the previous pairing's fix, even for the same owner.
  if (owner.pairedAt)
    query = query.gte('measured_at', owner.pairedAt).gte('gps_fix_at', owner.pairedAt)
  const { data, error } = await query
    .order('gps_fix_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error)
    throw new Error('Unable to retrieve the wearable location. Try refreshing when connected.')
  return parseFix(data, now)
}

export function coordinateLabel(coordinates: [number, number]) {
  const [lat, lng] = coordinates
  return `${Math.abs(lat).toFixed(5)}° ${lat < 0 ? 'S' : 'N'}, ${Math.abs(lng).toFixed(5)}° ${lng < 0 ? 'W' : 'E'}`
}
