import { previewClose } from '@lunal/shared'
import * as p from './params.ts'
import { MethodError, type Rpc } from './rpc.ts'

/*
 * The preview browser's way in: HTTP requests and WebSockets to servers on
 * localhost in the sandbox, carried over the link to core. Bodies stream as
 * events; everything belongs to the link it was opened on.
 */

const MAX_STREAMS = 200
const MAX_SOCKETS = 50
const MAX_BODY_BYTES = 10 * 1024 * 1024
/** Body pieces sent to core at most this big. */
const CHUNK_BYTES = 256 * 1024
/** Pause reading local HTTP response bodies while the daemon WS has this much queued. */
const BACKPRESSURE_BYTES = 2 * 1024 * 1024
/** Headers a proxy shouldn't pass on. */
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'host'])

const streams = new Map<string, AbortController>()
const sockets = new Map<string, WebSocket>()
/** Last localhost address that accepted a connection on each port, avoiding repeated failed ::1/127.0.0.1 probes. */
const httpHosts = new Map<number, string>()
const wsHosts = new Map<number, string>()

const hostsFor = (preferred: string | undefined) => {
  return preferred ? [preferred, ...HOSTS.filter((h) => h !== preferred)] : HOSTS
}

const waitForBackpressure = async (rpc: Rpc, signal: AbortSignal) => {
  while (!signal.aborted && rpc.linked && rpc.bufferedAmount > BACKPRESSURE_BYTES) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

const headerList = (params: Record<string, unknown>) => {
  const raw = params.headers
  if (!Array.isArray(raw) || raw.length > 200) throw new MethodError('invalid_params', 'headers must be a list of pairs.')
  return raw.flatMap((pair): [string, string][] =>
    Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string' && !HOP_BY_HOP.has(pair[0].toLowerCase())
      ? [[pair[0], pair[1]]]
      : [],
  )
}

const pathOf = (params: Record<string, unknown>) => {
  const path = p.string(params, 'path', 16 * 1024)
  if (!path.startsWith('/')) throw new MethodError('invalid_params', 'path must start with /.')
  return path
}

/**
 * Dev servers listen on 127.0.0.1, ::1 or both: "localhost" first (so the
 * Host header says localhost, which dev servers like Vite insist on), then
 * each address in case it resolves to the one that isn't listening.
 */
const HOSTS = ['localhost', '127.0.0.1', '[::1]']
const refused = (error: unknown) =>
  /ECONNREFUSED|ConnectionRefused|Unable to connect/i.test(
    String((error as Error)?.message ?? error) + String((error as { code?: string })?.code ?? ''),
  )

const fetchLocal = async (port: number, path: string, init: RequestInit) => {
  for (const host of hostsFor(httpHosts.get(port))) {
    try {
      // decompress: false passes compressed bodies through as they are (Bun).
      const response = await fetch(`http://${host}:${port}${path}`, { ...init, redirect: 'manual', decompress: false } as RequestInit)
      if (!init.signal?.aborted) httpHosts.set(port, host)
      return response
    } catch (error) {
      if (init.signal?.aborted || !refused(error)) throw error
      if (httpHosts.get(port) === host) httpHosts.delete(port)
    }
  }
  throw new MethodError('refused', `Nothing is listening on port ${port}.`)
}

const forwardSocket = (rpc: Rpc, id: string, socket: WebSocket) => {
  socket.onmessage = (event) => {
    if (sockets.get(id) !== socket) return
    const binary = typeof event.data !== 'string'
    const data = binary ? new Uint8Array(event.data as ArrayBuffer) : Buffer.from(event.data as string, 'utf8')
    if (!rpc.emitWsMessage(id, data, binary)) {
      sockets.delete(id)
      socket.close()
    }
  }
  socket.onclose = (event) => {
    if (sockets.get(id) !== socket) return
    sockets.delete(id)
    rpc.emit('ws.close', { id, ...previewClose(event.code, event.reason, 1011) })
  }
}

export const registerPorts = (rpc: Rpc) => {
  rpc.on('http.request', async (raw) => {
    const params = p.object(raw)
    const id = p.frameId(params)
    const port = p.int(params, 'port', 1, 65535)
    const method = p.string(params, 'method', 16).toUpperCase()
    const path = pathOf(params)
    const headers = headerList(params)
    const body = p.optionalString(params, 'body', Math.ceil((MAX_BODY_BYTES * 4) / 3) + 4)
    if (streams.has(id)) throw new MethodError('exists', 'A request with that id is already open.')
    if (streams.size >= MAX_STREAMS) throw new MethodError('too_many', 'Too many requests at once.')

    const abort = new AbortController()
    streams.set(id, abort)
    let response: Response
    try {
      response = await fetchLocal(port, path, {
        method,
        headers,
        body: body && method !== 'GET' && method !== 'HEAD' ? Buffer.from(body, 'base64') : undefined,
        signal: abort.signal,
      })
    } catch (error) {
      if (streams.get(id) === abort) streams.delete(id)
      if (error instanceof MethodError) throw error
      throw new MethodError('failed', error instanceof Error ? error.message : String(error))
    }

    // The body goes out after this answer does.
    setTimeout(async () => {
      try {
        if (response.body) {
          for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
            if (abort.signal.aborted) return
            for (let at = 0; at < chunk.length; at += CHUNK_BYTES) {
              await waitForBackpressure(rpc, abort.signal)
              if (abort.signal.aborted) return
              if (!rpc.emitHttpData(id, chunk.subarray(at, at + CHUNK_BYTES))) return
            }
          }
        }
        if (!abort.signal.aborted) rpc.emit('http.end', { id })
      } catch (error) {
        if (!abort.signal.aborted) rpc.emit('http.end', { id, error: error instanceof Error ? error.message : String(error) })
      } finally {
        if (streams.get(id) === abort) streams.delete(id)
      }
    })

    const out: [string, string][] = []
    response.headers.forEach((value, name) => {
      if (name === 'set-cookie') return
      out.push([name, value])
    })
    for (const cookie of response.headers.getSetCookie?.() ?? []) out.push(['set-cookie', cookie])
    return { status: response.status, statusText: response.statusText, headers: out }
  })

  rpc.onNotify('http.cancel', (raw) => {
    const id = p.string(p.object(raw), 'id', 64)
    streams.get(id)?.abort()
    streams.delete(id)
  })

  rpc.on('ws.open', async (raw) => {
    const params = p.object(raw)
    const id = p.frameId(params)
    const port = p.int(params, 'port', 1, 65535)
    const path = pathOf(params)
    const headers = Object.fromEntries(headerList(params).filter(([name]) => !name.toLowerCase().startsWith('sec-websocket')))
    const protocols = Array.isArray(params.protocols)
      ? params.protocols.filter((item): item is string => typeof item === 'string').slice(0, 10)
      : []
    if (sockets.has(id)) throw new MethodError('exists', 'A socket with that id is already open.')
    if (sockets.size >= MAX_SOCKETS) throw new MethodError('too_many', 'Too many sockets at once.')

    for (const host of hostsFor(wsHosts.get(port))) {
      // Count pending handshakes too, so a disconnect closes them before a new link takes over.
      const socket = new WebSocket(`ws://${host}:${port}${path}`, { headers, protocols } as unknown as string[])
      socket.binaryType = 'arraybuffer'
      sockets.set(id, socket)
      const opened = await new Promise<boolean>((resolve) => {
        socket.onopen = () => {
          if (sockets.get(id) !== socket) return resolve(false)
          // A server can send its greeting and close before the await resumes.
          forwardSocket(rpc, id, socket)
          wsHosts.set(port, host)
          resolve(true)
        }
        socket.onerror = socket.onclose = () => resolve(false)
      })
      if (opened) return { protocol: socket.protocol }
      if (sockets.get(id) !== socket) throw new MethodError('cancelled', 'WebSocket opening cancelled.')
      sockets.delete(id)
      if (wsHosts.get(port) === host) wsHosts.delete(port)
    }
    throw new MethodError('refused', `Couldn't open a WebSocket on port ${port}.`)
  })

  rpc.onWsBinary((id, data, binary) => {
    const socket = sockets.get(id)
    if (!socket || socket.readyState !== WebSocket.OPEN) return
    if (binary) socket.send(new Uint8Array(data.buffer as ArrayBuffer, data.byteOffset, data.byteLength))
    else socket.send(Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf8'))
  })

  rpc.onNotify('ws.send', (raw) => {
    const params = p.object(raw)
    const socket = sockets.get(p.string(params, 'id', 64))
    if (!socket || socket.readyState !== WebSocket.OPEN) return
    const data = Buffer.from(p.string(params, 'data', 32 * 1024 * 1024), 'base64')
    socket.send(params.binary === true ? data : data.toString('utf8'))
  })

  rpc.onNotify('ws.close', (raw) => {
    const params = p.object(raw)
    const id = p.string(params, 'id', 64)
    const socket = sockets.get(id)
    sockets.delete(id)
    const { code, reason } = previewClose(params.code, params.reason, 1000)
    socket?.close(code, reason)
  })

  rpc.onDisconnect(() => {
    httpHosts.clear()
    wsHosts.clear()
    for (const abort of streams.values()) abort.abort()
    streams.clear()
    for (const socket of sockets.values()) socket.close(1001)
    sockets.clear()
  })
}
