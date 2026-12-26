import type { Credentials, SandboxProvider, SandboxState } from '../types.js'
import { classifyHttp, ProviderHttpError, restClient, shellScript, waitFor } from '../rest.js'
import { truncateOutput, withProviderErrors } from '../util.js'

/*
 * Agent37: persistent Linux instances that sleep after an idle spell (no
 * commands, no traffic), keeping their disk, and wake on the next command.
 * Lifecycle calls go to api.agent37.com; commands to sandbox.agent37.app.
 * REST, no SDK in Node. Sized by Agent37's default shape. The daemon is
 * installed at start.
 */

const ID = 'agent37'
const LIFECYCLE = 'https://api.agent37.com/v1'
const EXEC = 'https://sandbox.agent37.app/v1'
const TEMPLATE = 'agent37-base'
/** Agent37's bounds on the idle timeout, in seconds. */
const IDLE_MIN_S = 300
const IDLE_MAX_S = 259_200
/** Node's fetch gives up on a silent response after 300 s; stay under it. */
const EXEC_MAX_MS = 290_000

type PublicPort = { port: number; url: string }
type Instance = { id: string; status: string; public_ports?: PublicPort[] }
type ExecReply = { exit_code: number; stdout: string; stderr: string }

const call = <T>(fn: () => Promise<T>) => withProviderErrors(ID, classifyHttp, fn)

const lifecycle = (credentials: Credentials) => restClient(LIFECYCLE, { Authorization: `Bearer ${credentials.apiKey}` })
const exec = (credentials: Credentials) => restClient(EXEC, { 'X-Agent37-Key': credentials.apiKey! })

const isGone = (error: unknown) => error instanceof ProviderHttpError && (error.status === 404 || error.status === 410)

const idleSeconds = (ms: number) => Math.min(IDLE_MAX_S, Math.max(IDLE_MIN_S, Math.ceil(ms / 1000)))

const toState = (status: string): SandboxState => {
  switch (status) {
    case 'running':
      return 'RUNNING'
    case 'stopping':
    case 'stopped':
    case 'sleeping':
    case 'waking':
      return 'STOPPED'
    case 'deleting':
    case 'deleted':
      return 'TERMINATED'
    case 'failed':
      return 'ERROR'
    default:
      return 'STARTING'
  }
}

const getInstance = (credentials: Credentials, id: string) =>
  lifecycle(credentials)<Instance>('GET', `/instances/${encodeURIComponent(id)}`)

/** A stopped instance needs an explicit start; a sleeping one wakes on a command. */
const ensureUp = async (credentials: Credentials, id: string) => {
  const { status } = await getInstance(credentials, id)
  if (status === 'stopped' || status === 'stopping') {
    await lifecycle(credentials)('POST', `/instances/${encodeURIComponent(id)}/start`, { body: {} })
    await waitFor(async () => (await getInstance(credentials, id)).status === 'running', 180_000, 2_000)
  }
}

const runCommand = (credentials: Credentials, id: string, command: string, timeoutMs: number) =>
  exec(credentials)<ExecReply>('POST', `/instances/${encodeURIComponent(id)}/exec`, {
    body: { command },
    timeoutMs: Math.min(EXEC_MAX_MS, timeoutMs + 10_000),
  })

export const agent37Provider: SandboxProvider = {
  info: {
    id: ID,
    name: 'Agent37',
    description: 'Persistent Linux instances that sleep when idle, keeping their disk, and wake on the next command.',
    website: 'https://www.agent37.com',
    keysUrl: 'https://www.agent37.com/dashboard/cloud/api-keys',
    fields: [{ key: 'apiKey', label: 'API key', secret: true, required: true, placeholder: 'sk_live_…' }],
    primaryField: 'apiKey',
    templateLabel: 'Template',
    defaultTemplate: TEMPLATE,
    capabilities: { portsAtCreate: false, pauseWhenIdle: true, snapshots: false },
    // Agent37's default shape (2 vCPU, 4 GB).
    sizes: [],
  },

  verify: (credentials) =>
    call(async () => {
      await lifecycle(credentials)('GET', '/instances')
    }),

  create: (credentials, input) =>
    call(async () => {
      const created = await lifecycle(credentials)<Instance>('POST', '/instances', {
        body: {
          name: `lunal-${input.sandboxId.toLowerCase()}`,
          template: input.template || TEMPLATE,
          env: input.env,
          metadata: input.labels,
          auto_sleep: Boolean(input.pauseWhenIdle),
          idle_timeout_seconds: idleSeconds(input.timeoutMs),
        },
        timeoutMs: 300_000,
      })
      return { externalId: created.id, state: toState(created.status) }
    }),

  getState: (credentials, externalId) =>
    call(async () => {
      try {
        return toState((await getInstance(credentials, externalId)).status)
      } catch (error) {
        if (isGone(error)) return 'TERMINATED'
        throw error
      }
    }),

  exec: (credentials, externalId, input) =>
    call(async () => {
      await ensureUp(credentials, externalId)
      const result = await runCommand(credentials, externalId, shellScript(input), input.timeoutMs)
      return { exitCode: result.exit_code, stdout: truncateOutput(result.stdout ?? ''), stderr: truncateOutput(result.stderr ?? '') }
    }),

  getBrowserUrl: (credentials, externalId, port) =>
    call(async () => {
      const find = async () => (await getInstance(credentials, externalId)).public_ports?.find((open) => open.port === port)
      const open =
        (await find()) ??
        (await lifecycle(credentials)<PublicPort>('POST', `/instances/${encodeURIComponent(externalId)}/public-ports`, {
          body: { port, label: 'Lunal' },
        }))
      return { url: open.url }
    }),

  // Idle means no commands or traffic, so a no-op command keeps it up and wakes it.
  keepAwake: (credentials, externalId) =>
    call(async () => {
      await ensureUp(credentials, externalId)
      await runCommand(credentials, externalId, 'true', 60_000)
    }),

  destroy: (credentials, externalId) =>
    call(async () => {
      try {
        await lifecycle(credentials)('DELETE', `/instances/${encodeURIComponent(externalId)}`)
      } catch (error) {
        if (!isGone(error)) throw error
      }
    }),
}
