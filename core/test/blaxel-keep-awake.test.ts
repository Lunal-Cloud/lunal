import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { blaxelProvider, holdCommand } from '../src/sandbox/providers/blaxel.ts'

afterEach(() => vi.unstubAllGlobals())

const credentials = { apiKey: 'key', workspace: 'ws' }

/** Blaxel's API, as far as keepAwake uses it: what was sent to the sandbox's own API. */
const fakeBlaxel = () => {
  const sent: { method: string; url: string; body: Record<string, unknown> | null }[] = []
  vi.stubGlobal('fetch', async (input: URL | string, init: RequestInit = {}) => {
    const url = String(input)
    if (url === 'https://api.blaxel.ai/v0/sandboxes/box') return Response.json({ metadata: { name: 'box', url: 'https://box.example' }, status: 'DEPLOYED' })
    sent.push({ method: init.method ?? 'GET', url, body: init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null })
    return Response.json({})
  })
  return sent
}

describe('Blaxel keepAwake', () => {
  test('starts a process that keeps the sandbox up for as long as asked', async () => {
    const sent = fakeBlaxel()
    await blaxelProvider.keepAwake!(credentials, 'box', 16 * 60_000)
    expect(sent).toEqual([
      {
        method: 'POST',
        url: 'https://box.example/process',
        // The timeout only backs up the command's own end.
        body: { command: holdCommand(960), keepAlive: true, timeout: 1020, waitForCompletion: false },
      },
    ])
  })
})

describe('holdCommand', () => {
  /** Runs a hold with its file in `folder` and a quick check, resolving with how long it lasted. */
  const hold = (folder: string, seconds: number) => {
    const command = holdCommand(seconds).replace('/tmp/lunal-awake', join(folder, 'awake')).replace(/sleep \d+/, 'sleep 0.1')
    const started = Date.now()
    return new Promise<{ code: number | null; ms: number }>((resolve) => {
      spawn('sh', ['-c', command]).on('close', (code) => resolve({ code, ms: Date.now() - started }))
    })
  }

  test('ends by itself, and a newer hold ends an older, longer one', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'lunal-hold-'))
    try {
      const long = hold(folder, 60)
      await new Promise((resolve) => setTimeout(resolve, 300))
      const [first, second] = await Promise.all([long, hold(folder, 1)])
      expect(first.code).toBe(0)
      expect(first.ms).toBeLessThan(5_000)
      expect(second.code).toBe(0)
      expect(second.ms).toBeLessThan(5_000)
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  }, 10_000)
})
