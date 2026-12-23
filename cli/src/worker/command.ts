import { spawn } from 'node:child_process'
import { readdir, rm } from 'node:fs/promises'
import { availableParallelism, homedir, hostname, totalmem, userInfo } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { parseArgs } from 'node:util'
import { checkBox, factsOf } from './checks.js'
import { makeDir, readConfig, VERSION, workerDir, writeConfig, type WorkerConfig } from './config.js'
import { Connection } from './connection.js'
import { Deadlines } from './deadlines.js'
import { Docker, dockerCommand, type RunDocker } from './docker.js'
import { askWorker, takeLock } from './lock.js'
import { Runner } from './runner.js'
import { prepareService, removeService, startService, TURNED_AWAY } from './service.js'

/*
 * `lunal-cli worker`: runs your Lunal tasks on a Linux machine you own, each
 * in its own Docker container. It only makes outgoing connections, and Lunal
 * can only ask it for the container jobs in jobs.ts.
 */

/** The machine this runs on, as far as the worker needs it. */
export interface Box {
  home: string
  user: string
  env: Record<string, string | undefined>
  platform: string
  arch: string
  hostname: string
  cpus: number
  memoryBytes: number
  docker: RunDocker
  run(command: string, args: string[]): Promise<{ code: number; stdout: string; stderr: string }>
  /** Asks in the terminal. Null when there's none. */
  ask: ((question: string) => Promise<string>) | null
  say(text: string): void
}

const USAGE = `Usage: lunal-cli worker <command>

Runs your Lunal tasks on this Linux machine, each in its own Docker container.

Commands:
  connect <code> --url <url>   Pair this machine and run tasks on it (copy this from Settings → Sandboxes)
  start                        Run tasks again on a paired machine
  status                       Show what it's paired with and its containers
  remove                       Delete the containers and unpair this machine

Options:
  --service   With connect or start: keep it running in the background (systemd)
  --yes       With remove: don't ask first`

const TICK_MS = 30_000
const REQUEST_TIMEOUT_MS = 20_000

const thisBox = (): Box => ({
  home: homedir(),
  user: userInfo().username,
  env: process.env,
  platform: process.platform,
  arch: process.arch,
  hostname: hostname(),
  cpus: availableParallelism(),
  memoryBytes: totalmem(),
  docker: dockerCommand(),
  run: (command, args) =>
    new Promise((resolve) => {
      const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] })
      let [stdout, stderr] = ['', '']
      child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()))
      child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()))
      child.on('error', (error) => resolve({ code: 127, stdout, stderr: error.message }))
      child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }))
    }),
  ask: process.stdin.isTTY
    ? async (question) => {
        const prompt = createInterface({ input: process.stdin, output: process.stderr })
        try {
          return await prompt.question(question)
        } finally {
          prompt.close()
        }
      }
    : null,
  say: (text) => void process.stderr.write(`${text}\n`),
})

/** Runs `lunal-cli worker …` and gives the exit code. */
export const workerCommand = async (argv: string[], box: Box = thisBox()): Promise<number> => {
  const usageError = (problem: string) => {
    box.say(`${problem}\n\n${USAGE}`)
    return 1
  }
  let parsed
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        url: { type: 'string' },
        service: { type: 'boolean', default: false },
        yes: { type: 'boolean', short: 'y', default: false },
        help: { type: 'boolean', short: 'h' },
      },
    })
  } catch (error) {
    return usageError((error as Error).message)
  }
  const { values, positionals } = parsed
  const [command, code] = positionals
  if (values.help) {
    box.say(USAGE)
    return 0
  }
  try {
    switch (command) {
      case 'connect': {
        const url = coreUrl(values.url)
        if (!code || !url) return usageError('Copy the whole command from Settings → Sandboxes in Lunal: it has a code and a --url.')
        return await connect(box, code, url, values.service)
      }
      case 'start':
        return await start(box, values.service)
      case 'status':
        return await status(box)
      case 'remove':
        return await remove(box, values.yes)
      default:
        return usageError(command ? `There’s no "${command}" command.` : 'Which command?')
    }
  } catch (error) {
    box.say(error instanceof Error ? error.message : String(error))
    return 1
  }
}

const coreUrl = (text: string | undefined) => {
  if (!text || !URL.canParse(text)) return null
  return /^https?:$/.test(new URL(text).protocol) ? text.replace(/\/+$/, '') : null
}

const request = async (url: string, init: RequestInit = {}) => {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
  } catch (error) {
    const { cause, message } = error as Error
    throw new Error(`Couldn’t reach Lunal at ${new URL(url).origin}: ${cause instanceof Error ? cause.message : message}`)
  }
}

/** Whether core still takes this machine's login. Throws when it can't tell. */
const isPaired = async ({ url, token }: WorkerConfig) => {
  const { status } = await request(`${url}/worker/check`, { headers: { authorization: `Bearer ${token}` } })
  if (status === 204) return true
  if (status === 401) return false
  throw new Error(`Lunal at ${new URL(url).origin} didn’t say whether this machine is still paired (HTTP ${status}). Try again.`)
}

