import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { runCommand } from '../src/exec.ts'
import { withLoginPath } from '../src/login-path.ts'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const processResult = (stdout: string, code = 0) => ({
  stdout: new Response(stdout).body,
  stderr: new Response('').body,
  exited: Promise.resolve(code),
})

test('commands start in a login shell with their own working directory and environment', async () => {
  const spawn = vi.fn().mockImplementation(() => processResult('done'))
  vi.stubGlobal('Bun', { spawn })
  await runCommand({ command: 'my_tool', cwd: '/repo', env: { MY_INPUT: 'one' }, timeoutMs: 1000 })
  expect(spawn).toHaveBeenCalledOnce()
  expect(spawn).toHaveBeenCalledWith(
    ['bash', '-lc', 'my_tool'],
    expect.objectContaining({ cwd: '/repo', env: expect.objectContaining({ MY_INPUT: 'one' }) }),
  )
})

test('agent starts share a PATH probe, retry failures and drop stale profile and npm entries', async () => {
  const home = mkdtempSync(join(tmpdir(), 'lunal-profile-'))
  try {
    vi.stubEnv('HOME', home)
    vi.stubEnv('PATH', '/original')
    const probe = vi
      .fn()
      .mockReturnValueOnce(processResult('failure', 1))
      .mockReturnValueOnce(processResult('banner\n\0/first\0/old\n'))
      .mockReturnValueOnce(processResult('banner\n\0/first\0/new\n'))
      .mockReturnValueOnce(processResult('banner\n\0/second\0/new\n'))
    vi.stubGlobal('Bun', { spawn: probe })
    await withLoginPath()
    expect(process.env.PATH).toBe('/original')
    await Promise.all([withLoginPath(), withLoginPath()])
    await withLoginPath()
    expect(probe).toHaveBeenCalledTimes(2)
    expect(process.env.PATH?.split(delimiter)).toContain('/old/bin')
    writeFileSync(join(home, '.npmrc'), 'prefix=/new\n')
    await withLoginPath()
    expect(process.env.PATH?.split(delimiter)).toContain('/new/bin')
    expect(process.env.PATH?.split(delimiter)).not.toContain('/old/bin')
    writeFileSync(join(home, '.bash_profile'), 'export PATH=/second\n')
    await withLoginPath()
    expect(process.env.PATH?.split(delimiter)).toContain('/second')
    expect(process.env.PATH?.split(delimiter)).not.toContain('/first')
    expect(process.env.PATH?.split(delimiter)).toContain('/original')
    expect(probe).toHaveBeenCalledTimes(4)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test.each(['bash', 'nvm'])('editing the %s startup configuration refreshes the agent PATH', async (kind) => {
  const home = mkdtempSync(join(tmpdir(), 'lunal-bash-env-'))
  try {
    vi.stubEnv('HOME', home)
    const nvm = join(home, 'versions')
    mkdirSync(join(nvm, 'alias'), { recursive: true })
    vi.stubEnv('NVM_DIR', nvm)
    const file = kind === 'nvm' ? join(nvm, 'alias/default') : join(home, 'startup')
    if (kind === 'bash') vi.stubEnv('BASH_ENV', file)
    vi.stubEnv('PATH', '/original')
    const probe = vi.fn().mockReturnValueOnce(processResult('\0/first\0/npm\n')).mockReturnValueOnce(processResult('\0/changed\0/npm\n'))
    vi.stubGlobal('Bun', { spawn: probe })
    writeFileSync(file, kind === 'bash' ? 'export PATH=/first\n' : 'v20\n')
    await withLoginPath()
    await withLoginPath()
    expect(probe).toHaveBeenCalledTimes(1)
    writeFileSync(file, kind === 'bash' ? 'export PATH=/changed\n' : 'v22.1\n')
    await withLoginPath()
    expect(process.env.PATH?.split(delimiter)).toContain('/changed')
    expect(process.env.PATH?.split(delimiter)).not.toContain('/first')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

test('a background process holding stdout cannot stall the shared PATH lookup', async () => {
  vi.useFakeTimers()
  vi.stubEnv('PATH', '/before')
  const cancel = vi.fn()
  const kill = vi.fn()
  const spawn = vi
    .fn()
    .mockReturnValueOnce({ stdout: new ReadableStream({ cancel }), exited: Promise.resolve(0), kill })
    .mockReturnValueOnce(processResult('\0/after\0/npm\n'))
  vi.stubGlobal('Bun', { spawn })
  const pending = withLoginPath()
  await vi.advanceTimersByTimeAsync(10_001)
  expect(cancel).toHaveBeenCalled()
  await pending
  expect(process.env.PATH).toBe('/before')
  await withLoginPath()
  expect(process.env.PATH?.split(delimiter)).toContain('/after')
})
