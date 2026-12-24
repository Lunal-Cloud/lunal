import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import express from 'express'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ getAttachment: vi.fn(), createTask: vi.fn(), sendMessage: vi.fn() }))

vi.mock('../src/middleware/auth.ts', () => ({
  requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = { id: 'user' } as express.Request['user']
    next()
  },
}))
vi.mock('../src/services/task-service.ts', () => ({
  getAttachment: mocks.getAttachment,
  createTask: mocks.createTask,
  sendMessage: mocks.sendMessage,
  toTaskDto: (task: unknown) => task,
}))

const { isMediaType } = await import('../src/lib/media-type.ts')
const { tasksRouter } = await import('../src/routes/tasks.ts')
const { errorHandler } = await import('../src/middleware/error.ts')

let server: Server
let base: string
beforeAll(async () => {
  const app = express()
  app.use(express.json())
  app.use('/tasks', tasksRouter)
  app.use(errorHandler)
  server = app.listen(0)
  await new Promise((resolve) => server.once('listening', resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterAll(() => new Promise((resolve) => server.close(resolve)))
beforeEach(() => vi.clearAllMocks())

const valid = [
  'image/png',
  'application/vnd.api+json',
  'text/plain; charset=utf-8',
  'text/plain;charset="utf-8"',
  'text/plain; a="foo\\"bar"',
  'TEXT/HTML',
]
const invalid = [
  'text/\nplain',
  'text/pl\u0000ain',
  'tëxt/plain',
  'text/plain; charset=ütf-8',
  'text',
  'text/',
  '/plain',
  'text plain',
  'a/b; x',
  'text/plain;',
  'text/plain; a="unclosed',
  'text/plain; a="\\\n"',
  `a/${'b'.repeat(100)}`,
]

describe('isMediaType', () => {
  test.each(valid)('accepts %j', (mime) => expect(isMediaType(mime)).toBe(true))
  test.each(invalid)('rejects %j', (mime) => expect(isMediaType(mime)).toBe(false))
})

const post = (path: string, body: object) =>
  fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
const files = (mime: string) => [{ name: 'a.txt', mime, base64: 'aGk=' }]
const upload = (mime: string) => post('/tasks', { environmentId: 'env', prompt: 'Hi', attachments: files(mime) })

describe('uploading an attachment', () => {
  test.each(['text/\u0001plain', 'tëxt/plain', 'text/plain\u0000x', 'image/png\r\n', '\u00a0image/png'])(
    'with mime %j is a 400 validation_error',
    async (mime) => {
      const res = await upload(mime)
      expect(res.status).toBe(400)
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('validation_error')
      expect(mocks.createTask).not.toHaveBeenCalled()
    },
  )

  test('to a message with a bad mime is a 400 validation_error', async () => {
    const res = await post('/tasks/task/messages', { prompt: 'Hi', attachments: files('text/\u0001plain') })
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('validation_error')
    expect(mocks.sendMessage).not.toHaveBeenCalled()
  })

  test.each(['image/png', 'text/plain; charset=utf-8', ''])('with mime %j is accepted', async (mime) => {
    mocks.createTask.mockResolvedValue({ id: 'task' })
    expect((await upload(mime)).status).toBe(201)
  })

  test('with spaces and tabs around its mime keeps just the media type', async () => {
    mocks.createTask.mockResolvedValue({ id: 'task' })
    expect((await upload(' image/png\t')).status).toBe(201)
    expect(mocks.createTask.mock.calls[0]![1].attachments[0].mime).toBe('image/png')
  })
})

describe('downloading an attachment', () => {
  test('whose stored mime is not a media type comes back as application/octet-stream', async () => {
    mocks.getAttachment.mockResolvedValue({ name: 'a.txt', mime: 'tëxt/\nplain', data: Buffer.from('hi') })
    const res = await fetch(`${base}/tasks/task/attachments/file`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/octet-stream')
    expect(await res.text()).toBe('hi')
  })

  test('keeps a valid stored mime', async () => {
    mocks.getAttachment.mockResolvedValue({ name: 'a.png', mime: 'image/png', data: Buffer.from('png') })
    const res = await fetch(`${base}/tasks/task/attachments/file`)
    expect(res.headers.get('content-type')).toBe('image/png')
  })
})
