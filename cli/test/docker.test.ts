import { chmod, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Docker, dockerCommand } from '../src/worker/docker.js'
import { FakeDocker } from './fake-docker.js'

let dir: string
let fake: FakeDocker
let docker: Docker
const spec = { sandboxId: 'a', image: 'img:latest', cpus: 2, memoryGB: 8, env: {}, onIdle: 'stop' as const }

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'lunal-docker-test-'))
  fake = new FakeDocker()
  docker = new Docker(fake.run, dir, 'm1')
})
afterEach(() => rm(dir, { recursive: true, force: true }))

test('a container gets its limits and labels, and nothing of the machine', async () => {
  await docker.create({ ...spec, env: { TOKEN: 'hush' } })
  const { args, env } = fake.of('run')[0]!
  const text = args.join(' ')
  for (const part of [
    '--init',
    '--name lunal-a',
    '--cpus 2',
    '--memory 8g',
    '--label lunal.worker=1',
    '--label lunal.machine=m1',
    '--label lunal.sandbox=a',
    '--label lunal.on-idle=stop',
    '-e TOKEN',
  ])
    expect(text).toContain(part)
  expect(args.slice(-2)).toEqual(['img:latest', 'infinity'])
  for (const never of ['--privileged', '-v', '--volume', '--mount', '--restart', '--network', 'docker.sock', 'hush'])
    expect(text).not.toContain(never)
  expect(env).toEqual({ TOKEN: 'hush' })
})

test('a variable that would steer Docker itself goes in by a private file, gone afterwards', async () => {
  let file = ''
  fake.before = async (args) => {
    if (args[0] !== 'run') return
    file = args[args.indexOf('--env-file') + 1]!
    expect(await readFile(file, 'utf8')).toBe('PATH=/x\nDOCKER_HOST=tcp://evil\nLD_PRELOAD=/x.so\n')
    expect((await stat(file)).mode & 0o777).toBe(0o600)
  }
  await docker.create({ ...spec, env: { PATH: '/x', DOCKER_HOST: 'tcp://evil', LD_PRELOAD: '/x.so', OK: 'two\nlines' } })
  expect(file).not.toBe('')
  expect(fake.of('run')[0]!.env).toEqual({ OK: 'two\nlines' })
  expect(await readdir(dir)).toEqual([])
  await expect(docker.create({ ...spec, sandboxId: 'b', env: { PATH: 'two\nlines' } })).rejects.toMatchObject({ code: 'invalid_request' })
})

test('only containers of this machine are touched', async () => {
  const other = fake.add('theirs', 'running', { 'lunal.machine': 'm2' })
  expect(await docker.state(other)).toBe('TERMINATED')
  await docker.remove(other)
  expect(fake.containers.has(other)).toBe(true)
  await expect(docker.exec({ externalId: other, command: 'ls', timeoutMs: 1000 })).rejects.toMatchObject({ code: 'not_found' })
  await expect(docker.start(other)).rejects.toMatchObject({ code: 'not_found' })
  expect(fake.of('exec')).toEqual([])
})

test('another Docker than the one it was paired with is never “gone”: its containers are elsewhere', async () => {
  docker = new Docker(fake.run, dir, 'm1', 'engine-1')
  expect(await docker.state('lunal-a')).toBe('TERMINATED')
  fake.engine = 'engine-2'
  await expect(docker.state('lunal-a')).rejects.toMatchObject({ code: 'unavailable', message: expect.stringMatching(/DOCKER_HOST/) })
  await expect(docker.list()).rejects.toMatchObject({ code: 'unavailable' })
  await expect(docker.remove('lunal-a')).rejects.toMatchObject({ code: 'unavailable' })
})

test.each([
  'BASH_ENV',
  'BASH_FUNC_docker',
  'ENV',
  'SHELLOPTS',
  'PS4',
  'CONTAINER_HOST',
  'NODE_OPTIONS',
  'PYTHONSTARTUP',
  'PERL5OPT',
  'IFS',
])('%s never reaches the docker command, which may be a script', async (name) => {
  await docker.create({ ...spec, env: { [name]: '$(touch /tmp/x)' } })
  const [run] = fake.of('run')
  expect(run!.env).toEqual({})
  expect(run!.args).toContain('--env-file')
})

test('Docker being down is never “gone”', async () => {
  const name = fake.add('a')
  fake.down = true
  await expect(docker.state(name)).rejects.toMatchObject({ code: 'unavailable' })
  await expect(docker.remove(name)).rejects.toMatchObject({ code: 'unavailable' })
})

test('says each container’s state', async () => {
  expect(await docker.state(fake.add('a', 'running'))).toBe('RUNNING')
  expect(await docker.state(fake.add('b', 'exited'))).toBe('STOPPED')
  expect(await docker.state(fake.add('c', 'created'))).toBe('STOPPED')
  expect(await docker.state('lunal-none')).toBe('TERMINATED')
})

test('runs a command in the container, with its time limit and variables', async () => {
  const name = fake.add('a')
  fake.exec = () => ({ code: 127, stdout: 'out', stderr: 'err' })
  const result = await docker.exec({ externalId: name, command: 'echo "$X"', cwd: '/work', env: { X: 'hush' }, timeoutMs: 1500 })
  expect(result).toEqual({ exitCode: 127, stdout: 'out', stderr: 'err' })
  const { args, env } = fake.of('exec')[0]!
  expect(args).toEqual(['exec', '-w', '/work', '-e', 'X', name, 'timeout', '-k', '5', '2', 'bash', '-lc', 'echo "$X"'])
  expect(env).toEqual({ X: 'hush' })
})

test('a container that won’t start isn’t left half made', async () => {
  fake.before = async (args) => {
    if (args[0] === 'run') fake.add('a', 'created')
  }
  const run = fake.run
  docker = new Docker(
    async (args, options) =>
      args[0] === 'run' ? (await run(args, options), { code: 125, stdout: '', stderr: 'no space left' }) : run(args, options),
    dir,
    'm1',
  )
  await expect(docker.create(spec)).rejects.toMatchObject({ code: 'unavailable', message: expect.stringContaining('no space left') })
  expect(fake.containers.size).toBe(0)
})

/** The real runner, on a script standing in for docker. */
const script = async (body: string) => {
  const file = join(dir, 'docker')
  await writeFile(file, `#!/bin/sh\n${body}\n`)
  await chmod(file, 0o755)
  return dockerCommand(file)
}

test('output past 1 MB is cut, not kept in memory', async () => {
  const run = await script('head -c 3000000 /dev/zero | tr "\\0" x; exit 3')
  const { code, stdout } = await run(['x'])
  expect(code).toBe(3)
  expect(stdout.length).toBeGreaterThan(1024 * 1024 - 1)
  expect(stdout.length).toBeLessThan(1024 * 1024 + 100)
  expect(stdout).toContain('[output truncated')
})

test('a command that hangs is ended', async () => {
  const run = await script('exec sleep 30')
  await expect(run(['x'], { timeoutMs: 100 })).rejects.toMatchObject({ code: 'timeout' })
})

test('without Docker installed, says so', async () => {
  await expect(dockerCommand(join(dir, 'nothing'))(['x'])).rejects.toMatchObject({ code: 'unavailable' })
})
