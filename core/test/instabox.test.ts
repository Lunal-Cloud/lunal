import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { instaboxProvider } from '../src/sandbox/providers/instabox.ts'

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const credentials = { apiKey: 'key' }

interface Call {
  request: string
  body: any
}
type Answer = Response | object

const refusal = (status: number, code: string) => Response.json({ error: { code, message: code } }, { status })

/** Instabox's API: each request's answers in turn, the last one staying. */
const fakeInstabox = (answers: Record<string, Answer[]>) => {
  const calls: Call[] = []
  const asked = new Map<string, number>()
  vi.stubGlobal('fetch', async (input: URL | string, init: RequestInit = {}) => {
    const request = `${init.method ?? 'GET'} ${new URL(String(input)).pathname.replace('/v1', '')}`
    calls.push({ request, body: init.body ? JSON.parse(String(init.body)) : undefined })
    const list = answers[request]
    if (!list) throw new Error(`Unexpected request: ${request}`)
    const turn = asked.get(request) ?? 0
    asked.set(request, turn + 1)
    const answer = list[Math.min(turn, list.length - 1)]!
    return answer instanceof Response ? answer.clone() : Response.json(answer)
  })
  return { calls, to: (request: string) => calls.filter((call) => call.request === request) }
}

/** The result of a call with its waits skipped, or the error it threw. */
const run = async <T>(promise: Promise<T>) => {
  const result = promise.catch((error: Error) => error)
  await vi.runAllTimersAsync()
  return result
}

const created = { id: 'op', machineId: 'box', type: 'create', state: 'succeeded' }
const queued = { ...created, state: 'queued' }
const create = (input: Partial<Parameters<typeof instaboxProvider.create>[1]> = {}) =>
  run(instaboxProvider.create(credentials, { sandboxId: 'S1', timeoutMs: 15 * 60_000, pauseWhenIdle: true, labels: {}, ...input }))

