import { beamOpts, Image, Sandbox } from '@beamcloud/beam-js'
import beamClient from '@beamcloud/beam-js/lib/client'
import { MACHINE_SPECS, sizeOptions, type Credentials, type SandboxProvider } from '../types.js'
import { classifyHttp, ProviderHttpError, restClient } from '../rest.js'
import { truncateOutput, withProviderErrors } from '../util.js'
import { env } from '../../config/env.js'

/*
 * Beam sandboxes: containers with a keep-warm timer, after which they end.
 * Snapshots capture memory and disk. Beam's SDK keeps one global login (its
 * HTTP client even caches the first token it sees), so only creating, which
 * builds an image through the SDK, uses it, one at a time with the user's
 * login swapped in; the rest calls Beam's gateway with the user's own headers.
 * The daemon is installed at start.
 */

const ID = 'beam'
const GATEWAY = 'https://app.beam.cloud'
const POLL_MS = 1_000

type Reply = { ok?: boolean; errorMsg?: string }

const call = <T>(fn: () => Promise<T>) => withProviderErrors(ID, classifyHttp, fn)

const api = (credentials: Credentials) => restClient(GATEWAY, { Authorization: `Bearer ${credentials.apiKey}` })

/** Beam answers 200 with `ok: false` for most failures. */
const checked = <T extends Reply>(reply: T, status = 400) => {
  if (!reply?.ok) throw new ProviderHttpError(/not found|no such|does not exist/i.test(reply?.errorMsg ?? '') ? 404 : status, reply?.errorMsg || 'Beam refused the request.')
  return reply
}

const workspaceOf = async (credentials: Credentials) => {
  if (credentials.workspaceId) return credentials.workspaceId
  const workspace = await api(credentials)<{ external_id?: string; id?: string; workspace_id?: string }>('GET', '/api/v1/workspace/current')
  const id = workspace?.external_id || workspace?.id || workspace?.workspace_id
  if (!id) throw new ProviderHttpError(401, 'Beam didn’t name a workspace for this token.')
  return id
}

/** One SDK call at a time, since the SDK's login is global. */
let sdkQueue: Promise<unknown> = Promise.resolve()
const withSdkLogin = <T>(credentials: Credentials, workspaceId: string, fn: () => Promise<T>): Promise<T> => {
  const run = sdkQueue.then(async () => {
    beamOpts.token = credentials.apiKey!
    beamOpts.workspaceId = workspaceId
    // The client keeps the first login it was made with; drop it.
    ;(beamClient as unknown as { _client?: unknown })._client = undefined
    try {
      return await fn()
    } finally {
      beamOpts.token = ''
      beamOpts.workspaceId = ''
      ;(beamClient as unknown as { _client?: unknown })._client = undefined
    }
  })
  sdkQueue = run.catch(() => undefined)
  return run
}

const connect = (credentials: Credentials, externalId: string) =>
  api(credentials)<Reply & { stubId?: string }>('POST', `/api/v1/gateway/pods/${externalId}/connect`, { body: {} })

const isGone = (error: unknown) => error instanceof ProviderHttpError && (error.status === 404 || error.status === 410)

