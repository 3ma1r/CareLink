import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { clients } from '../_shared/server.ts'
import { handlePairDevice } from './handler.ts'

Deno.serve((req: Request) => handlePairDevice(req, {
  origins: Deno.env.get('ALLOWED_ORIGINS') ?? Deno.env.get('ALLOWED_ORIGIN'),
  verifyUser: async authorization => {
    const result = await clients(authorization).user.auth.getUser()
    return result.error ? null : result.data.user?.id ?? null
  },
  rpc: async (name, args) => await clients().admin.rpc(name, args),
}))
