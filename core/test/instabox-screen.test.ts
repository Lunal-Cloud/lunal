import { afterEach, expect, test, vi } from 'vitest'
import { instaboxProvider } from '../src/sandbox/providers/instabox.ts'

afterEach(() => vi.unstubAllGlobals())

const answering = (response: () => Response) => {
  const sent: { url: string; method?: string; body: unknown }[] = []
  vi.stubGlobal('fetch', async (input: URL | string, init: RequestInit = {}) => {
    sent.push({ url: String(input), method: init.method, body: init.body ? JSON.parse(String(init.body)) : undefined })
    return response()
  })
  return sent
}
const link = () => instaboxProvider.screenLink!({ apiKey: 'key' }, 'm_1', 12 * 60 * 60_000)

test('links to the machine’s screen, to use and not only watch', async () => {
  const sent = answering(() => Response.json({ url: 'https://viewer.example/m_1#token=t', expiresAt: '2026-12-25T00:00:00Z' }))
  await expect(link()).resolves.toBe('https://viewer.example/m_1#token=t')
  expect(sent).toEqual([
    { url: 'https://api.instabox.sh/v1/machines/m_1/desktop/stream', method: 'POST', body: { viewOnly: false, ttlSeconds: 43_200 } },
  ])
})

test('a workspace’s key can’t make one, which isn’t a bad key', async () => {
  answering(() => Response.json({ error: { code: 'permission_denied', message: 'Only its creator.' } }, { status: 403 }))
  await expect(link()).resolves.toBeNull()
  answering(() => Response.json({ error: { code: 'invalid_key', message: 'No.' } }, { status: 401 }))
  await expect(link()).rejects.toMatchObject({ kind: 'auth' })
})
