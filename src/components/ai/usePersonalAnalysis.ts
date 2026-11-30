import { useCallback, useEffect, useRef, useState } from 'react'
import { supabase } from '../../lib/supabase'
import {
  PersonalAnalysisError,
  requestPersonalAnalysis,
  type AnalysisErrorDetail,
  type AnalysisErrorKind,
  type PersonalAnalysisResult,
} from './personalAnalysis'

const TIMEOUT_MS = 20_000

export type PersonalAnalysisState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; data: PersonalAnalysisResult }
  | { status: 'error'; error: AnalysisErrorKind; detail?: AnalysisErrorDetail }

async function accessToken() {
  if (!supabase) return undefined
  try {
    return (await supabase.auth.getSession()).data.session?.access_token
  } catch {
    return undefined
  }
}

/**
 * On-demand personal-baseline analysis for one patient/device. The owning component is
 * keyed by patient and device, so a switch unmounts it: the in-flight request is aborted
 * and any late response is ignored. A second request is never started while one is in
 * flight (double-click suppression), and nothing is polled or saved.
 */
export function usePersonalAnalysis(patientId: string | undefined, deviceId: string | undefined) {
  const [state, setState] = useState<PersonalAnalysisState>({ status: 'idle' })
  const inFlight = useRef(false)
  const controller = useRef<AbortController | null>(null)
  useEffect(
    () => () => {
      controller.current?.abort()
    },
    [],
  )
  const run = useCallback(async () => {
    if (inFlight.current) return
    if (!patientId || !deviceId) {
      setState({ status: 'error', error: 'no-device' })
      return
    }
    inFlight.current = true
    const current = new AbortController()
    controller.current = current
    let timedOut = false
    const timer = window.setTimeout(() => {
      timedOut = true
      current.abort()
    }, TIMEOUT_MS)
    setState({ status: 'loading' })
    try {
      const data = await requestPersonalAnalysis(
        { patientId, deviceId },
        { signal: current.signal, token: await accessToken() },
      )
      if (!current.signal.aborted) setState({ status: 'ready', data })
    } catch (error) {
      if (!current.signal.aborted || timedOut)
        setState({
          status: 'error',
          error: error instanceof PersonalAnalysisError ? error.kind : 'unavailable',
          detail: error instanceof PersonalAnalysisError ? error.detail : undefined,
        })
    } finally {
      window.clearTimeout(timer)
      if (controller.current === current) inFlight.current = false
    }
  }, [patientId, deviceId])
  return { state, run }
}
