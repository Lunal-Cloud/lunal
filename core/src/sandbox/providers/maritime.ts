import { Maritime, MaritimeAPIError, MaritimeAuthError, MaritimeNotFoundError, MaritimeRateLimitError, type SandboxState as MaritimeState } from 'maritime-sdk'
import { MACHINE_SPECS, sizeOptions, type Credentials, type SandboxProvider, type SandboxState } from '../types.js'
import { statusToKind, truncateOutput, withProviderErrors } from '../util.js'
import { env } from '../../config/env.js'

/*
 * Maritime sandboxes: Linux machines billed per second while they run. They
 * pause when idle, keeping memory, processes and disk, and resume on the
 * next command. Saved snapshots are named. The daemon is installed at start.
 */

const ID = 'maritime'
/** Lunal's sandbox image (a public container image, which Maritime takes as `from`): the daemon's in it. */
const BASE = env.SANDBOX_IMAGE
/** Maritime's bounds on the idle timeout, in seconds. */
const IDLE_MIN_S = 60
const IDLE_MAX_S = 86_400

const classify = (error: unknown) => {
  if (error instanceof MaritimeAuthError) return 'auth'
  if (error instanceof MaritimeNotFoundError) return 'not_found'
  if (error instanceof MaritimeRateLimitError) return 'rate_limited'
  if (error instanceof MaritimeAPIError) return statusToKind(error.status)
  return undefined
}

const call = <T>(fn: () => Promise<T>) => withProviderErrors(ID, classify, fn)

const client = (credentials: Credentials) => new Maritime({ apiKey: credentials.apiKey })

const isGone = (error: unknown) => error instanceof MaritimeNotFoundError || (error instanceof MaritimeAPIError && error.status === 410)

const idleSeconds = (ms: number) => Math.min(IDLE_MAX_S, Math.max(IDLE_MIN_S, Math.ceil(ms / 1000)))

const toState = (state: MaritimeState): SandboxState => {
  switch (state) {
    case 'running':
      return 'RUNNING'
    case 'pausing':
    case 'paused':
    case 'resuming':
      return 'STOPPED'
    case 'ended':
      return 'TERMINATED'
    case 'error':
      return 'ERROR'
    default:
      return 'STARTING'
  }
}

export const maritimeProvider: SandboxProvider = {
  info: {
    id: ID,
    name: 'Maritime',
    description: 'Linux sandboxes billed per second that pause when idle, keeping memory and processes.',
    website: 'https://maritime.sh',
    keysUrl: 'https://maritime.sh/settings/api-keys',
    fields: [{ key: 'apiKey', label: 'API key', secret: true, required: true, placeholder: 'mk_…' }],
    primaryField: 'apiKey',
    templateLabel: 'Template or image',
    defaultTemplate: BASE,
    capabilities: { portsAtCreate: false, pauseWhenIdle: true, snapshots: true },
    sizes: sizeOptions(),
  },

  verify: (credentials) =>
    call(async () => {
      await client(credentials).sandboxes.list({ limit: 1 })
    }),

  create: (credentials, input) =>
    call(async () => {
      const spec = MACHINE_SPECS[input.size ?? 'small']
      const sandbox = await client(credentials).sandboxes.create({
        name: `lunal-${input.sandboxId.toLowerCase()}`,
        from: input.snapshot || input.template || BASE,
        ...(!input.snapshot && { vcpu: spec.cpus, memoryMib: spec.memoryGB * 1024 }),
        env: input.env,
        metadata: input.labels,
        idleTimeoutSeconds: idleSeconds(input.timeoutMs),
        onIdle: input.pauseWhenIdle ? 'pause' : 'kill',
      })
      return { externalId: sandbox.id, state: 'RUNNING' as const }
    }),

  getState: (credentials, externalId) =>
    call(async () => {
      try {
        return toState((await (await client(credentials).sandboxes.get(externalId)).refresh()).state)
      } catch (error) {
        if (isGone(error)) return 'TERMINATED'
        throw error
      }
    }),

  // Running a command resumes a paused sandbox.
  exec: (credentials, externalId, input) =>
    call(async () => {
      const sandbox = await client(credentials).sandboxes.get(externalId)
      const result = await sandbox.run(['/bin/sh', '-c', input.command], {
        cwd: input.cwd,
        env: input.env,
        timeoutSeconds: Math.ceil(input.timeoutMs / 1000),
      })
      return { exitCode: result.exitCode ?? -1, stdout: truncateOutput(result.stdout), stderr: truncateOutput(result.stderr) }
    }),

  keepAwake: (credentials, externalId, timeoutMs) =>
    call(async () => {
      const sandbox = await client(credentials).sandboxes.get(externalId)
      await sandbox.update({ idleTimeoutSeconds: idleSeconds(timeoutMs) })
      const { state } = await sandbox.refresh()
      if (state === 'paused' || state === 'pausing') await sandbox.run('true', { timeoutSeconds: 60 })
    }),

  snapshot: (credentials, externalId, name) =>
    call(async () => (await (await client(credentials).sandboxes.get(externalId)).save(name)).name),

  deleteSnapshot: (credentials, snapshotId) =>
    call(async () => {
      try {
        await client(credentials).snapshots.delete(snapshotId)
      } catch (error) {
        if (!isGone(error)) throw error
      }
    }),

  destroy: (credentials, externalId) =>
    call(async () => {
      try {
        await (await client(credentials).sandboxes.get(externalId)).kill()
      } catch (error) {
        if (!isGone(error)) throw error
      }
    }),
}
