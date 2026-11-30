import { sendClaimedDelivery } from './worker.ts'
import type { ClaimedDelivery } from './worker.ts'
import type { VapidConfiguration } from '../_shared/webpush.ts'

type Client = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }> }

// Shared by the scheduled worker and SOS kickoff. Both use the same leases/retry completion.
export async function dispatchPushDeliveries(admin: Client, vapid: VapidConfiguration, alertId?: string,
  send: typeof sendClaimedDelivery = sendClaimedDelivery) {
  if (!vapid.publicKey || !vapid.privateKey || !vapid.subject) throw new Error('Push configuration unavailable')
  const workerToken = crypto.randomUUID()
  const claimed = await admin.rpc(alertId ? 'claim_carelink_sos_push_deliveries' : 'claim_carelink_push_deliveries', {
    p_worker_token: workerToken, p_limit: 20, ...(alertId ? { p_alert_id: alertId } : {}),
  })
  if (claimed.error) throw new Error('Unable to claim deliveries')
  const deliveries = (claimed.data ?? []) as ClaimedDelivery[]
  const summary = { claimed: deliveries.length, delivered: 0, retryable: 0, permanent_failure: 0 }
  await Promise.all(deliveries.map(async delivery => {
    const outcome = await send(delivery, vapid)
    const completed = await admin.rpc('complete_carelink_push_delivery', {
      p_delivery_id: delivery.delivery_id, p_worker_token: workerToken,
      p_outcome: outcome.outcome, p_http_status: outcome.httpStatus, p_error_category: outcome.errorCategory,
    })
    if (!completed.error && completed.data) summary[outcome.outcome] += 1
  }))
  return summary
}
