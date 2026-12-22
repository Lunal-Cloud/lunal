import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Environment, Sandbox } from '../src/generated/prisma/client.ts'

const state = vi.hoisted(() => ({ marks: {} as Record<string, string>, calls: 0, row: null as unknown }))

vi.mock('../src/lib/prisma.js', () => ({
  prisma: {
    $executeRaw: async (_: unknown, json: string) => void Object.assign(state.marks, JSON.parse(json)),
    sandbox: { findUnique: async () => state.row },
  },
}))
vi.mock('../src/services/daemon-service.js', () => ({
  // For real: bash, in a real repo.
  callSandbox: async (_u: string, _s: string, _m: string, params: { command: string; env?: Record<string, string> }) => {
    state.calls++
    const result = spawnSync('bash', ['-c', params.command], { env: { ...process.env, ...params.env }, encoding: 'utf8' })
    return { exitCode: result.status, stdout: result.stdout, stderr: result.stderr }
  },
}))

const urls = vi.hoisted(() => ({ public: false }))
vi.mock('../src/lib/preview-url.js', () => ({
  get previewsArePublic() {
    return urls.public
  },
  previewOrigin: (id: string, port: number) => `https://${id}-${port}.example.com`,
}))

const { encrypt } = await import('../src/lib/crypto.ts')
const { envFilesCurrent, liveSharedVars, mergeDotenv, noteFileVars, noteSharedVars, sharedVarChanges, updateEnvFiles } = await import('../src/services/sandbox-vars.ts')

const environment = (shared: Record<string, string>, repos: Record<string, Record<string, string>> = {}) =>
  ({ userId: 'u', envVars: encrypt(JSON.stringify(shared), 'environment-vars:u'), repoEnvVars: encrypt(JSON.stringify(repos), 'environment-vars:u') }) as unknown as Environment
let repo = ''
const file = (path: string) => readFileSync(join(repo, path), 'utf8')
const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
const sandbox = () => ({ id: 's', setup: { ...state.marks }, repos: [{ fullName: 'o/app', path: repo }] }) as unknown as Sandbox

beforeEach(() => {
  urls.public = false
  state.marks = {}
  state.calls = 0
  repo = mkdtempSync(join(tmpdir(), 'lunal-vars-'))
  git('init', '-q')
})
afterEach(() => rmSync(repo, { recursive: true, force: true }))

describe('merging into a .env file', () => {
  test('changes only what changed, in place', () => {
    const text = '# mine\nexport A=1\nLOCAL=kept\nB="two\nlines"\nC=3'
    expect(mergeDotenv(text, { A: 'x y', B: null, D: '4' })).toBe("# mine\nA='x y'\nLOCAL=kept\nC=3\nD=4\n")
  })
  test('the last of two is the one that counts, and $ is plain text', () => {
    expect(mergeDotenv('A=1\nA=2\n', { A: '$&$1' })).toBe('A=1\nA=$&$1\n')
  })
  test('an empty value doesn’t swallow the next line, and a comment isn’t a variable', () => {
    expect(mergeDotenv('A=\nB=2\n#C=1\n', { A: '1', C: '3' })).toBe('A=1\nB=2\n#C=1\nC=3\n')
  })
})

describe('.env files of a running sandbox', () => {
  test('only the changed file is touched, once', async () => {
    const before = { 'o/app': { A: '1' }, 'o/app#core/.env': { B: '1' } }
    await noteFileVars('s', before)
    mkdirSync(join(repo, 'core'))
    writeFileSync(join(repo, '.env'), 'A=1\n')
    writeFileSync(join(repo, 'core/.env'), 'B=1\nAGENT=wrote\n')
    expect(envFilesCurrent(sandbox(), environment({}, before))).toBe(true)

    const after = environment({}, { 'o/app': { A: '1' }, 'o/app#core/.env': { B: '2' } })
    expect(envFilesCurrent(sandbox(), after)).toBe(false)
    await updateEnvFiles('u', sandbox(), after)
    expect([file('.env'), file('core/.env')]).toEqual(['A=1\n', 'B=2\nAGENT=wrote\n'])
    expect(state.calls).toBe(2)

    await updateEnvFiles('u', sandbox(), after)
    expect(state.calls).toBe(2)
  })

  test('a new file is made, private and out of git', async () => {
    await noteFileVars('s', {})
    await updateEnvFiles('u', sandbox(), environment({}, { 'o/app#web/.env': { KEY: "it's\ntwo" } }))
    expect(file('web/.env')).toBe('KEY="it\'s\\ntwo"\n')
    expect(statSync(join(repo, 'web/.env')).mode & 0o777).toBe(0o600)
    expect(git('status', '--porcelain')).toBe('')
  })
})

describe('shared variables of a running sandbox', () => {
  test('only changed ones are sent, a removed one empty, and never PATH', () => {
    expect(sharedVarChanges({ A: '1', B: '1', C: '1' }, { A: '1', B: '2', D: '1', PATH: '/x' }).env).toEqual({ B: '2', C: '', D: '1' })
  })
  test('one changed back is still sent', async () => {
    const row = (shared: Record<string, string>) => (state.row = { id: 's', setup: { ...state.marks }, tasks: [{ environment: environment(shared) }] })
    await noteSharedVars('s', { A: '1', B: '1' })
    row({ A: '1', B: '1' })
    expect(await liveSharedVars('s')).toEqual({})
    row({ A: '2', B: '1' })
    expect(await liveSharedVars('s')).toEqual({ A: '2' })
    row({ A: '1', B: '1' })
    expect(await liveSharedVars('s')).toEqual({ A: '1' })
  })
})

describe('the address Expo gives a phone', () => {
  const EXPO = 'EXPO_PACKAGER_PROXY_URL'
  const ours = 'https://s-8081.example.com'
  const row = (shared?: Record<string, string>) =>
    (state.row = { id: 's', setup: { ...state.marks }, tasks: [{ environment: shared ? environment(shared) : null }] })
  beforeEach(() => void (urls.public = true))

  test('is the sandbox’s public link, with an environment or without', async () => {
    row()
    expect(await liveSharedVars('s')).toEqual({ [EXPO]: ours })
    await noteSharedVars('s', { A: '1' })
    row({ A: '2' })
    expect(await liveSharedVars('s')).toEqual({ A: '2', [EXPO]: ours })
  })
  test('is the environment’s own when it has one, until that’s taken out', async () => {
    await noteSharedVars('s', { [EXPO]: 'https://mine' })
    row({ [EXPO]: 'https://mine' })
    expect(await liveSharedVars('s')).toEqual({})
    row({})
    expect(await liveSharedVars('s')).toEqual({ [EXPO]: ours })
  })
  test('isn’t set where previews are only on this computer', async () => {
    urls.public = false
    row()
    expect(await liveSharedVars('s')).toEqual({})
  })
})
