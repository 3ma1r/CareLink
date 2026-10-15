export async function boundedJson(req: Request, maximumBytes: number): Promise<Record<string, unknown>> {
  if (Number(req.headers.get('content-length') ?? 0) > maximumBytes) throw new RangeError()
  const reader = req.body?.getReader()
  if (!reader) throw new SyntaxError()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      length += chunk.value.length
      if (length > maximumBytes) {
        await reader.cancel()
        throw new RangeError()
      }
      chunks.push(chunk.value)
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length }
  const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new SyntaxError()
  return value as Record<string, unknown>
}

export function deviceIdentity(req: Request) {
  const identifier = req.headers.get('x-carelink-device-id') ?? ''
  const auth = req.headers.get('authorization') ?? ''
  const credential = auth.startsWith('Device ') ? auth.slice(7) : ''
  return /^CL-[A-Z0-9]{12}$/.test(identifier) && /^[a-f0-9]{64}$/.test(credential)
    ? { identifier, credential } : null
}

export function isGeneration(value: unknown) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 2147483647
}
