import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { DAEMON_PATH, encodeSocketData, PROTOCOL_VERSION } from '@lunal/shared'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'

/* A browser's WebSocket through core to a daemon, over real sockets: the desktop's picture and a dev server's hot reload. */

const box = 'relaysandbox1'
const touch = vi.hoisted(() => vi.fn())
vi.mock('../src/lib/prisma.ts', () => ({
  prisma: { sandbox: { findUnique: async () => ({ id: 'relaysandbox1', status: 'RUNNING', tokenVersion: 1, userId: 'u' }) } },
}))
vi.mock('../src/services/daemon-service.ts', () => ({ ensureDaemon: async () => {} }))
vi.mock('../src/services/devtools-service.ts', () => ({ DEVTOOLS_UI_VERSION: '1', CHII_TARGET_JS: new URL(import.meta.url) }))
vi.mock('../src/services/sandbox-service.ts', () => ({
  sandboxToucher: async () => touch,
  withSandboxAwake: (_user: string, _id: string, _ms: number, fn: () => unknown) => fn(),
}))
const { daemonToken } = await import('../src/lib/crypto.ts')
const { previewOrigin } = await import('../src/lib/preview-url.ts')
const { handleDaemonUpgrade, waitForDaemon } = await import('../src/services/daemon-gateway.ts')
const { desktopLinkPrefix, DESKTOP_PORT } = await import('../src/services/desktop-access.ts')
const { handlePreviewUpgrade, serveDesktopActivity } = await import('../src/services/preview-gateway.ts')

const http = createServer()
http.on(
  'upgrade',
  (req, socket, head) => handleDaemonUpgrade(req, socket, head) || handlePreviewUpgrade(req, socket, head) || socket.destroy(),
)
let base = ''
let daemon: WebSocket
let welcome: Record<string, unknown> | null = null
/** What the stand-in daemon does once a socket is open through it. */
let opened: (id: string) => void = () => {}

beforeAll(async () => {
  await new Promise<void>((done) => http.listen(0, '127.0.0.1', done))
  base = `ws://127.0.0.1:${(http.address() as AddressInfo).port}`
  daemon = new WebSocket(base + DAEMON_PATH)
  daemon.on('open', () =>
    daemon.send(JSON.stringify({ type: 'hello', token: daemonToken(box, 1), protocol: PROTOCOL_VERSION, version: 'test' })),
  )
  daemon.on('message', (raw: Buffer) => {
    const message = JSON.parse(raw.toString()) as { type: string; id: string; method: string; params: { id: string } }
    if (message.type === 'welcome') welcome = message as never
    if (message.type !== 'request' || message.method !== 'ws.open') return
    daemon.send(JSON.stringify({ type: 'response', id: message.id, ok: true, result: { protocol: '' } }))
    opened(message.params.id)
  })
  expect(await waitForDaemon(box, 5000)).toBe(true)
})
afterAll(() => {
  daemon.terminate()
  http.close()
})

/** The first `count` messages a browser gets on a socket to the sandbox. */
const received = (count: number) =>
  new Promise<{ data: Buffer; binary: boolean }[]>((resolve, reject) => {
    const messages: { data: Buffer; binary: boolean }[] = []
    const browser = new WebSocket(`${base}/`, { headers: { host: new URL(previewOrigin(box, 5173)).host } })
    browser.on('error', reject)
    browser.on('message', (data: Buffer, binary) => {
      if (messages.push({ data, binary }) < count) return
      browser.terminate()
      resolve(messages)
    })
  })

const picture = Buffer.from([0, 255, 1, 128])

test('messages reach the browser as the server sent them, in binary frames', async () => {
  opened = (id) => {
    daemon.send(encodeSocketData(id, picture, true))
    daemon.send(encodeSocketData(id, Buffer.from('héllo'), false))
  }
  expect(await received(2)).toEqual([
    { data: picture, binary: true },
    { data: Buffer.from('héllo'), binary: false },
  ])
  expect(welcome).toMatchObject({ binarySockets: true })
})

test('and in base64 from a daemon that predates them', async () => {
  opened = (id) => {
    const event = (data: Buffer, binary: boolean) =>
      daemon.send(JSON.stringify({ type: 'event', event: 'ws.message', data: { id, data: data.toString('base64'), binary } }))
    event(picture, true)
    event(Buffer.from('héllo'), false)
  }
  expect(await received(2)).toEqual([
    { data: picture, binary: true },
    { data: Buffer.from('héllo'), binary: false },
  ])
})

test('using the desktop keeps its sandbox up; a viewer left open doesn’t', async () => {
  const clock = vi.spyOn(Date, 'now')
  const later = (ms: number) => clock.mockReturnValue(performance.timeOrigin + performance.now() + ms)
  const got = vi.fn()
  daemon.on('message', (raw: Buffer) => raw.includes('"ws.send"') && got())
  opened = () => {}
  const browser = new WebSocket(`${base}${desktopLinkPrefix('u', box)}/websockify`, {
    headers: { host: new URL(previewOrigin(box, DESKTOP_PORT)).host },
  })
  await new Promise((done, fail) => browser.on('open', done).on('error', fail))
  touch.mockClear()
  const say = async (...bytes: number[]) => {
    const before = got.mock.calls.length
    browser.send(Buffer.from(bytes))
    await vi.waitFor(() => expect(got.mock.calls.length).toBe(before + 1))
  }
  later(20_000)
  await say(185) // still open
  await say(3, 1) // the picture, please
  expect(touch).not.toHaveBeenCalled()
  await say(5, 0) // the mouse
  await say(4, 1) // a key
  expect(touch).toHaveBeenCalledTimes(1)
  later(40_000)
  await say(4, 1)
  expect(touch).toHaveBeenCalledTimes(2)

  // On a stream core doesn't see, the daemon says so.
  serveDesktopActivity()
  daemon.send(JSON.stringify({ type: 'event', event: 'desktop.active', data: {} }))
  await vi.waitFor(() => expect(touch).toHaveBeenCalledTimes(3))
  clock.mockRestore()
  browser.terminate()
})
