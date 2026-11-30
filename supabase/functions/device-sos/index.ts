import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { clients } from '../_shared/server.ts'
import { dispatchPushDeliveries } from '../push-worker/dispatch.ts'
import { handleDeviceSos } from './handler.ts'

declare const EdgeRuntime: { waitUntil(task: Promise<unknown>): void }

Deno.serve((req: Request) => {
  const { admin } = clients()
  return handleDeviceSos(req, async (name, args) => await admin.rpc(name, args), alertId => {
    EdgeRuntime.waitUntil(dispatchPushDeliveries(admin, {
      publicKey: Deno.env.get('VAPID_PUBLIC_KEY') ?? '',
      privateKey: Deno.env.get('VAPID_PRIVATE_KEY') ?? '',
      subject: Deno.env.get('VAPID_SUBJECT') ?? '',
    }, alertId).catch(() => { console.warn('SOS push dispatch deferred to durable retry') }))
  })
})
