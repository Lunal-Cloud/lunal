import { timingSafeEqual } from 'node:crypto'
import type { ServerWebSocket, Subprocess } from 'bun'
import { flvReader } from './flv.ts'
import { PAGE } from './page.ts'
import { CLIPBOARD, CONFIG, CURSOR, frameMessage, MAX_CLIPBOARD_BYTES, message, parseInput } from './protocol.ts'
import type { Controls } from './windows-input.ts'

/*
 * A machine's own screen as H.264 video, with its mouse and keyboard, on a
 * port only the sandbox can reach: core carries it to the browser like the
 * Linux desktop's (its password, its ticket, a connection of its own). Each
 * viewer gets an ffmpeg, so its video starts with a whole picture and goes at
 * the pace its connection takes.
 */

const MAX_VIEWERS = 4
/** Sent and not yet drawn, at most, past the first two frames: more would only make it later. */
const MAX_AHEAD_BYTES = 256 * 1024
/** ffmpeg ends when the screen changes size (or is locked): started again, unless it keeps ending at once. */
const SETTLED_MS = 3000
const MAX_FAILURES = 3
const CURSOR_EVERY_MS = 50
/** Every this many looks at the cursor, one at the clipboard. */
const CLIPBOARD_EVERY = 8

/** How a screen becomes video: 60 pictures a second, those with nothing new left out. */
export const encoding = (source: string[]) => [
  '-hide_banner',
  '-loglevel',
  'error',
  ...['-fflags', 'nobuffer', '-thread_queue_size', '1'],
  ...source,
  '-an',
  // Even sizes, which H.264 needs. A frame the same as the last is dropped before it's encoded.
  '-vf',
  'scale=trunc(iw/2)*2:trunc(ih/2)*2:flags=neighbor:out_color_matrix=bt709:out_range=tv,format=yuv420p,mpdecimate=hi=0:lo=0:frac=0',
  ...['-fps_mode', 'passthrough'],
  ...['-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-color_range', 'tv'],
  ...['-c:v', 'libx264', '-profile:v', 'baseline', '-preset', 'ultrafast', '-tune', 'zerolatency', '-crf', '18', '-g', '600'],
  ...['-flush_packets', '1', '-flvflags', 'no_duration_filesize', '-f', 'flv', 'pipe:1'],
]

/** The Windows desktop, without its cursor: the browser shows its own, which never lags. */
export const WINDOWS_SOURCE = ['-f', 'gdigrab', '-framerate', '60', '-draw_mouse', '0', '-i', 'desktop']

interface Viewer {
  socket: ServerWebSocket<Viewer> | null
  ffmpeg: Subprocess | null
  /** Frames on their way: their numbers and sizes, oldest first. */
  ahead: { number: number; bytes: number }[]
  /** Set while it waits for the page to catch up. */
  resume: (() => void) | null
  cursor: string
}

export const serveScreen = ({
  port,
  authorization,
  ffmpeg,
  source,
  controls,
}: {
  port: number
  /** The Authorization header to let in. */
  authorization: string
  ffmpeg: string
  source: string[]
  controls: Controls
}) => {
  const expected = Buffer.from(authorization)
  const allowed = (req: Request) => {
    const given = Buffer.from(req.headers.get('authorization') ?? '')
    return given.length === expected.length && timingSafeEqual(given, expected)
  }
  const viewers = new Set<Viewer>()

  /** Until the page has drawn enough of what it was sent. ffmpeg waits meanwhile, and goes on with the newest picture. */
  const caughtUp = async (viewer: Viewer) => {
    while (viewer.socket && viewer.ahead.length > 2 && viewer.ahead.reduce((sum, { bytes }) => sum + bytes, 0) > MAX_AHEAD_BYTES) {
      await new Promise<void>((resolve) => (viewer.resume = resolve))
    }
  }

  const stream = async (viewer: Viewer) => {
    let number = 0
    let failures = 0
    while (viewer.socket) {
      const startedAt = Date.now()
      const child = Bun.spawn([ffmpeg, ...encoding(source)], { stdin: 'ignore', stdout: 'pipe', stderr: 'inherit', windowsHide: true })
      viewer.ffmpeg = child
      const read = flvReader()
      for await (const chunk of child.stdout) {
        for (const piece of read(chunk)) {
          if (!viewer.socket) break
          if (piece.type === 'config') {
            viewer.socket.send(message(CONFIG, piece.data))
            continue
          }
          viewer.socket.send(frameMessage(++number, piece.key, piece.data))
          viewer.ahead.push({ number, bytes: piece.data.length })
          await caughtUp(viewer)
        }
        if (!viewer.socket) break
      }
      child.kill()
      await child.exited
      failures = Date.now() - startedAt < SETTLED_MS ? failures + 1 : 0
      if (failures >= MAX_FAILURES) viewer.socket?.close(1011, 'no picture')
      else if (viewer.socket) await Bun.sleep(200)
    }
  }

  let watching: ReturnType<typeof setInterval> | null = null
  const watch = () => {
    let looks = 0
    watching ??= setInterval(() => {
      const cursor = controls.cursor()
      const copied = ++looks % CLIPBOARD_EVERY === 0 ? controls.copied() : null
      const text = copied === null ? null : Buffer.from(copied)
      for (const viewer of viewers) {
        if (viewer.cursor !== cursor) viewer.socket?.send(message(CURSOR, Buffer.from((viewer.cursor = cursor))))
        if (text && text.length <= MAX_CLIPBOARD_BYTES) viewer.socket?.send(message(CLIPBOARD, text))
      }
    }, CURSOR_EVERY_MS)
  }

  return Bun.serve<Viewer>({
    hostname: '127.0.0.1',
    port,
    fetch(req, server) {
      // Pages open in the sandbox's own browser can reach this port too.
      if (!allowed(req)) return new Response('Unauthorized', { status: 401 })
      const { pathname } = new URL(req.url)
      if (pathname === '/')
        return new Response(PAGE, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })
      // Named as KasmVNC's, so the daemon's way straight to the browser (desktop-direct.ts) takes either.
      if (pathname !== '/websockify') return new Response('Not found', { status: 404 })
      if (viewers.size >= MAX_VIEWERS) return new Response('Busy', { status: 503 })
      if (server.upgrade(req, { data: { socket: null, ffmpeg: null, ahead: [], resume: null, cursor: 'default' } })) return
      return new Response('Expected a WebSocket', { status: 426 })
    },
    websocket: {
      maxPayloadLength: MAX_CLIPBOARD_BYTES + 1024,
      open(ws) {
        ws.data.socket = ws
        viewers.add(ws.data)
        watch()
        void stream(ws.data).catch(() => ws.close(1011, 'no picture'))
      },
      message(ws, raw) {
        const input = typeof raw === 'string' ? null : parseInput(raw)
        if (!input) return
        if (input.type === 'mouse') return controls.mouse(input)
        if (input.type === 'key') return controls.key(input)
        if (input.type === 'clipboard') return controls.paste(input.text)
        const viewer = ws.data
        while (viewer.ahead.length && viewer.ahead[0]!.number <= input.frame) viewer.ahead.shift()
        viewer.resume?.()
        viewer.resume = null
      },
      close(ws) {
        const viewer = ws.data
        viewer.socket = null
        viewer.resume?.()
        viewer.ffmpeg?.kill()
        viewers.delete(viewer)
        controls.release()
        if (viewers.size || !watching) return
        clearInterval(watching)
        watching = null
      },
    },
  })
}
