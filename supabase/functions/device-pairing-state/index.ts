import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { clients } from '../_shared/server.ts'
import { handlePairingState } from './handler.ts'

Deno.serve((req: Request) => handlePairingState(req, async (name, args) => {
  const { admin } = clients()
  return await admin.rpc(name, args)
}))
