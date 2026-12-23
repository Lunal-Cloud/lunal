import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { WorkerJobs } from '@lunal/shared'
import { JobError } from './jobs.js'

/*
 * Docker, through its command line: that follows the user's own Docker setup
 * (contexts, rootless). Every container is labelled with the machine it was
 * made for, and only those are ever touched.
 */

interface DockerResult {
  code: number
  stdout: string
  stderr: string
}
export type RunDocker = (args: string[], options?: { env?: Record<string, string>; timeoutMs?: number }) => Promise<DockerResult>

/** Most kept of stdout and of stderr, each. */
const MAX_OUTPUT_BYTES = 1024 * 1024
const COMMAND_TIMEOUT_MS = 60_000
/** Room past a command's own limit, which `timeout` in the container keeps. */
const EXEC_MARGIN_MS = 10_000
const PULL_TIMEOUT_MS = 60 * 60_000
/** What `timeout` exits with when it ended the command. */
const TIMED_OUT = 124

const collect = () => {
  const chunks: Buffer[] = []
  let size = 0
  return {
    add: (chunk: Buffer) => {
      if (size < MAX_OUTPUT_BYTES) chunks.push(chunk.subarray(0, MAX_OUTPUT_BYTES - size))
      size += chunk.length
    },
    text: () =>
      Buffer.concat(chunks).toString('utf8') + (size > MAX_OUTPUT_BYTES ? `\n[output truncated at ${MAX_OUTPUT_BYTES} bytes]` : ''),
  }
}

/** Runs the docker command. Rejects when it can't be run at all, or runs past its time. */
export const dockerCommand =
  (bin = 'docker'): RunDocker =>
  (args, { env, timeoutMs = COMMAND_TIMEOUT_MS } = {}) =>
    new Promise((resolve, reject) => {
      const child = spawn(bin, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] })
      const [stdout, stderr] = [collect(), collect()]
      child.stdout.on('data', stdout.add)
      child.stderr.on('data', stderr.add)
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        child.kill('SIGKILL')
      }, timeoutMs)
      child.on('error', (error) => {
        clearTimeout(timer)
        reject(new JobError('unavailable', `Couldn't run Docker: ${error.message}`))
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        if (timedOut) return reject(new JobError('timeout', `docker ${args[0]} took too long.`))
        resolve({ code: code ?? 1, stdout: stdout.text(), stderr: stderr.text() })
      })
    })

/**
 * Variables the docker command reads itself, or that change how it runs (it
 * may be a wrapper script). They can't be handed over in its environment, as
 * the rest are.
 */
const STEERS_DOCKER = new RegExp(
  `^(${[
    ...['PATH', 'HOME', 'TMPDIR', 'DOCKER_.*', 'BUILDKIT_.*', 'CONTAINERS?_.*', 'LD_.*', 'GO[A-Z0-9_]*', 'SSL_CERT_.*', 'XDG_.*'],
    ...['(HTTPS?|ALL|NO|FTP)_PROXY', 'BASH.*', 'ENV', 'SHELLOPTS', 'PS4', 'IFS', 'NODE_.*', 'PYTHON.*', 'PERL.*', 'RUBY.*'],
  ].join('|')})$`,
  'i',
)

interface Inspected {
  status: string
  onIdle: 'stop' | 'remove'
}

export class Docker {
  constructor(
    private readonly run: RunDocker,
    /** A folder only this user can read, for variables Docker takes from a file. */
    private readonly dir: string,
    private readonly machineId: string,
    /** The Docker this machine was paired with (`engineId`). Empty: not checked. */
    private readonly engine = '',
  ) {}

  /** Tells one Docker's data from another's, or '' if it doesn't say. */
  async engineId() {
    const { code, stdout } = await this.run(['info', '--format', '{{.ID}}'])
    return code === 0 ? stdout.trim() : ''
  }

  /**
   * Another Docker (a different DOCKER_HOST, a data disk that isn't mounted)
   * doesn't have our containers, which isn't the same as them being gone:
   * core would delete their work once they're back.
   */
  private async checkEngine() {
    if (!this.engine) return
    const id = (await this.must(['info', '--format', '{{.ID}}'])).trim()
    if (id === this.engine) return
    throw new JobError(
      'unavailable',
      'This isn’t the Docker this machine was paired with, so its containers may be elsewhere. Start the worker with the same Docker (DOCKER_HOST or context). If you reinstalled Docker, run `lunal-cli worker remove`, then use Pair again in Lunal.',
    )
  }

  /** Runs a command that should work, and gives what it printed. */
  private async must(args: string[], options?: Parameters<RunDocker>[1]) {
    const { code, stdout, stderr } = await this.run(args, options)
    if (code !== 0) throw new JobError('unavailable', `Docker: ${stderr.trim().slice(-500) || `${args[0]} failed (exit ${code})`}`)
    return stdout
  }

  /**
   * Runs `args` with the container's variables. Values stay off the command
   * line, which every user of the machine can read: they go in through
   * docker's environment, or a private file for those that would steer it.
   */
  private async withEnv(env: Record<string, string>, use: (flags: string[], env: Record<string, string>) => Promise<DockerResult>) {
    const flags: string[] = []
    const passed: Record<string, string> = {}
    const filed: string[] = []
    for (const [name, value] of Object.entries(env)) {
      if (!STEERS_DOCKER.test(name)) {
        flags.push('-e', name)
        passed[name] = value
      } else if (/[\r\n]/.test(value)) {
        throw new JobError('invalid_request', `The variable ${name} can't have line breaks on your own machine.`)
      } else filed.push(`${name}=${value}\n`)
    }
    if (!filed.length) return use(flags, passed)
    const file = join(this.dir, `env-${randomUUID()}`)
    try {
      await writeFile(file, filed.join(''), { mode: 0o600, flag: 'wx' })
      return await use(['--env-file', file, ...flags], passed)
    } finally {
      await rm(file, { force: true })
    }
  }