describe('Instabox variables', () => {
  test('ones a create refuses are set in the profile instead', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const api = fakeInstabox({ 'POST /machines': [created], 'POST /machines/box/exec': [{ exitCode: 0 }] })
    expect(await create({ env: { FOO: 'a', SSH_PRIVATE_KEY: 'k', PATH: '/mine', HOME: '/x' } })).toMatchObject({ externalId: 'box' })
    expect(api.to('POST /machines')[0]!.body.env).toEqual({ FOO: 'a' })
    expect(api.to('POST /machines/box/exec')[0]!.body.stdin).toBe(`export SSH_PRIVATE_KEY='k'\nexport PATH='/mine':"$PATH"\n`)
  })

  test('ones past 32 KiB go in the profile too', async () => {
    const api = fakeInstabox({ 'POST /machines': [created], 'POST /machines/box/exec': [{ exitCode: 0 }] })
    await create({ env: { A: 'x'.repeat(20_000), B: 'y'.repeat(20_000), C: 'z' } })
    expect(Object.keys(api.to('POST /machines')[0]!.body.env)).toEqual(['A', 'C'])
    expect(api.to('POST /machines/box/exec')[0]!.body.stdin).toBe(`export B='${'y'.repeat(20_000)}'\n`)
  })

  test('nothing is run in the sandbox when a create takes them all', async () => {
    const api = fakeInstabox({ 'POST /machines': [created] })
    await create({ env: { FOO: 'a' } })
    expect(api.calls).toHaveLength(1)
  })

  test('the profile keeps its own lines, and a login shell gets the variables', async () => {
    const api = fakeInstabox({ 'POST /machines': [created], 'POST /machines/box/exec': [{ exitCode: 0 }] })
    await create({ env: { SSH_KEY: `a'b "c" $d\ne`, PATH: '/mine' } })
    const { cmd, stdin } = api.to('POST /machines/box/exec')[0]!.body
    const home = mkdtempSync(join(tmpdir(), 'lunal-instabox-'))
    const bash = (args: string[], input = '') =>
      spawnSync('bash', args, { input, encoding: 'utf8', env: { HOME: home, PATH: process.env.PATH } })
    try {
      writeFileSync(join(home, '.profile'), 'export OWN=1')
      // Twice: the profile reads the file once.
      expect(bash(['-c', cmd], stdin).status).toBe(0)
      expect(bash(['-c', cmd], stdin).status).toBe(0)
      expect(bash(['-c', 'grep -c "^if" "$HOME/.profile"']).stdout.trim()).toBe('1')
      const shell = bash(['-lc', 'printf "%s|%s|%s" "$OWN" "$SSH_KEY" "$PATH"']).stdout
      expect(shell).toMatch(/^1\|a'b "c" \$d\ne\|\/mine:.+/s)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

describe('Instabox idle pause', () => {
  test.each([
    [1, 300],
    [15, 900],
    [30, undefined],
    [60, undefined],
  ])('%i idle minutes', async (minutes, seconds) => {
    const api = fakeInstabox({ 'POST /machines': [created] })
    await create({ timeoutMs: minutes * 60_000 })
    expect(api.to('POST /machines')[0]!.body.autoSuspendAfterSeconds).toBe(seconds)
  })

  test("the free plan's stays as it is", async () => {
    const api = fakeInstabox({ 'POST /machines': [refusal(403, 'spec_not_allowed'), created] })
    expect(await create()).toMatchObject({ externalId: 'box' })
    expect(api.to('POST /machines').map((call) => call.body.autoSuspendAfterSeconds)).toEqual([900, undefined])
  })

  test("the lease leaves out the sandbox's own idle pause", async () => {
    const api = fakeInstabox({
      'GET /machines/box': [{ id: 'box', state: 'running', autoSuspendAfterSeconds: 900 }],
      'PUT /machines/box/activity-leases/lunal': [{}],
    })
    await run(instaboxProvider.keepAwake!(credentials, 'box', 20 * 60_000))
    expect(api.to('PUT /machines/box/activity-leases/lunal')[0]!.body).toEqual({ ttlSeconds: 300 })
  })
})

describe('Instabox create that fails', () => {
  test('goes on after one bad answer while waiting', async () => {
    const api = fakeInstabox({
      'POST /machines': [queued],
      'GET /operations/op': [new Response('bad gateway', { status: 502 }), created],
    })
    expect(await create()).toMatchObject({ externalId: 'box' })
    expect(api.to('DELETE /machines/box')).toHaveLength(0)
  })

  test.each([
    ['its operation failed', { ...created, state: 'failed', error: { code: 'internal', message: 'no boot' } }, 'no boot'],
    ['nothing answers', new Response('bad gateway', { status: 502 }), 'bad gateway'],
  ])('deletes the sandbox when %s', async (_, answer, message) => {
    const api = fakeInstabox({ 'POST /machines': [queued], 'GET /operations/op': [answer], 'DELETE /machines/box': [{}] })
    expect(await create()).toMatchObject({ message: expect.stringContaining(message) })
    expect(api.to('DELETE /machines/box')).toHaveLength(1)
  })

  test("deletes the sandbox when its variables can't be set", async () => {
    const api = fakeInstabox({
      'POST /machines': [created],
      'POST /machines/box/exec': [{ exitCode: 1, stderr: 'disk full' }],
      'DELETE /machines/box': [{}],
    })
    expect(await create({ env: { SSH_KEY: 'k' } })).toMatchObject({ message: expect.stringContaining('disk full') })
    expect(api.to('DELETE /machines/box')).toHaveLength(1)
  })
})

describe('Instabox keepAwake', () => {
  test.each(['operation_conflict', 'machine_not_running'])('resumes a sandbox caught as it pauses (%s)', async (code) => {
    const api = fakeInstabox({
      'GET /machines/box': [
        { id: 'box', state: 'running' },
        { id: 'box', state: 'suspended' },
      ],
      'POST /machines/box/resume': [{ ...created, type: 'resume' }],
      'PUT /machines/box/activity-leases/lunal': [refusal(409, code), {}],
    })
    expect(await run(instaboxProvider.keepAwake!(credentials, 'box', 60_000))).toBeUndefined()
    expect(api.to('POST /machines/box/resume')).toHaveLength(1)
    expect(api.to('PUT /machines/box/activity-leases/lunal')).toHaveLength(2)
  })
})

describe('Instabox exec', () => {
  const exec = async (result: object) => {
    fakeInstabox({ 'POST /machines/box/exec': [{ exitCode: 0, ...result }] })
    return instaboxProvider.exec(credentials, 'box', { command: 'x', timeoutMs: 1_000 })
  }

  test('says when Instabox cut the output', async () => {
    const result = await exec({ stdout: 'x'.repeat(1024 * 1024), stderr: 'short', truncated: true })
    expect(result.stdout).toMatch(/x\n\[output truncated at 1048576 bytes\]$/)
    expect(result.stderr).toBe('short')
  })

  test("leaves output that wasn't cut alone", async () => {
    expect((await exec({ stdout: 'x'.repeat(1024 * 1024) })).stdout).toHaveLength(1024 * 1024)
  })
})
