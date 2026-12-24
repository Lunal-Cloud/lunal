import { once } from 'node:events'
import type { IncomingMessage } from 'node:http'
import { PassThrough } from 'node:stream'
import { expect, test, vi } from 'vitest'
import { previewOrigin } from '../src/lib/preview-url.ts'
import { handlePreviewUpgrade } from '../src/services/preview-gateway.ts'

const { notify, unsubscribe, open } = vi.hoisted(() => ({ notify: vi.fn(), unsubscribe: vi.fn(), open: vi.fn() }))
vi.mock('../src/lib/prisma.ts', () => ({ prisma: { sandbox: { findUnique: async () => ({ userId: 'user', status: 'RUNNING' }) } } }))
vi.mock('../src/services/daemon-service.ts', () => ({ ensureDaemon: vi.fn() }))
vi.mock('../src/services/sandbox-service.ts', () => ({ sandboxToucher: async () => () => {}, withSandboxAwake: vi.fn() }))
vi.mock('../src/services/daemon-gateway.ts', () => ({
  daemonStatus: () => ({ connected: true }),
  followDaemon: () => unsubscribe,
  callDaemon: open,
  notifyDaemon: notify,
}))

test('a browser that leaves during the handshake cancels its pending preview socket', async () => {
  const sandbox = 'abcdefgh12'
  const req = { url: '/', headers: { host: new URL(previewOrigin(sandbox, 3000)).host } } as IncomingMessage
  const socket = new PassThrough()
  const pending = Promise.withResolvers<{ protocol: string }>()
  const started = Promise.withResolvers<string>()
  open.mockImplementationOnce((_sandbox, _method, { id }) => {
    started.resolve(id)
    return pending.promise
  })
  expect(handlePreviewUpgrade(req, socket, Buffer.alloc(0))).toBe(true)
  const id = await started.promise
  const closed = once(socket, 'close')
  socket.destroy()
  await closed
  pending.resolve({ protocol: '' })
  await pending.promise
  expect(unsubscribe).toHaveBeenCalledTimes(1)
  expect(notify).toHaveBeenCalledTimes(1)
  expect(notify).toHaveBeenCalledWith(sandbox, 'ws.close', expect.objectContaining({ id }))
})
