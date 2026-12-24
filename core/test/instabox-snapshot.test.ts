import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { instaboxProvider } from '../src/sandbox/providers/instabox.ts'

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const credentials = { apiKey: 'key' }

/** Instabox's API with a stopped sandbox, whose snapshot goes through `statuses` (the last one stays). */
const fakeInstabox = (statuses: { status: string; error?: string }[]) => {
  const calls: string[] = []
  let step = 0
  vi.stubGlobal('fetch', async (input: URL | string, init: RequestInit = {}) => {
    const request = `${init.method ?? 'GET'} ${new URL(String(input)).pathname.replace('/v1', '')}`
    calls.push(request)
    if (request === 'GET /machines/box') return Response.json({ id: 'box', state: 'stopped', storage: { synced: true } })
    if (request === 'DELETE /snapshots/sn_1') return new Response(null, { status: 204 })
    if (request === 'POST /machines/box/snapshots' || request === 'GET /snapshots/sn_1')
      return Response.json({ id: 'sn_1', ...statuses[Math.min(step++, statuses.length - 1)] })
    throw new Error(`Unexpected request: ${request}`)
  })
  return calls
}

/** Takes a snapshot with the waits skipped: its id, or the error it threw. */
const snapshot = async () => {
  const result = instaboxProvider.snapshot!(credentials, 'box', 'name').catch((error: Error) => error)
  await vi.runAllTimersAsync()
  return result
}

const count = (calls: string[], request: string) => calls.filter((call) => call === request).length

describe('Instabox snapshot', () => {
  test('returns once the snapshot is ready, not while it is being saved', async () => {
    const calls = fakeInstabox([{ status: 'pending' }, { status: 'pending' }, { status: 'ready' }])
    expect(await snapshot()).toBe('sn_1')
    expect(count(calls, 'GET /snapshots/sn_1')).toBe(2)
    expect(count(calls, 'DELETE /snapshots/sn_1')).toBe(0)
  })

  test("doesn't wait for one saved at once", async () => {
    const calls = fakeInstabox([{ status: 'ready' }])
    expect(await snapshot()).toBe('sn_1')
    expect(count(calls, 'GET /snapshots/sn_1')).toBe(0)
  })

  test('throws the reason and deletes the snapshot when saving fails', async () => {
    const calls = fakeInstabox([{ status: 'pending' }, { status: 'failed', error: 'upload failed' }])
    expect(await snapshot()).toMatchObject({ message: expect.stringContaining('upload failed') })
    expect(count(calls, 'DELETE /snapshots/sn_1')).toBe(1)
  })

  test('gives up and deletes the snapshot when it is never ready', async () => {
    const calls = fakeInstabox([{ status: 'pending' }])
    expect(await snapshot()).toBeInstanceOf(Error)
    expect(count(calls, 'DELETE /snapshots/sn_1')).toBe(1)
  })
})
