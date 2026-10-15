import 'jsr:@supabase/functions-js/edge-runtime.d.ts'
import { clients } from '../_shared/server.ts'
import { handleDeviceIngest } from './handler.ts'

Deno.serve((req: Request) => handleDeviceIngest(req, async (name, args) => {
  const { admin } = clients()
  return await admin.rpc(name, args)
}, (diagnostic) => console.info(JSON.stringify({ event: 'ingest_rejection', ...diagnostic }))))
