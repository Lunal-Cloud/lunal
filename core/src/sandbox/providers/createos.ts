import {
  CreateosSandboxApiError,
  CreateosSandboxAuthError,
  CreateosSandboxClient,
  CreateosSandboxNotFoundError,
  CreateosSandboxRateLimitError,
  type Sandbox,
} from '@nodeops-createos/sandbox'
import { MACHINE_SPECS, sizeOptions, type Credentials, type SandboxProvider, type SandboxState } from '../types.js'
import { shellScript } from '../rest.js'
import { statusToKind, truncateOutput, withProviderErrors } from '../util.js'

/*
 * CreateOS Sandbox (NodeOps): Firecracker microVMs that pause themselves when
 * idle, keeping memory and processes, and resume on demand. Disk and full
 * snapshots. The daemon is installed at start.
 */

const ID = 'createos'
const ROOTFS = 'devbox:1'

const classify = (error: unknown) => {
  if (error instanceof CreateosSandboxAuthError) return 'auth'
  if (error instanceof CreateosSandboxNotFoundError) return 'not_found'
  if (error instanceof CreateosSandboxRateLimitError) return 'rate_limited'
  if (error instanceof CreateosSandboxApiError) return statusToKind(error.statusCode)
  return undefined
}

const call = <T>(fn: () => Promise<T>) => withProviderErrors(ID, classify, fn)

const client = (credentials: Credentials) => new CreateosSandboxClient({ apiKey: credentials.apiKey })

const isGone = (error: unknown) => error instanceof CreateosSandboxNotFoundError

const connect = (credentials: Credentials, externalId: string): Promise<Sandbox> => client(credentials).getSandbox(externalId)

/** The smallest CreateOS shape that holds the machine, or the biggest there is. */
const shapeFor = async (api: CreateosSandboxClient, cpus: number, memoryGB: number) => {
  const shapes = (await api.listShapes()).sort((a, b) => a.vcpu - b.vcpu || a.mem_mib - b.mem_mib)
  return (shapes.find((shape) => shape.vcpu >= cpus && shape.mem_mib >= memoryGB * 1024) ?? shapes.at(-1))?.id
}

const toState = (status: Sandbox['status']): SandboxState => {
  switch (status) {
    case 'running':
    case 'forking':
      return 'RUNNING'
    case 'pausing':
    case 'paused':
    case 'resuming':
      return 'STOPPED'
    case 'destroying':
    case 'destroyed':
      return 'TERMINATED'
    case 'error':
    case 'failed':
      return 'ERROR'
    default:
      return 'STARTING'
  }
}

export const createosProvider: SandboxProvider = {
  info: {
    id: ID,
    name: 'CreateOS',
    description: 'Firecracker microVMs that pause when idle, keeping memory and processes, with snapshots.',
    website: 'https://createos.sh/products/sandbox',
    keysUrl: 'https://createos.sh',
    fields: [{ key: 'apiKey', label: 'API key', secret: true, required: true }],
    primaryField: 'apiKey',
    templateLabel: 'Root filesystem',
    defaultTemplate: ROOTFS,
    capabilities: { portsAtCreate: false, pauseWhenIdle: true, snapshots: true },
    sizes: sizeOptions(),
  },

  verify: (credentials) =>
    call(async () => {
      await client(credentials).whoami()
    }),

  create: (credentials, input) =>
    call(async () => {
      const api = client(credentials)
      const spec = MACHINE_SPECS[input.size ?? 'small']
      const sandbox = await api.createSandbox({
        name: `lunal-${input.sandboxId.toLowerCase()}`,
        ...(input.snapshot
          ? { snapshot_id: input.snapshot }
          : { shape: await shapeFor(api, spec.cpus, spec.memoryGB), rootfs: input.template || ROOTFS }),
        labels: input.labels,
        envs: input.env,
        ...(input.pauseWhenIdle && { auto_pause_after_seconds: Math.ceil(input.timeoutMs / 1000) }),
      })
      return { externalId: sandbox.id, state: 'RUNNING' as const }
    }),

  getState: (credentials, externalId) =>
    call(async () => {
      try {
        return toState((await connect(credentials, externalId)).status)
      } catch (error) {
        if (isGone(error)) return 'TERMINATED'
        throw error
      }
    }),

  exec: (credentials, externalId, input) =>
    call(async () => {
      const sandbox = await connect(credentials, externalId)
      if (sandbox.status === 'paused' || sandbox.status === 'pausing') await sandbox.resume()
      const { result } = await sandbox.runCommand('/bin/sh', ['-c', shellScript(input)], { timeoutMs: input.timeoutMs })
      return {
        exitCode: result.exit_code,
        stdout: truncateOutput(result.stdout),
        stderr: truncateOutput(result.stderr || result.error || ''),
      }
    }),

  keepAwake: (credentials, externalId) =>
    call(async () => {
      const sandbox = await connect(credentials, externalId)
      if (sandbox.status === 'paused' || sandbox.status === 'pausing') await sandbox.resume()
    }),

  snapshot: (credentials, externalId, name) =>
    call(async () => (await (await connect(credentials, externalId)).createSnapshot({ type: 'disk', name })).id),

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
        await (await connect(credentials, externalId)).destroy()
      } catch (error) {
        if (!isGone(error)) throw error
      }
    }),
}
