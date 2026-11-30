import { useCallback, useEffect, useState } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { useDevice } from '../device/DeviceProvider'
import { useCare } from '../state'
import { supabase } from '../lib/supabase'
import { emptyLocation, readLocation } from './source'
import type { LocationFix } from '../data/demo'

export function useLocation() {
  const auth = useAuth()
  const wearable = useDevice()
  const care = useCare()
  const device = wearable.device
  const userId = auth.user?.id,
    patientId = auth.patient?.id
  const deviceId = device?.paired_patient_id === patientId ? device?.id : undefined
  const pairedAt = device?.paired_at ?? null
  const key = JSON.stringify([userId, patientId, deviceId, pairedAt])
  const [result, setResult] = useState<{
    key: string
    fix: LocationFix
    loading: boolean
    error: string | null
  } | null>(null)
  const [revision, setRevision] = useState(0)
  const [now, setNow] = useState(Date.now)
  const refresh = useCallback(() => setRevision((n) => n + 1), [])
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNow(Date.now())
      refresh()
    }, 60_000)
    const visible = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    window.addEventListener('online', refresh)
    document.addEventListener('visibilitychange', visible)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('online', refresh)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [refresh])
  useEffect(() => {
    if (care.sampleMode || !userId || !patientId || !deviceId || auth.status !== 'signed-in') return
    let active = true
    setResult((previous) => ({
      key,
      fix: previous?.key === key ? previous.fix : emptyLocation,
      loading: true,
      error: null,
    }))
    const request = supabase
      ? readLocation(supabase, { caregiverId: userId, patientId, deviceId, pairedAt })
      : Promise.reject(new Error('Location service unavailable.'))
    request
      .then((fix) => {
        if (active) setResult({ key, fix, loading: false, error: null })
      })
      .catch(() => {
        if (active)
          setResult((previous) => ({
            key,
            fix: previous?.key === key ? previous.fix : emptyLocation,
            loading: false,
            error: 'Unable to retrieve the wearable location. Try refreshing when connected.',
          }))
      })
    return () => {
      active = false
    }
  }, [key, userId, patientId, deviceId, pairedAt, auth.status, care.sampleMode, revision])
  if (care.sampleMode) return { location: care.location, loading: false, error: null, refresh }
  const current = result?.key === key ? result : null
  const fix = current?.fix ?? emptyLocation
  return {
    location: { ...fix, stale: fix.time !== null && now - fix.time > 15 * 60_000 },
    loading:
      wearable.loading ||
      (!!deviceId && auth.status === 'signed-in' && (!current || current.loading)),
    error:
      current?.error ??
      wearable.error ??
      (auth.status === 'offline' ? 'Location retrieval unavailable offline.' : null),
    refresh,
  }
}
