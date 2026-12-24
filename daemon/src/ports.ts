import { DAEMON_PATH, DAEMON_SOCKET_PATH } from '@lunal/shared'
import { holdBack } from './hold-back.ts'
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
/** Headers a proxy shouldn't pass on. */
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'host'])

const streams = new Map<string, AbortController>()
const sockets = new Map<string, WebSocket>()
/** Sockets with a connection to core of their own: they live and end with it, not with the link. */
let linkedSockets = 0
const LINK_TIMEOUT_MS = 5000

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
  for (const host of HOSTS) {
    try {
      // decompress: false passes compressed bodies through as they are (Bun).
      return await fetch(`http://${host}:${port}${path}`, { ...init, redirect: 'manual', decompress: false } as RequestInit)
    } catch (error) {
      if ((init.signal as AbortSignal | undefined)?.aborted || !refused(error)) throw error
    }
  }
  throw new MethodError('refused', `Nothing is listening on port ${port}.`)
}

/** A connection to core for one socket, or null when it can't be had: its messages go over the link then. */
const openLink = (coreUrl: string, token: string) =>
  new Promise<WebSocket | null>((resolve) => {
    const url = new URL(coreUrl)
    url.pathname = url.pathname.slice(0, -DAEMON_PATH.length) + DAEMON_SOCKET_PATH
    const link = new WebSocket(url, { headers: { authorization: `Bearer ${token}` } } as unknown as string[])
    link.binaryType = 'arraybuffer'
    const timer = setTimeout(() => {
      link.close()
      resolve(null)
    }, LINK_TIMEOUT_MS)
    const settle = (result: WebSocket | null) => {
      clearTimeout(timer)
      resolve(result)
    }
    link.onopen = () => settle(link)
    link.onerror = () => settle(null)
    link.onclose = () => settle(null)
  })

/** Joins a socket in the sandbox to its connection to core: each message as it is, and one's end is the other's. */
const join = (socket: WebSocket, link: WebSocket, early: (string | ArrayBuffer)[]) => {
  linkedSockets++
  const sent = holdBack(socket, () => (link.readyState === WebSocket.OPEN ? link.bufferedAmount : 0))
  const send = (data: string | ArrayBuffer) => {
    if (link.readyState !== WebSocket.OPEN) return
    link.send(data)
    sent()
  }
  for (const data of early.splice(0)) send(data)
  socket.onmessage = (event) => send(event.data as string | ArrayBuffer)
  link.onmessage = (event) => socket.readyState === WebSocket.OPEN && socket.send(event.data as string | ArrayBuffer)
  link.onclose = () => socket.close()
  socket.onclose = (event) => {
    linkedSockets--
    link.close(closeCode(event.code), event.reason)
  }
  if (link.readyState !== WebSocket.OPEN) socket.close()
}

/** A close code as one that can be sent. */
const closeCode = (code: unknown) =>
  typeof code === 'number' && code >= 1000 && code < 5000 && ![1005, 1006, 1015].includes(code) ? code : 1000

export const registerPorts = (rpc: Rpc, coreUrl: string) => {
  rpc.on('http.request', async (raw) => {
    const params = p.object(raw)
    const id = p.string(params, 'id', 64)
    const port = p.int(params, 'port', 1, 65535)
    const method = p.string(params, 'method', 16).toUpperCase()
    const path = pathOf(params)
    const headers = headerList(params)
    const body = p.optionalString(params, 'body', Math.ceil((MAX_BODY_BYTES * 4) / 3) + 4)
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
      streams.delete(id)
      if (error instanceof MethodError) throw error
      throw new MethodError('failed', error instanceof Error ? error.message : String(error))
    }

    // The body goes out after this answer does.
    setTimeout(async () => {
      try {
        if (response.body) {
          for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
            if (abort.signal.aborted) break
            for (let at = 0; at < chunk.length; at += CHUNK_BYTES) {
              rpc.emit('http.data', { id, data: Buffer.from(chunk.subarray(at, at + CHUNK_BYTES)).toString('base64') })
            }
          }
        }
        rpc.emit('http.end', { id })
      } catch (error) {
        rpc.emit('http.end', { id, error: abort.signal.aborted ? 'cancelled' : error instanceof Error ? error.message : String(error) })
      } finally {
        streams.delete(id)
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
    const id = p.string(params, 'id', 64)
    const port = p.int(params, 'port', 1, 65535)
    const path = pathOf(params)
    const headers = Object.fromEntries(headerList(params).filter(([name]) => !name.toLowerCase().startsWith('sec-websocket')))
    const protocols = Array.isArray(params.protocols)
      ? params.protocols.filter((item): item is string => typeof item === 'string').slice(0, 10)
      : []
    if (sockets.has(id)) throw new MethodError('exists', 'A socket with that id is already open.')
    if (sockets.size + linkedSockets >= MAX_SOCKETS) throw new MethodError('too_many', 'Too many sockets at once.')

    const token = p.optionalString(params, 'link', 256)
    const linking = token ? openLink(coreUrl, token) : null
    const early: (string | ArrayBuffer)[] = []

    const open = (host: string) =>
      new Promise<WebSocket>((resolve, reject) => {
        // Bun's WebSocket takes headers (the page's cookies, origin).
        const socket = new WebSocket(`ws://${host}:${port}${path}`, { headers, protocols } as unknown as string[])
        socket.binaryType = 'arraybuffer'
        socket.onmessage = (event) => early.push(event.data as string | ArrayBuffer)
        socket.onopen = () => resolve(socket)
        socket.onerror = () => reject(new MethodError('refused', `Couldn't open a WebSocket on port ${port}.`))
      })
    let socket: WebSocket | null = null
    for (const host of HOSTS) {
      try {
        socket = await open(host)
        break
      } catch {
        // The next host.
      }
    }
    if (!socket) {
      void linking?.then((link) => link?.close())
      throw new MethodError('refused', `Couldn't open a WebSocket on port ${port}.`)
    }

    const link = await linking
    if (link) {
      join(socket, link, early)
      return { protocol: socket.protocol, linked: true }
    }

    sockets.set(id, socket)
    const pass = (data: string | ArrayBuffer) => {
      const binary = typeof data !== 'string'
      rpc.emitSocketData(id, binary ? new Uint8Array(data) : Buffer.from(data, 'utf8'), binary)
    }
    for (const data of early.splice(0)) pass(data)
    socket.onmessage = (event) => pass(event.data as string | ArrayBuffer)
    socket.onclose = (event) => {
      if (sockets.get(id) !== socket) return
      sockets.delete(id)
      rpc.emit('ws.close', { id, code: event.code, reason: event.reason })
    }
    return { protocol: socket.protocol }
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
    socket?.close(closeCode(params.code), typeof params.reason === 'string' ? params.reason.slice(0, 120) : undefined)
  })

  rpc.onDisconnect(() => {
    for (const abort of streams.values()) abort.abort()
    streams.clear()
    for (const socket of sockets.values()) socket.close(1001)
    sockets.clear()
  })
}
