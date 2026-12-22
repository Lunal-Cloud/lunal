import { beforeEach, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ listener: null as ((sandboxId: string, data: unknown) => void) | null, notify: vi.fn(), public: true }))
vi.mock('../src/services/task-service.ts', () => ({ taskSandbox: vi.fn() }))
vi.mock('../src/services/devtools-service.ts', () => ({ DEVTOOLS_UI_VERSION: '1' }))
vi.mock('../src/services/daemon-gateway.ts', () => ({
  notifyDaemon: mocks.notify,
  onDaemonEvent: (_event: string, listener: typeof mocks.listener) => void (mocks.listener = listener),
}))
vi.mock('../src/lib/preview-url.ts', async (original) => ({
  ...(await original<typeof import('../src/lib/preview-url.ts')>()),
  get previewsArePublic() {
    return mocks.public
  },
}))

const { previewOrigin } = await import('../src/lib/preview-url.ts')
const { DESKTOP_PORT } = await import('../src/services/desktop-access.ts')
const { servePreviewLinks } = await import('../src/services/preview-service.ts')

beforeEach(() => {
  vi.clearAllMocks()
  mocks.public = true
  servePreviewLinks()
})
const answer = (data: unknown) => {
  mocks.listener!('box', data)
  return mocks.notify.mock.lastCall
}

test('an agent gets the link to a port of its own sandbox, whatever else it names', () => {
  expect(answer({ id: 'one', port: 4000, sandboxId: 'other' })).toEqual(['box', 'preview.linked', { id: 'one', url: previewOrigin('box', 4000) }])
})

test('says why there’s none: a bad port, the desktop’s, a server with no public previews', () => {
  for (const port of [0, 65536, 1.5, '80', undefined, DESKTOP_PORT]) expect(answer({ id: 'x', port })?.[2], String(port)).toEqual({ id: 'x', error: expect.any(String) })
  mocks.public = false
  expect(answer({ id: 'x', port: 4000 })?.[2]).toEqual({ id: 'x', error: expect.stringContaining('PREVIEW_BASE_URL') })
})

test('ignores a request that isn’t one', () => {
  for (const data of [null, {}, { port: 1 }, { id: 'x'.repeat(65), port: 1 }]) expect(answer(data)).toBeUndefined()
})
