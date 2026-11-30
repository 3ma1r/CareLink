import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { clients, json } from '../_shared/server.ts'
import { dispatchPushDeliveries } from './dispatch.ts'

function bearer(req: Request) {
  const value = req.headers.get('authorization') ?? ''
  return value.startsWith('Bearer ') ? value.slice(7) : ''
}

function sameSecret(left: string, right: string) {
  const length = Math.max(left.length, right.length)
  let difference = left.length ^ right.length
  for (let index = 0; index < length; index += 1) {
    difference |= (left.charCodeAt(index) || 0) ^ (right.charCodeAt(index) || 0)
  }
  return difference === 0
}

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)
  const workerSecret = Deno.env.get('PUSH_WORKER_SECRET') ?? ''
  if (!workerSecret || !sameSecret(bearer(req), workerSecret)) return json({ error: 'Authentication required' }, 401)

  const vapid = {
    publicKey: Deno.env.get('VAPID_PUBLIC_KEY') ?? '',
    privateKey: Deno.env.get('VAPID_PRIVATE_KEY') ?? '',
    subject: Deno.env.get('VAPID_SUBJECT') ?? '',
  }
  if (!vapid.publicKey || !vapid.privateKey || !vapid.subject) return json({ error: 'Push delivery is not configured' }, 503)

  const { admin } = clients()
  try { return json(await dispatchPushDeliveries(admin, vapid)) }
  catch { return json({ error: 'Unable to dispatch deliveries' }, 500) }
})
