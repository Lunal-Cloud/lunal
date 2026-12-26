import { WebSocket } from 'ws'
import { env } from '../config/env.js'

/*
 * Whether a WebSocket to a URL opens, from another site's page like ours is:
 * a provider's URL for a port may not carry them, may not be up yet (its
 * certificate, its DNS), or may ask for a sign-in.
 */

const TRY_MS = 4000
const FIRST_WAIT_MS = 500

const opens = (url: string, timeoutMs: number) =>
  new Promise<boolean>((resolve) => {
    // A redirect counts as no: browsers don't follow one for a WebSocket.
    const socket = new WebSocket(url, { origin: env.WEB_ORIGINS[0], handshakeTimeout: timeoutMs, followRedirects: false })
    const done = (open: boolean) => {
      resolve(open)
      if (open) socket.close()
      else socket.terminate()
    }
    socket.on('open', () => done(true))
    socket.on('error', () => done(false))
    socket.on('close', () => resolve(false))
  })

/** Tries for up to `timeoutMs`, waiting longer each time. */
export const socketOpens = async (url: string, timeoutMs: number) => {
  const deadline = Date.now() + timeoutMs
  for (let wait = FIRST_WAIT_MS; ; wait *= 2) {
    if (await opens(url, Math.min(TRY_MS, Math.max(1, deadline - Date.now())))) return true
    if (Date.now() + wait >= deadline) return false
    await new Promise((resolve) => setTimeout(resolve, wait))
  }
}
