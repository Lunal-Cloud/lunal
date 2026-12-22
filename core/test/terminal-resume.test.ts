import { beforeEach, expect, test, vi } from 'vitest'
import type { Environment, Sandbox } from '../src/generated/prisma/client.ts'

const mocks = vi.hoisted(() => ({ call: vi.fn(async (..._args: unknown[]) => ({})), saved: [] as unknown[] }))
vi.mock('../src/lib/prisma.ts', () => ({ prisma: { task: { findUnique: async () => ({ savedTerminals: mocks.saved }), update: async () => ({}) } } }))
vi.mock('../src/services/daemon-service.ts', () => ({ callSandbox: mocks.call }))
vi.mock('../src/services/daemon-gateway.ts', () => ({ callDaemon: vi.fn(), daemonStatus: vi.fn() }))
vi.mock('../src/services/snapshot-service.ts', () => ({ INSTALL_MARKER: '/tmp/installing' }))
vi.mock('../src/services/repo-service.ts', () => ({ sandboxRepos: () => [] }))
vi.mock('../src/services/environment-service.ts', () => ({ environmentRepoScripts: () => ({}), environmentVars: () => ({ A: '1' }), splitRepoFolderKey: vi.fn() }))
vi.mock('../src/services/sandbox-vars.ts', () => ({ liveSharedVars: async () => ({ A: 'old', EXPO_PACKAGER_PROXY_URL: 'https://link' }) }))

const { reopenTerminals, runStartScripts } = await import('../src/services/terminal-resume.ts')
const sandbox = { id: 's', repoPath: '/work' } as Sandbox
const opened = () => mocks.call.mock.calls.filter(([, , method]) => method === 'terminal.open').map(([, , , params]) => params)
beforeEach(() => vi.clearAllMocks())

test('a start script’s terminal has Lunal’s variables, and the environment’s as they are now', async () => {
  await runStartScripts('u', 't', sandbox, { startScript: 'pnpm dev' } as Environment)
  expect(opened()).toEqual([expect.objectContaining({ run: 'pnpm dev', env: { A: '1', EXPO_PACKAGER_PROXY_URL: 'https://link' } })])
})

test('so does a terminal brought back in a new sandbox', async () => {
  mocks.saved = [{ id: 'one', cwd: '/work', command: 'npx expo start', history: '' }]
  await reopenTerminals('u', 't', sandbox)
  expect(opened()).toEqual([expect.objectContaining({ id: 'one', env: expect.objectContaining({ EXPO_PACKAGER_PROXY_URL: 'https://link' }) })])
})
