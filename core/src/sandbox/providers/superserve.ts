import { NotFoundError, RateLimitError, Sandbox, SandboxError, Snapshot, AuthenticationError, type SandboxStatus } from '@superserve/sdk'
import type { Credentials, SandboxProvider, SandboxState } from '../types.js'
import { statusToKind, truncateOutput, withProviderErrors } from '../util.js'

/*
 * Superserve: Firecracker microVMs that pause when idle, keeping memory, and
 * resume on the next command. Snapshots capture memory and disk. A sandbox's
 * size comes from its template. The daemon is installed at start.
 */

const ID = 'superserve'
const TEMPLATE = 'superserve/base'

const classify = (error: unknown) => {
  if (error instanceof AuthenticationError) return 'auth'
  if (error instanceof NotFoundError) return 'not_found'
  if (error instanceof RateLimitError) return 'rate_limited'
  if (error instanceof SandboxError) return statusToKind(error.statusCode)
  return undefined
}

const call = <T>(fn: () => Promise<T>) => withProviderErrors(ID, classify, fn)

const options = (credentials: Credentials) => ({ apiKey: credentials.apiKey })

const isGone = (error: unknown) => error instanceof NotFoundError

const toState = (status: SandboxStatus): SandboxState => {
  switch (status) {
    case 'active':
    case 'migrating':
      return 'RUNNING'
    case 'pausing':
    case 'paused':
    case 'resuming':
      return 'STOPPED'
    case 'deleted':
      return 'TERMINATED'
    case 'failed':
      return 'ERROR'
    default:
      return 'STARTING'
  }
}

export const superserveProvider: SandboxProvider = {
  info: {
    id: ID,
    name: 'Superserve',
    description: 'Firecracker microVMs that pause when idle, keeping memory, and resume on the next command.',
    website: 'https://superserve.ai',
    keysUrl: 'https://console.superserve.ai',
    fields: [{ key: 'apiKey', label: 'API key', secret: true, required: true }],
    primaryField: 'apiKey',
    templateLabel: 'Template',
    defaultTemplate: TEMPLATE,
    capabilities: { portsAtCreate: false, pauseWhenIdle: true, snapshots: true },
    // Sized by the template.
    sizes: [],
  },

  verify: (credentials) =>
    call(async () => {
      await Sandbox.list({ ...options(credentials), limit: 1 })
    }),

  create: (credentials, input) =>
    call(async () => {
      const sandbox = await Sandbox.create({
        ...options(credentials),
        name: `lunal-${input.sandboxId.toLowerCase()}`,
        ...(input.snapshot ? { fromSnapshot: input.snapshot } : { fromTemplate: input.template || TEMPLATE }),
        envVars: input.env,
        metadata: input.labels,
        ...(input.pauseWhenIdle
          ? { idleTimeoutSeconds: Math.ceil(input.timeoutMs / 1000) }
          : { timeoutSeconds: Math.ceil(input.timeoutMs / 1000) }),
      })
      return { externalId: sandbox.id, state: 'RUNNING' as const }
    }),

  getState: (credentials, externalId) =>
    call(async () => {
      try {
        // From the list: connecting would wake a paused one, just to ask.
        const found = (await Sandbox.list(options(credentials))).find((sandbox) => sandbox.id === externalId)
        return found ? toState(found.status) : 'TERMINATED'
      } catch (error) {
        if (isGone(error)) return 'TERMINATED'
        throw error
      }
    }),

  // Running a command resumes a paused sandbox.
  exec: (credentials, externalId, input) =>
    call(async () => {
      const sandbox = await Sandbox.connect(externalId, options(credentials))
      const result = await sandbox.commands.run(input.command, { cwd: input.cwd, env: input.env, timeoutMs: input.timeoutMs })
      return { exitCode: result.exitCode, stdout: truncateOutput(result.stdout), stderr: truncateOutput(result.stderr) }
    }),

  getBrowserUrl: (credentials, externalId, port) =>
    call(async () => {
      const sandbox = await Sandbox.connect(externalId, options(credentials))
      await sandbox.publishPreviewPort(port, { access: 'public' })
      return { url: sandbox.getPreviewUrl(port) }
    }),

  keepAwake: (credentials, externalId) =>
    call(async () => {
      const sandbox = await Sandbox.connect(externalId, options(credentials))
      if (sandbox.status === 'paused' || sandbox.status === 'pausing') await sandbox.resume()
    }),

  snapshot: (credentials, externalId, name) =>
    call(async () => (await (await Sandbox.connect(externalId, options(credentials))).snapshot({ name })).id),

  deleteSnapshot: (credentials, snapshotId) =>
    call(async () => {
      try {
        await Snapshot.deleteById(snapshotId, options(credentials))
      } catch (error) {
        if (!isGone(error)) throw error
      }
    }),

  destroy: (credentials, externalId) =>
    call(async () => {
      try {
        await Sandbox.killById(externalId, options(credentials))
      } catch (error) {
        if (!isGone(error)) throw error
      }
    }),
}
