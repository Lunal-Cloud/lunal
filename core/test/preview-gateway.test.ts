import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { HttpResponseHead } from '@lunal/shared'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { previewOrigin } from '../src/lib/preview-url.ts'
import { handlePreviewRequest } from '../src/services/preview-gateway.ts'

vi.mock('../src/lib/prisma.ts', () => ({ prisma: { sandbox: { findUnique: async () => ({ userId: 'user', status: 'RUNNING' }) } } }))
vi.mock('../src/services/daemon-service.ts', () => ({ ensureDaemon: vi.fn() }))
vi.mock('../src/services/sandbox-service.ts', () => ({ sandboxToucher: async () => () => {}, withSandboxAwake: vi.fn() }))

// The sandbox replies with HTML headers and no body.
let head: HttpResponseHead
let onEvent: (event: string, data: { id: string }) => void
vi.mock('../src/services/daemon-gateway.ts', () => ({
  daemonStatus: () => ({ connected: true }),
  followDaemon: (_sandbox: string, listeners: { onEvent: typeof onEvent }) => {
    onEvent = listeners.onEvent
    return () => {}
  },
  callDaemon: async (_sandbox: string, _method: string, { id }: { id: string }) => {
    onEvent('http.end', { id })
    return head
  },
}))

const host = new URL(previewOrigin('abcdefgh12', 3000)).host
const server = createServer((req, res) => {
  req.headers.host = host
  if (!handlePreviewRequest(req, res)) res.writeHead(404).end()
})
beforeAll(async () => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
})
afterAll(() => {
  server.close()
})

const page = (status: number, length: string | null) => {
  head = { status, statusText: '', headers: [['Content-Type', 'text/html']] }
  if (length !== null) head.headers.push(['Content-Length', length])
  return fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`, { headers: { accept: 'text/html' } })
}

test.each([
  [204, null],
  [205, '0'],
  [304, '1234'],
] as const)('a %i keeps the server’s Content-Length and has no scripts', async (status, length) => {
  const response = await page(status, length)
  expect(response.status).toBe(status)
  expect(response.headers.get('content-length')).toBe(length)
  expect(await response.text()).toBe('')
})

test('an empty 200 HTML page still gets the preview scripts', async () => {
  const response = await page(200, '0')
  const html = await response.text()
  expect(html).toContain('/__lunal/tab.js')
  expect(response.headers.get('content-length')).toBe(String(Buffer.byteLength(html)))
})
