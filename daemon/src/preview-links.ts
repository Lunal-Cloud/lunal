import * as p from './params.ts'
import { MethodError, type Rpc } from './rpc.ts'

/*
 * Public links to servers in this sandbox, for the agent's `preview_link` tool
 * (agents/lunal-tools.ts). Core signs them, so it's asked for each.
 */

const TIMEOUT_MS = 15_000

let core: Rpc | null = null
const waiting = new Map<string, (answer: { url?: string; error?: string }) => void>()

export const registerPreviewLinks = (rpc: Rpc) => {
  core = rpc
  rpc.onNotify('preview.linked', (raw) => {
    const params = p.object(raw)
    const id = p.string(params, 'id', 64)
    waiting.get(id)?.({ url: p.optionalString(params, 'url', 2000), error: p.optionalString(params, 'error', 4000) })
  })
  // Core forgot what it was asked.
  rpc.onDisconnect(() => {
    for (const done of [...waiting.values()]) done({ error: 'The sandbox lost its connection to Lunal. Try again.' })
  })
}

/** The public link to a port in this sandbox. */
export const previewLink = async (port: number): Promise<string> => {
  const rpc = core
  if (!rpc?.linked) throw new MethodError('not_connected', 'The sandbox isn’t connected to Lunal right now. Try again in a moment.')
  if (!rpc.previewLinks) throw new MethodError('unsupported', 'This Lunal server can’t give out links yet. The user can open the port in the Browser view.')
  const id = crypto.randomUUID()
  const { url, error } = await new Promise<{ url?: string; error?: string }>((resolve) => {
    const timer = setTimeout(() => done({ error: 'Lunal didn’t answer in time. Try again.' }), TIMEOUT_MS)
    const done = (answer: { url?: string; error?: string }) => {
      clearTimeout(timer)
      waiting.delete(id)
      resolve(answer)
    }
    waiting.set(id, done)
    rpc.emit('preview.link', { id, port })
  })
  if (!url) throw new MethodError('no_link', error ?? 'Couldn’t get a link.')
  return url
}
