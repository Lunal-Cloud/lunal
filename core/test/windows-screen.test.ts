import { beforeEach, expect, test, vi } from 'vitest'

/* A Windows sandbox's desktop: its own screen as video where that runs, else its provider's viewer. */

const mocks = vi.hoisted(() => ({
  os: 'windows',
  exec: vi.fn(async (..._args: unknown[]) => ({ exitCode: 0, stdout: 'READY\n', stderr: '' })),
  prepare: vi.fn(async () => {}),
  end: vi.fn(async () => {}),
}))
vi.mock('../src/lib/prisma.ts', () => ({
  prisma: { task: { findFirst: async () => ({ sandbox: { id: 'winbox1', status: 'RUNNING', os: mocks.os } }) } },
}))
vi.mock('../src/services/task-service.ts', () => ({ taskSandbox: vi.fn() }))
vi.mock('../src/services/daemon-service.ts', () => ({
  BINARY: 'lunal-daemon',
  INSTALL_DIR: '$HOME/.lunal/bin',
  callSandbox: (...args: unknown[]) => mocks.exec(...args),
  prepareScreen: mocks.prepare,
}))
vi.mock('../src/services/sandbox-service.ts', () => ({
  getSandboxScreen: async () => 'https://provider.example/screen',
  endSandboxScreen: mocks.end,
}))
const { startDesktop, stopDesktop } = await import('../src/services/desktop-service.ts')
const { desktopAuthorization, DESKTOP_PORT } = await import('../src/services/desktop-access.ts')

const PROVIDERS = { url: 'https://provider.example/screen', hosted: true }
beforeEach(() => {
  mocks.os = 'windows'
  vi.clearAllMocks()
})

test('is streamed by Lunal, its password never in the command', async () => {
  const session = await startDesktop('u', 't', { video: true })
  expect(session).toEqual({ url: expect.stringMatching(new RegExp(`winbox1-${DESKTOP_PORT}-.+/_desktop/.+/$`)) })
  const { command, env } = mocks.exec.mock.calls[0]![3] as { command: string; env: Record<string, string> }
  expect(Object.values(env)).toEqual([desktopAuthorization('winbox1')])
  expect(command).not.toContain(desktopAuthorization('winbox1'))
  expect(command).toContain('"$HOME/.lunal/bin/lunal-daemon.exe"')
})

test('comes from its provider while Lunal’s can’t run, which is then made ready', async () => {
  mocks.exec.mockResolvedValueOnce({ exitCode: 0, stdout: 'WAIT\n', stderr: '' })
  await expect(startDesktop('u', 't', { video: true })).resolves.toEqual(PROVIDERS)
  mocks.exec.mockRejectedValueOnce(new Error('timed out'))
  await expect(startDesktop('u', 't', { video: true })).resolves.toEqual(PROVIDERS)
  expect(mocks.prepare).toHaveBeenCalledTimes(2)
})

test('comes from its provider for a phone or an older browser, and on macOS', async () => {
  await expect(startDesktop('u', 't')).resolves.toEqual(PROVIDERS)
  mocks.os = 'macos'
  await expect(startDesktop('u', 't', { video: true })).resolves.toEqual(PROVIDERS)
  expect(mocks.exec).not.toHaveBeenCalled()
})

test('disconnecting ends both', async () => {
  await stopDesktop('u', 't')
  expect(mocks.exec).toHaveBeenCalledOnce()
  expect(mocks.end).toHaveBeenCalledOnce()
})
