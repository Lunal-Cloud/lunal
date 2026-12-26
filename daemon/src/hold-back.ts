/** Waiting to go out to a slow browser, before the server in the sandbox is held back. */
const MAX_WAITING_BYTES = 1024 * 1024
const CHECK_MS = 10

/**
 * For a busy stream (the desktop's) from a server in the sandbox: call it
 * after each message passed on. While too much waits to go out, the server
 * isn't read from, so it sees the browser is behind and skips to the newest
 * picture, rather than old ones queueing up here.
 */
export const holdBack = (server: WebSocket, waiting: () => number) => {
  // Bun's WebSocket has these; the types don't.
  const source = server as WebSocket & { pause(): void; resume(): void }
  let timer: ReturnType<typeof setInterval> | null = null
  const stop = () => {
    if (timer) clearInterval(timer)
    timer = null
  }
  return () => {
    if (timer || waiting() <= MAX_WAITING_BYTES) return
    source.pause()
    timer = setInterval(() => {
      if (server.readyState === WebSocket.OPEN && waiting() > MAX_WAITING_BYTES / 2) return
      stop()
      source.resume()
    }, CHECK_MS)
  }
}
