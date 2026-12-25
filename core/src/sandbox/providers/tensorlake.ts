import { RemoteAPIError, Sandbox, SandboxStatus } from '@tensorlakeai/tensorlake'
import { MACHINE_SPECS, sizeOptions, type Credentials, type SandboxProvider, type SandboxState } from '../types.js'
import { statusToKind, truncateOutput, withProviderErrors } from '../util.js'

/*
 * Tensorlake sandboxes: microVMs sized per sandbox that suspend and resume
 * with their memory when named, and checkpoint into snapshots new sandboxes
 * start from. Its SDK (a native module with prebuilt Linux builds). The daemon
 * is installed at start.
 */

const ID = 'tensorlake'
/** Where its sandboxes' ports are, when it doesn't say. */
const INGRESS = 'https://sandbox.tensorlake.ai'

const classify = (error: unknown) => {
  if (error instanceof RemoteAPIError) return statusToKind(error.statusCode)
  return statusToKind((error as { statusCode?: number })?.statusCode)
}

const call = <T>(fn: () => Promise<T>) => withProviderErrors(ID, classify, fn)

const isGone = (error: unknown) => error instanceof RemoteAPIError && (error.statusCode === 404 || error.statusCode === 410)

const connect = (credentials: Credentials, externalId: string) => Sandbox.connect({ sandboxId: externalId, apiKey: credentials.apiKey })

const toState = (status: SandboxStatus): SandboxState => {
  switch (status) {
    case SandboxStatus.RUNNING:
    case SandboxStatus.SNAPSHOTTING:
      return 'RUNNING'
    case SandboxStatus.SUSPENDING:
    case SandboxStatus.SUSPENDED:
      return 'STOPPED'
    case SandboxStatus.TERMINATED:
    case SandboxStatus.TIMEOUT:
      return 'TERMINATED'
    case SandboxStatus.FAILED:
      return 'ERROR'
    default:
      return 'STARTING'
  }
}

export const tensorlakeProvider: SandboxProvider = {
  info: {
    id: ID,
    name: 'Tensorlake',
    description: 'microVMs that suspend and resume with their memory, and checkpoint into snapshots.',
    website: 'https://tensorlake.ai',
    keysUrl: 'https://cloud.tensorlake.ai',
    fields: [{ key: 'apiKey', label: 'API key', secret: true, required: true }],
    primaryField: 'apiKey',
    templateLabel: 'Image',
    defaultTemplate: '',
    capabilities: { portsAtCreate: false, pauseWhenIdle: true, snapshots: true },
    sizes: sizeOptions(),
  },

  verify: (credentials) =>
    call(async () => {
      await Sandbox.list({ apiKey: credentials.apiKey })
    }),

  create: (credentials, input) =>
    call(async () => {
      const spec = MACHINE_SPECS[input.size ?? 'small']
      const sandbox = await Sandbox.create({
        apiKey: credentials.apiKey,
        // Named sandboxes can suspend and resume.
        name: `lunal-${input.sandboxId.toLowerCase()}`,
        ...(input.snapshot
          ? { snapshotId: input.snapshot }
          : { cpus: spec.cpus, memoryMb: spec.memoryGB * 1024, ...(input.template && { image: input.template }) }),
        timeoutSecs: Math.ceil(input.timeoutMs / 1000),
        allowInternetAccess: true,
        autoResume: true,
      })
      return { externalId: sandbox.sandboxId, state: 'RUNNING' as const }
    }),

  getState: (credentials, externalId) =>
    call(async () => {
      try {
        return toState(await (await connect(credentials, externalId)).status())
      } catch (error) {
        if (isGone(error)) return 'TERMINATED'
        throw error
      }
    }),

  exec: (credentials, externalId, input) =>
    call(async () => {
      const sandbox = await connect(credentials, externalId)
      const result = await sandbox.run('/bin/sh', {
        args: ['-c', input.command],
        env: input.env,
        workingDir: input.cwd,
        timeout: Math.ceil(input.timeoutMs / 1000),
      })
      return { exitCode: result.exitCode, stdout: truncateOutput(result.stdout), stderr: truncateOutput(result.stderr) }
    }),

  // Open without Tensorlake's sign-in, which a WebSocket can't send. That's one setting for every port, so
  // it's left alone where the user has opened others behind it.
  getBrowserUrl: (credentials, externalId, port) =>
    call(async () => {
      const sandbox = await connect(credentials, externalId)
      let info = await sandbox.info()
      const ports = info.exposedPorts ?? []
      if (!info.allowUnauthenticatedAccess || !ports.includes(port)) {
        if (!info.allowUnauthenticatedAccess && ports.some((open) => open !== port)) return null
        info = await sandbox.update({ allowUnauthenticatedAccess: true, exposedPorts: [...new Set([...ports, port])] })
      }
      const ingress = new URL(info.ingressEndpoint ?? INGRESS)
      return { url: `${ingress.protocol}//${port}-${info.sandboxId}.${ingress.host}` }
    }),

  keepAwake: (credentials, externalId) =>
    call(async () => {
      const sandbox = await connect(credentials, externalId)
      const status = await sandbox.status()
      if (status === SandboxStatus.SUSPENDED || status === SandboxStatus.SUSPENDING) await sandbox.resume()
    }),

  snapshot: (credentials, externalId) =>
    call(async () => {
      const snapshot = await (await connect(credentials, externalId)).checkpoint()
      if (!snapshot) throw new Error('Tensorlake didn’t return a snapshot.')
      return snapshot.snapshotId
    }),

  deleteSnapshot: (credentials, snapshotId) =>
    call(async () => {
      try {
        await Sandbox.deleteSnapshot(snapshotId, { apiKey: credentials.apiKey })
      } catch (error) {
        if (!isGone(error)) throw error
      }
    }),

  destroy: (credentials, externalId) =>
    call(async () => {
      try {
        await (await connect(credentials, externalId)).terminate()
      } catch (error) {
        if (!isGone(error)) throw error
      }
    }),
}