  /** This machine's container of that name, or null. Docker failing is an error, never null. */
  async inspect(name: string): Promise<Inspected | null> {
    const format = '{{.State.Status}}\t{{index .Config.Labels "lunal.machine"}}\t{{index .Config.Labels "lunal.on-idle"}}'
    const { code, stdout, stderr } = await this.run(['container', 'inspect', '--format', format, name])
    if (code !== 0) {
      if (/no such container/i.test(stderr)) {
        await this.checkEngine()
        return null
      }
      throw new JobError('unavailable', `Docker: ${stderr.trim().slice(-500)}`)
    }
    const [status = '', machineId, onIdle] = stdout.trim().split('\t')
    return machineId === this.machineId ? { status, onIdle: onIdle === 'remove' ? 'remove' : 'stop' } : null
  }

  private async mustInspect(name: string) {
    const found = await this.inspect(name)
    if (!found) throw new JobError('not_found', `There's no container ${name} on this machine.`)
    return found
  }

  async state(name: string): Promise<WorkerJobs['state']['result']['state']> {
    const found = await this.inspect(name)
    if (!found || found.status === 'removing') return 'TERMINATED'
    return found.status === 'running' ? 'RUNNING' : 'STOPPED'
  }

  async create(spec: Omit<WorkerJobs['create']['params'], 'timeoutMs'>) {
    const name = `lunal-${spec.sandboxId}`
    const labels = {
      'lunal.worker': '1',
      'lunal.machine': this.machineId,
      'lunal.sandbox': spec.sandboxId,
      'lunal.on-idle': spec.onIdle,
    }
    const { code, stderr } = await this.withEnv(spec.env, (flags, env) =>
      this.run(
        [
          ...['run', '-d', '--init', '--pull', 'never', '--name', name],
          ...Object.entries(labels).flatMap(([key, value]) => ['--label', `${key}=${value}`]),
          ...['--cpus', String(spec.cpus), '--memory', `${spec.memoryGB}g`],
          ...flags,
          // Does nothing but stay up: core starts the daemon in it.
          ...['--entrypoint', 'sleep', spec.image, 'infinity'],
        ],
        { env },
      ),
    )
    if (code === 0) return name
    // Docker may have made it before failing to start it.
    await this.remove(name).catch(() => {})
    throw new JobError('unavailable', `Docker couldn't start the container: ${stderr.trim().slice(-500)}`)
  }

  /** Starts it unless it's running. */
  async start(name: string) {
    const { status } = await this.mustInspect(name)
    if (status !== 'running') await this.must([status === 'paused' ? 'unpause' : 'start', name])
  }

  async stop(name: string) {
    await this.must(['stop', name])
  }

  /** Removes it with its disk. Fine if it's already gone. */
  async remove(name: string) {
    if (await this.inspect(name)) await this.removeAny(name)
  }

  /** Removes a container whatever machine it was made for. Only for names from `list`. */
  async removeAny(name: string) {
    const { code, stderr } = await this.run(['rm', '-f', '-v', name])
    if (code !== 0 && !/no such container/i.test(stderr)) throw new JobError('unavailable', `Docker: ${stderr.trim().slice(-500)}`)
  }

  async exec(input: WorkerJobs['exec']['params']): Promise<WorkerJobs['exec']['result']> {
    await this.mustInspect(input.externalId)
    const seconds = Math.max(1, Math.ceil(input.timeoutMs / 1000))
    const started = Date.now()
    const { code, stdout, stderr } = await this.withEnv(input.env ?? {}, (flags, env) =>
      this.run(
        [
          ...['exec', ...(input.cwd ? ['-w', input.cwd] : []), ...flags, input.externalId],
          ...['timeout', '-k', '5', String(seconds), 'bash', '-lc', input.command],
        ],
        { env, timeoutMs: seconds * 1000 + EXEC_MARGIN_MS },
      ),
    )
    if (code === TIMED_OUT && Date.now() - started >= seconds * 1000) throw new JobError('timeout', 'The command took too long.')
    if (code !== 0 && /^(Error response from daemon|Cannot connect to the Docker daemon)/.test(stderr)) {
      throw new JobError('unavailable', `Docker: ${stderr.trim().slice(-500)}`)
    }
    return { exitCode: code, stdout, stderr }
  }

  /** Lunal's containers on this computer: this machine's, or with `everyMachine` any an earlier pairing left too. */
  async list({ everyMachine = false } = {}) {
    await this.checkEngine()
    const filters = ['--filter', 'label=lunal.worker=1', ...(everyMachine ? [] : ['--filter', `label=lunal.machine=${this.machineId}`])]
    const out = await this.must(['ps', '-a', ...filters, '--format', '{{.Label "lunal.sandbox"}}\t{{.Names}}\t{{.State}}'])
    return out
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [sandboxId = '', name = '', state] = line.split('\t')
        return { sandboxId, name, running: state === 'running' }
      })
  }

  /** The id of the image as it is here, or null. */
  async imageId(image: string) {
    const { code, stdout } = await this.run(['image', 'inspect', '--format', '{{.Id}}', image])
    return code === 0 ? stdout.trim() : null
  }

  async pull(image: string) {
    await this.must(['pull', '--quiet', image], { timeoutMs: PULL_TIMEOUT_MS })
  }

  /** Docker refuses while a container still uses it, which is as it should be. */
  async removeImage(id: string) {
    await this.run(['image', 'rm', id])
  }
}
