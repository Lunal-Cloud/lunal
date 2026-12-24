import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { blaxelProvider } from '../src/sandbox/providers/blaxel.ts'

const MINUTE = 60_000
const credentials = { apiKey: 'key', workspace: 'ws' }

interface Process {
  name: string
  command: string
  keepAlive: boolean
  endsAt: number
  killed: boolean
}

/**
 * A sandbox on Blaxel, as far as keepAwake uses it: its processes, and when it
 * would go to standby (once no running process is marked keepAlive).
 * `delays` holds up each start in turn, to land them out of order.
 */
const fakeSandbox = ({ delays = [] as number[], listFails = false } = {}) => {
  const processes: Process[] = []
  const running = (process: Process) => !process.killed && process.endsAt > Date.now()
  vi.stubGlobal('fetch', async (input: URL | string, init: RequestInit = {}) => {
    const url = new URL(String(input))
    if (url.host === 'api.blaxel.ai') return Response.json({ metadata: { name: 'box', url: 'https://box.example' }, status: 'DEPLOYED' })
    if (init.method === 'POST' && url.pathname === '/process') {
      const delay = delays.shift()
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
      const body = JSON.parse(String(init.body)) as { name: string; command: string; keepAlive?: boolean; timeout?: number }
      if (processes.some((process) => process.name === body.name && running(process)))
        return Response.json({ error: 'already exists' }, { status: 400 })
      const seconds = Number(/^sleep (\d+)$/.exec(body.command)?.[1] ?? 0)
      const { name, command, keepAlive = false } = body
      processes.push({ name, command, keepAlive, endsAt: Date.now() + Math.min(seconds, body.timeout || Infinity) * 1000, killed: false })
      return Response.json({})
    }
    if (init.method === 'GET' && url.pathname === '/process') {
      if (listFails) return Response.json({ error: 'no' }, { status: 500 })
      return Response.json(
        processes.map((process) => ({
          name: process.name,
          status: process.killed ? 'killed' : running(process) ? 'running' : 'completed',
        })),
      )
    }
    const kill = /^\/process\/([^/]+)\/kill$/.exec(url.pathname)
    const target = init.method === 'DELETE' && kill ? processes.find((process) => process.name === kill[1]) : undefined
    if (!target) return Response.json({ error: 'not found' }, { status: 404 })
    target.killed = true
    return Response.json({})
  })
  return {
    add: (name: string) => processes.push({ name, command: 'agent', keepAlive: false, endsAt: Infinity, killed: false }),
    isRunning: (name: string) => processes.some((process) => process.name === name && running(process)),
    /** How long it stays up from now. */
    awakeFor: () =>
      Math.max(0, ...processes.filter((process) => process.keepAlive && running(process)).map((process) => process.endsAt - Date.now())),
  }
}

const keepAwake = (ms: number) => blaxelProvider.keepAwake!(credentials, 'box', ms)

beforeEach(() => void vi.useFakeTimers({ now: new Date('2026-12-21T12:00:00Z') }))
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Blaxel keepAwake', () => {
  test('keeps the sandbox up for as long as asked, then lets it go', async () => {
    const sandbox = fakeSandbox()
    await keepAwake(16 * MINUTE)
    expect(sandbox.awakeFor()).toBe(16 * MINUTE)
    vi.advanceTimersByTime(16 * MINUTE)
    expect(sandbox.awakeFor()).toBe(0)
  })

  test('a later call extends it', async () => {
    const sandbox = fakeSandbox()
    await keepAwake(5 * MINUTE)
    vi.advanceTimersByTime(4 * MINUTE)
    await keepAwake(5 * MINUTE)
    expect(sandbox.awakeFor()).toBe(5 * MINUTE)
  })

  test('a later call shortens it', async () => {
    const sandbox = fakeSandbox()
    await keepAwake(60 * MINUTE)
    await keepAwake(2 * MINUTE)
    expect(sandbox.awakeFor()).toBe(2 * MINUTE)
  })

  test.each([
    ['shorter', 60, 2],
    ['longer', 2, 60],
  ])('of two overlapping calls the latest wins, even when it starts first (%s)', async (_which, first, second) => {
    const sandbox = fakeSandbox({ delays: [1_000, 0] })
    const calls = Promise.all([keepAwake(first * MINUTE), keepAwake(second * MINUTE)])
    await vi.advanceTimersByTimeAsync(1_000)
    await calls
    expect(sandbox.awakeFor()).toBe(second * MINUTE - 1_000)
  })

  test('an older call that lands after the latest hold has ended does not bring it back', async () => {
    const sandbox = fakeSandbox({ delays: [90_000, 0] })
    const calls = Promise.all([keepAwake(60 * MINUTE), keepAwake(MINUTE)])
    await vi.advanceTimersByTimeAsync(90_000)
    await calls
    expect(sandbox.awakeFor()).toBe(0)
  })

  test('the server’s clock going back does not make an older call the latest', async () => {
    const sandbox = fakeSandbox()
    await keepAwake(60 * MINUTE)
    vi.setSystemTime(Date.now() - 30_000)
    await keepAwake(2 * MINUTE)
    expect(sandbox.awakeFor()).toBe(2 * MINUTE)
  })

  test('leaves the sandbox’s other processes running', async () => {
    const sandbox = fakeSandbox()
    sandbox.add('lunal-daemon')
    await keepAwake(5 * MINUTE)
    await keepAwake(5 * MINUTE)
    expect(sandbox.isRunning('lunal-daemon')).toBe(true)
  })

  test('still keeps it up when the older holds cannot be read', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const sandbox = fakeSandbox({ listFails: true })
    await keepAwake(5 * MINUTE)
    expect(sandbox.awakeFor()).toBe(5 * MINUTE)
  })
})