const pair = async (box: Box, url: string, code: string) => {
  const response = await request(`${url}/worker/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, machine: factsOf(box), version: VERSION }),
  })
  const body = (await response.json().catch(() => null)) as {
    data?: { machineId?: unknown; token?: unknown; name?: unknown }
    error?: { message?: string }
  } | null
  const { machineId, token, name } = body?.data ?? {}
  if (!response.ok || typeof machineId !== 'string' || typeof token !== 'string') {
    throw new Error(body?.error?.message ?? `Lunal didn’t pair this machine (HTTP ${response.status}).`)
  }
  return { machineId, token, name: String(name) }
}

/** Runs `use` as this machine's only worker. `stop` in it is what ends it from outside. */
const asOnlyWorker = async (box: Box, dir: string, use: (worker: { status(): string; stop(): void }) => Promise<number>) => {
  await makeDir(dir)
  const worker = { status: () => 'starting', stop: () => {} }
  const release = await takeLock(dir, { status: () => worker.status(), stop: () => worker.stop() })
  if (!release) {
    box.say('A worker is already running on this machine. See it with `lunal-cli worker status`.')
    return 1
  }
  try {
    return await use(worker)
  } finally {
    await release()
  }
}

const connect = async (box: Box, code: string, url: string, service: boolean) => {
  await checkBox(box)
  const dir = workerDir(box.home)
  const result = await asOnlyWorker(box, dir, async (worker) => {
    const saved = await readConfig(dir)
    if (
      saved &&
      (await isPaired(saved).catch((error: Error) => {
        throw new Error(
          `${error.message}\nThis machine is paired with it. To pair it with another Lunal, run \`lunal-cli worker remove\` first.`,
        )
      }))
    ) {
      box.say(
        `This machine is already paired with ${saved.url}, so the code wasn’t used.\n` +
          'Run it with `lunal-cli worker start`, or unpair it with `lunal-cli worker remove`.',
      )
      return 1
    }
    if (service) await prepareService(box, dir)
    const dockerId = await new Docker(box.docker, dir, '').engineId()
    const { name, ...login } = await pair(box, url, code)
    const config = { url, ...login, dockerId }
    await writeConfig(dir, config)
    box.say(`Paired as “${name}”.`)
    return service ? 0 : work(box, dir, config, worker)
  })
  // Once the lock is free: the service takes it.
  if (service && result === 0) await startService(box, dir)
  return result
}

const start = async (box: Box, service: boolean) => {
  const dir = workerDir(box.home)
  const config = await readConfig(dir)
  if (!config) {
    box.say('This machine isn’t paired. Add it from Settings → Sandboxes in Lunal.')
    return TURNED_AWAY
  }
  if (!service) return asOnlyWorker(box, dir, (worker) => work(box, dir, config, worker))
  const result = await asOnlyWorker(box, dir, async () => {
    await prepareService(box, dir)
    return 0
  })
  if (result === 0) await startService(box, dir)
  return result
}

/** Runs tasks until stopped (0) or turned away by core (3). */
const work = async (box: Box, dir: string, config: WorkerConfig, worker: { status(): string; stop(): void }) => {
  // Variables of a container that was starting when the last worker was killed.
  for (const name of await readdir(dir)) if (name.startsWith('env-')) await rm(join(dir, name), { force: true })

  const docker = new Docker(box.docker, dir, config.machineId, config.dockerId)
  const runner = new Runner(docker, new Deadlines(join(dir, 'deadlines.json')), Date.now, box.say)
  const connection = new Connection({
    url: config.url,
    token: config.token,
    facts: factsOf(box),
    runner,
    listContainers: async () => (await docker.list()).map(({ sandboxId }) => sandboxId),
    log: box.say,
  })
  const stop = () => connection.stop()
  worker.status = () => (connection.connected ? 'connected' : 'connecting')
  worker.stop = stop
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  const ticks = setInterval(() => void runner.tick(), TICK_MS)
  try {
    const code = await connection.run()
    if (code !== null) return TURNED_AWAY
    box.say('Stopped. Containers that were running still are; start the worker again to manage them.')
    return 0
  } finally {
    clearInterval(ticks)
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
  }
}

const showContainers = (box: Box, containers: { name: string; running: boolean }[]) => {
  for (const { name, running } of containers) box.say(`  ${name}  ${running ? 'running' : 'stopped'}`)
}

const status = async (box: Box) => {
  const dir = workerDir(box.home)
  const config = await readConfig(dir)
  if (!config) {
    box.say('This machine isn’t paired. Add it from Settings → Sandboxes in Lunal.')
    return 1
  }
  const state = await askWorker(dir, 'status')
  box.say(`Paired with ${config.url}`)
  box.say(`Worker: ${state === null ? 'not running (start it with `lunal-cli worker start`)' : state}`)
  const containers = await new Docker(box.docker, dir, config.machineId, config.dockerId).list()
  box.say(containers.length ? 'Containers:' : 'No containers.')
  showContainers(box, containers)
  return 0
}

const remove = async (box: Box, yes: boolean) => {
  const dir = workerDir(box.home)
  const docker = new Docker(box.docker, dir, '')
  const list = () => docker.list({ everyMachine: true })
  const containers = await list()
  if (containers.length) {
    box.say('This deletes these containers, with any work in them that isn’t pushed:')
    showContainers(box, containers)
  } else box.say('There are no Lunal containers on this machine.')
  if (!yes) {
    if (!box.ask) {
      box.say('Nothing was deleted. Run it with --yes to go ahead.')
      return 1
    }
    if (!/^y(es)?$/i.test((await box.ask('Delete them and unpair this machine? (y/N) ')).trim())) {
      box.say('Nothing was deleted.')
      return 1
    }
  }
  await removeService(box)
  await askWorker(dir, 'stop')
  // Again: the worker may have made one since.
  for (const { name } of await list()) await docker.removeAny(name)
  await rm(dir, { recursive: true, force: true })
  box.say('Done. If the machine is still in Lunal’s Settings → Sandboxes, remove it there too.')
  return 0
}
