import { type ContainerProcess, InvalidError, ModalClient, NotFoundError, ResourceExhaustedError, TimeoutError } from 'modal'
import { env } from '../../config/env.js'
import { MACHINE_SPECS, sizeOptions, type Credentials, type MachineSize, type SandboxProvider } from '../types.js'
import { truncateOutput, withProviderErrors } from '../util.js'

const ID = 'modal'
/** Modal groups sandboxes under an app; created on first use in the user's workspace. */
const APP_NAME = 'lunal-sandboxes'
/** Our sandbox image, with the daemon. */
const DEFAULT_IMAGE = env.SANDBOX_IMAGE
/** Modal counts physical cores, two vCPUs each; memory in MiB. Small unless picked. */
const resources = (size: MachineSize = 'small') => ({
  cpu: MACHINE_SPECS[size].cpus / 2,
  memoryMiB: MACHINE_SPECS[size].memoryGB * 1024,
})

// gRPC status codes surfaced by Modal's client (nice-grpc ClientError.code).
const GRPC_PERMISSION_DENIED = 7
const GRPC_UNAUTHENTICATED = 16
const GRPC_UNAVAILABLE = 14

/**
 * Starts a command, retrying while Modal can't be reached. A new sandbox's exec
 * address (task-….w.modal.host) can take a few seconds to resolve in DNS. A
 * start that failed this way never ran, so trying again is safe.
 */
const startExec = async (start: () => Promise<ContainerProcess>) => {
  const deadline = Date.now() + 30_000
  for (let wait = 500; ; wait = Math.min(wait * 2, 4_000)) {
    try {
      return await start()
    } catch (error) {
      if ((error as { code?: unknown })?.code !== GRPC_UNAVAILABLE || Date.now() + wait > deadline) throw error
      await new Promise((resolve) => setTimeout(resolve, wait))
    }
  }
}

const classify = (error: unknown) => {
  if (error instanceof NotFoundError) return 'not_found'
  if (error instanceof ResourceExhaustedError) return 'quota_exceeded'
  if (error instanceof TimeoutError) return 'timeout'
  if (error instanceof InvalidError) return 'invalid_request'
  const code = (error as { code?: unknown })?.code
  if (code === GRPC_UNAUTHENTICATED || code === GRPC_PERMISSION_DENIED) return 'auth'
  return undefined
}

/** Runs `fn` with a short-lived client that is always closed afterwards. */
const withClient = <T>(credentials: Credentials, fn: (modal: ModalClient) => Promise<T>) =>
  withProviderErrors(ID, classify, async () => {
    const modal = new ModalClient({
      tokenId: credentials.tokenId,
      tokenSecret: credentials.tokenSecret,
      environment: credentials.environment || undefined,
    })
    try {
      return await fn(modal)
    } finally {
      modal.close()
    }
  })

export const modalProvider: SandboxProvider = {
  info: {
    id: ID,
    name: 'Modal',
    description: 'gVisor-isolated containers from any OCI image, with GPUs and long timeouts.',
    website: 'https://modal.com',
    keysUrl: 'https://modal.com/settings/tokens',
    fields: [
      { key: 'tokenId', label: 'Token ID', secret: false, required: true, placeholder: 'ak-…' },
      { key: 'tokenSecret', label: 'Token secret', secret: true, required: true, placeholder: 'as-…' },
      {
        key: 'environment',
        label: 'Environment',
        secret: false,
        required: false,
        placeholder: 'main',
        help: 'Optional. Defaults to your workspace’s default environment.',
      },
      {
        key: 'region',
        label: 'Region',
        secret: false,
        required: false,
        options: [
          { value: '', label: 'Any' },
          { value: 'us', label: 'United States' },
          { value: 'eu', label: 'Europe' },
          { value: 'ap', label: 'Asia Pacific' },
        ],
        help: 'The one nearest you keeps the desktop and terminal quick. Modal charges 1.15× for picking one.',
      },
    ],
    primaryField: 'tokenSecret',
    templateLabel: 'Container image',
    defaultTemplate: DEFAULT_IMAGE,
    capabilities: { portsAtCreate: true, pauseWhenIdle: false, snapshots: true },
    // Modal can't extend a running sandbox: it lives at most its timeout, up to 24 hours.
    maxLifetimeMs: 24 * 60 * 60_000,
    sizes: sizeOptions(),
  },

  verify: (credentials) =>
    withClient(credentials, async (modal) => {
      await modal.apps.fromName(APP_NAME, { createIfMissing: true })
    }),

  create: (credentials, input) =>
    withClient(credentials, async (modal) => {
      const app = await modal.apps.fromName(APP_NAME, { createIfMissing: true })
      // A snapshot is an image of a sandbox's filesystem.
      const image = input.snapshot ? await modal.images.fromId(input.snapshot) : modal.images.fromRegistry(input.template || DEFAULT_IMAGE)
      // No `command`: the sandbox idles until `timeoutMs`, waiting for execs.
      const sandbox = await modal.sandboxes.create(app, image, {
        env: input.env,
        timeoutMs: input.timeoutMs,
        encryptedPorts: input.ports,
        ...(credentials.region && { regions: [credentials.region] }),
        ...resources(input.size),
        tags: input.labels,
      })
      return { externalId: sandbox.sandboxId, state: 'RUNNING' as const }
    }),

  snapshot: (credentials, externalId) =>
    withClient(credentials, async (modal) => {
      const sandbox = await modal.sandboxes.fromId(externalId)
      return (await sandbox.snapshotFilesystem()).imageId
    }),

  getState: (credentials, externalId) =>
    withClient(credentials, async (modal) => {
      try {
        const sandbox = await modal.sandboxes.fromId(externalId)
        // poll() is null while running, the exit code once finished.
        return (await sandbox.poll()) === null ? 'RUNNING' : 'TERMINATED'
      } catch (error) {
        if (error instanceof NotFoundError) return 'TERMINATED'
        throw error
      }
    }),

  exec: (credentials, externalId, input) =>
    withClient(credentials, async (modal) => {
      const sandbox = await modal.sandboxes.fromId(externalId)
      const process = await startExec(() =>
        sandbox.exec(['bash', '-lc', input.command], {
          workdir: input.cwd,
          env: input.env,
          timeoutMs: input.timeoutMs,
          stdout: 'pipe',
          stderr: 'pipe',
        }),
      )
      const [stdout, stderr, exitCode] = await Promise.all([process.stdout.readText(), process.stderr.readText(), process.wait()])
      return { exitCode, stdout: truncateOutput(stdout), stderr: truncateOutput(stderr) }
    }),

  getPreviewUrl: (credentials, externalId, port) =>
    withClient(credentials, async (modal) => {
      const sandbox = await modal.sandboxes.fromId(externalId)
      const tunnel = (await sandbox.tunnels(10_000))[port]
      if (!tunnel) {
        throw new InvalidError(`Port ${port} was not exposed when this sandbox was created.`)
      }
      return { url: tunnel.url }
    }),

  // Only for ports opened when the sandbox was made.
  getBrowserUrl: (credentials, externalId, port) =>
    withClient(credentials, async (modal) => {
      const sandbox = await modal.sandboxes.fromId(externalId)
      const tunnel = (await sandbox.tunnels(10_000))[port]
      return tunnel ? { url: tunnel.url } : null
    }),

  destroy: (credentials, externalId) =>
    withClient(credentials, async (modal) => {
      try {
        const sandbox = await modal.sandboxes.fromId(externalId)
        await sandbox.terminate()
      } catch (error) {
        if (error instanceof NotFoundError) return
        throw error
      }
    }),
}
