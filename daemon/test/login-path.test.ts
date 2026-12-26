import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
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
  vi.useFakeTimers()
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
    await withLoginPath()
    expect(probe).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(30_000)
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
  expect(spawn).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(30_000)
  await withLoginPath()
  expect(process.env.PATH?.split(delimiter)).toContain('/after')
})

test.each([0, 1])('a command exiting with %i can change a file sourced by a profile', async (code) => {
  vi.stubEnv('PATH', '/inherited')
  const spawn = vi
    .fn()
    .mockReturnValueOnce(processResult('\0/old\0/prefix\n'))
    .mockReturnValueOnce(processResult('', code))
    .mockReturnValueOnce(processResult('\0/current\0/prefix\n'))
  vi.stubGlobal('Bun', { spawn })
  await withLoginPath()
  await runCommand({ command: 'echo current > ~/.lunal/env', timeoutMs: 1000 })
  await withLoginPath()
  expect(process.env.PATH?.split(delimiter)).toContain('/current')
  expect(process.env.PATH?.split(delimiter)).not.toContain('/old')
  expect(spawn).toHaveBeenCalledTimes(3)
})

test('earlier callers wait for the current lookup if the profile changes during a read', async () => {
  vi.stubEnv('PATH', '/base')
  vi.stubEnv('PNPM_HOME', '/first')
  let finish!: () => void
  const latest = new ReadableStream({
    start(controller) {
      finish = () => {
        controller.enqueue(new TextEncoder().encode('\0/fresh\0/npm\n'))
        controller.close()
      }
    },
  })
  const spawn = vi
    .fn()
    .mockReturnValueOnce(processResult('\0/obsolete\0/npm\n'))
    .mockReturnValueOnce({ stdout: latest, exited: Promise.resolve(0) })
  vi.stubGlobal('Bun', { spawn })
  const settled = vi.fn()
  const first = withLoginPath().then(() => settled(process.env.PATH))
  vi.stubEnv('PNPM_HOME', '/second')
  const next = withLoginPath()
  await setImmediate()
  expect(settled).not.toHaveBeenCalled()
  finish()
  await Promise.all([first, next])
  expect(settled).toHaveBeenCalledWith(process.env.PATH)
  expect(process.env.PATH?.split(delimiter)).toContain('/fresh')
  expect(process.env.PATH?.split(delimiter)).toContain('/second')
  expect(spawn).toHaveBeenCalledTimes(2)
})

test('refreshes the shell after a command and only reuses npm for unchanged login settings', async () => {
  const home = mkdtempSync(join(tmpdir(), 'lunal-login-'))
  try {
    vi.stubEnv('HOME', home)
    vi.stubEnv('PATH', '/usr/bin:/bin')
    const profile = join(home, '.bash_profile')
    writeFileSync(profile, 'set -u\nsource "$HOME/extra"\nnpm() { echo probe >> "$HOME/calls"; echo "$NPM_CONFIG_PREFIX"; }\n')
    writeFileSync(join(home, 'extra'), 'export NPM_CONFIG_PREFIX="$HOME/one"\n')
    vi.stubGlobal('Bun', {
      spawn: (argv: string[], options: { env: NodeJS.ProcessEnv }) =>
        processResult(
          execFileSync('bash', ['--noprofile', '-c', argv[2]!], {
            env: { ...options.env, BASH_ENV: profile },
            encoding: 'utf8',
          }),
        ),
    })
    await withLoginPath()
    await runCommand({ command: 'true', timeoutMs: 1000 })
    await withLoginPath()
    expect(process.env.PATH?.split(delimiter)).toContain(join(home, 'one/bin'))
    expect(readFileSync(join(home, 'calls'), 'utf8')).toBe('probe\n')
    await runCommand({ command: 'echo \'export NPM_CONFIG_PREFIX="$HOME/two"\' > "$HOME/extra"', timeoutMs: 1000 })
    await withLoginPath()
    expect(process.env.PATH?.split(delimiter)).toContain(join(home, 'two/bin'))
    expect(process.env.PATH?.split(delimiter)).not.toContain(join(home, 'one/bin'))
    expect(readFileSync(join(home, 'calls'), 'utf8')).toBe('probe\nprobe\n')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
