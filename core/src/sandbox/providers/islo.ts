import { MACHINE_SPECS, sizeOptions, type Credentials, type SandboxProvider, type SandboxState } from '../types.js'
import { classifyHttp, ProviderHttpError, restClient } from '../rest.js'
import { truncateOutput, withProviderErrors } from '../util.js'
import { env } from '../../config/env.js'

/*
 * Islo: persistent agent sandboxes (microVMs) that pause after an idle spell,
 * keeping their disk, and resume on the next command. Addressed by name.
 * Commands start asynchronously and are polled for their result. REST, no
 * SDK in Node. The daemon is installed at start.
 */

const ID = 'islo'
const COMPUTE = 'https://ca.compute.islo.dev'
const API_VERSION = '2026-09-15'
const DISK_GB = 20
const POLL_MS = 1_000

type SandboxReply = { name: string; status: string }
type ExecResult = { status: string; exit_code: number | null; stdout: string; stderr: string }

const call = <T>(fn: () => Promise<T>) => withProviderErrors(ID, classifyHttp, fn)

const api = (credentials: Credentials) =>
  restClient(COMPUTE, { Authorization: `Bearer ${credentials.apiKey}`, 'X-Islo-Api-Version': API_VERSION })

const path = (name: string) => `/sandboxes/${encodeURIComponent(name)}`

const isGone = (error: unknown) => error instanceof ProviderHttpError && (error.status === 404 || error.status === 410)

const toState = (status: string): SandboxState => {
  switch (status) {
    case 'running':
      return 'RUNNING'
    case 'paused':
    case 'pausing':
    case 'stopped':
    case 'stopping':
      return 'STOPPED'
    case 'deleted':
      return 'TERMINATED'
    case 'failed':
    case 'error':
      return 'ERROR'
    default:
      return 'STARTING'
  }
}

/** Starts a command and polls until it finishes. A paused sandbox resumes on it. */
const run = async (credentials: Credentials, name: string, command: string, options: { cwd?: string; env?: Record<string, string>; timeoutMs: number }) => {
  const request = api(credentials)
  const started = await request<{ exec_id: string }>('POST', `${path(name)}/exec`, {
    body: { command: ['/bin/sh', '-c', command], env: options.env, workdir: options.cwd, timeout_secs: Math.ceil(options.timeoutMs / 1000) },
  })
  const deadline = Date.now() + options.timeoutMs
  for (;;) {
    const result = await request<ExecResult>('GET', `${path(name)}/exec/${encodeURIComponent(started.exec_id)}`)
    if (result.exit_code !== null && result.exit_code !== undefined) return result
    if (result.status !== 'running' && result.status !== 'pending' && result.status !== 'starting') return { ...result, exit_code: -1 }
    if (Date.now() > deadline) throw Object.assign(new Error('The command ran out of time.'), { name: 'TimeoutError' })
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
  }
}

export const isloProvider: SandboxProvider = {
  info: {
    id: ID,
    name: 'Islo',
    description: 'Persistent agent sandboxes that pause when idle, keeping their disk, and resume on the next command.',
    website: 'https://islo.dev',
    keysUrl: 'https://docs.islo.dev/cli/api-keys',
    fields: [{ key: 'apiKey', label: 'API key', secret: true, required: true, placeholder: 'islo_key_…' }],
    primaryField: 'apiKey',
    templateLabel: 'Image',
    defaultTemplate: env.SANDBOX_IMAGE,
    capabilities: { portsAtCreate: false, pauseWhenIdle: true, snapshots: false },
    sizes: sizeOptions(),
  },

  verify: (credentials) =>
    call(async () => {
      await api(credentials)('GET', '/sandboxes', { query: { limit: '1' } })
    }),

  create: (credentials, input) =>
    call(async () => {
      const spec = MACHINE_SPECS[input.size ?? 'small']
      const created = await api(credentials)<SandboxReply>('POST', '/sandboxes', {
        body: {
          name: `lunal-${input.sandboxId.toLowerCase()}`,
          // Lunal's sandbox image by default: the daemon's in it.
          image: input.template || env.SANDBOX_IMAGE,
          vcpus: spec.cpus,
          memory_mb: spec.memoryGB * 1024,
          disk_gb: DISK_GB,
          env: input.env,
          internet_enabled: true,
          // Set once at create; Islo can't change it later.
          lifecycle: input.pauseWhenIdle
            ? { pause_after_idle: Math.ceil(input.timeoutMs / 1000), auto_resume: 'on_activity' }
            : null,
        },
        timeoutMs: 180_000,
      })
      return { externalId: created.name, state: toState(created.status) }
    }),

  getState: (credentials, externalId) =>
    call(async () => {
      try {
        return toState((await api(credentials)<SandboxReply>('GET', path(externalId))).status)
      } catch (error) {
        if (isGone(error)) return 'TERMINATED'
        throw error
      }
    }),

  exec: (credentials, externalId, input) =>
    call(async () => {
      const result = await run(credentials, externalId, input.command, input)
      return { exitCode: result.exit_code ?? -1, stdout: truncateOutput(result.stdout ?? ''), stderr: truncateOutput(result.stderr ?? '') }
    }),

  // Idle means no commands, so a no-op one keeps it up and resumes it if paused.
  keepAwake: (credentials, externalId) =>
    call(async () => {
      await run(credentials, externalId, 'true', { timeoutMs: 120_000 })
    }),

  destroy: (credentials, externalId) =>
    call(async () => {
      try {
        await api(credentials)('DELETE', path(externalId))
      } catch (error) {
        if (!isGone(error)) throw error
      }
    }),
}