export const beamProvider: SandboxProvider = {
  info: {
    id: ID,
    name: 'Beam',
    description: 'Containers with a keep-warm timer, and snapshots of memory and disk.',
    website: 'https://beam.cloud',
    keysUrl: 'https://platform.beam.cloud/settings/api-keys',
    fields: [
      { key: 'apiKey', label: 'API token', secret: true, required: true },
      { key: 'workspaceId', label: 'Workspace ID', secret: false, required: false, placeholder: 'Found from the token when blank' },
    ],
    primaryField: 'apiKey',
    templateLabel: 'Image',
    defaultTemplate: env.SANDBOX_IMAGE,
    capabilities: { portsAtCreate: false, pauseWhenIdle: false, snapshots: true },
    sizes: sizeOptions(),
  },

  verify: (credentials) =>
    call(async () => {
      await workspaceOf(credentials)
    }),

  create: (credentials, input) =>
    call(async () => {
      if (input.snapshot) {
        const created = checked(
          await api(credentials)<Reply & { containerId?: string }>('POST', '/api/v1/gateway/pods', { body: { checkpointId: input.snapshot } }),
        )
        checked(await connect(credentials, created.containerId!))
        return { externalId: created.containerId!, state: 'RUNNING' as const }
      }
      const spec = MACHINE_SPECS[input.size ?? 'small']
      const workspaceId = await workspaceOf(credentials)
      const instance = await withSdkLogin(credentials, workspaceId, () =>
        new Sandbox({
          name: `lunal-${input.sandboxId.toLowerCase()}`,
          // Lunal's sandbox image by default: the daemon's in it, and it has the Python Beam needs.
          image: Image.fromRegistry(input.template || env.SANDBOX_IMAGE),
          cpu: spec.cpus,
          memory: spec.memoryGB * 1024,
          env: input.env ?? {},
          keepWarmSeconds: Math.ceil(input.timeoutMs / 1000),
        } as ConstructorParameters<typeof Sandbox>[0]).create(),
      )
      return { externalId: instance.containerId, state: 'RUNNING' as const }
    }),

  getState: (credentials, externalId) =>
    call(async () => {
      try {
        checked(await connect(credentials, externalId))
        return 'RUNNING'
      } catch (error) {
        if (isGone(error)) return 'TERMINATED'
        throw error
      }
    }),

  exec: (credentials, externalId, input) =>
    call(async () => {
      const request = api(credentials)
      const base = `/api/v1/gateway/pods/${externalId}`
      const started = checked(
        await request<Reply & { pid?: number }>('POST', `${base}/exec`, {
          body: { command: input.command, cwd: input.cwd, env: input.env, wait: false },
        }),
      )
      const pid = String(started.pid)
      const deadline = Date.now() + input.timeoutMs
      let exitCode = -1
      while (exitCode < 0) {
        if (Date.now() > deadline) {
          await request('POST', `${base}/kill`, { body: { pid: started.pid } }).catch(() => undefined)
          throw Object.assign(new Error('The command ran out of time.'), { name: 'TimeoutError' })
        }
        const status = checked(await request<Reply & { exitCode?: number }>('GET', `${base}/status`, { query: { pid } }))
        exitCode = status.exitCode ?? -1
        if (exitCode < 0) await new Promise((resolve) => setTimeout(resolve, POLL_MS))
      }
      const [out, err] = await Promise.all([
        request<{ stdout?: string }>('GET', `${base}/stdout`, { query: { pid } }),
        request<{ stderr?: string }>('GET', `${base}/stderr`, { query: { pid } }),
      ])
      return { exitCode, stdout: truncateOutput(out?.stdout ?? ''), stderr: truncateOutput(err?.stderr ?? '') }
    }),

  // Pushes the keep-warm timer out.
  keepAwake: (credentials, externalId, timeoutMs) =>
    call(async () => {
      checked(
        await api(credentials)<Reply>('PATCH', `/api/v1/gateway/pods/${externalId}/ttl`, { body: { ttl: Math.ceil(timeoutMs / 1000) } }),
      )
    }),

  snapshot: (credentials, externalId) =>
    call(async () => {
      const { stubId } = checked(await connect(credentials, externalId))
      const reply = checked(
        await api(credentials)<Reply & { checkpointId?: string }>('POST', `/api/v1/gateway/pods/${externalId}/snapshot-memory`, {
          body: { stubId },
          timeoutMs: 600_000,
        }),
      )
      return reply.checkpointId!
    }),

  destroy: (credentials, externalId) =>
    call(async () => {
      try {
        await api(credentials)('POST', `/api/v1/gateway/containers/${externalId}/stop`, { body: {} })
      } catch (error) {
        if (!isGone(error)) throw error
      }
    }),
}
