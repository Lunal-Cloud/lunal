import { BoatApi, Configuration, ResponseError } from '@boatdev/sdk'
import { MACHINE_SPECS, sizeOptions, type Credentials, type MachineSize, type SandboxProvider, type SandboxState } from '../types.js'
import { statusToKind, truncateOutput, withProviderErrors } from '../util.js'

/*
 * Boat: cloud sandboxes for coding agents. A sandbox stops after its TTL and
 * is archived with its disk; resuming brings it back. The daemon is installed
 * at start.
 */

const ID = 'boat'
const BASE = 'https://boat.dev/api/v1'

/** Our sizes on Boat's machine types. */
const TYPES: Record<MachineSize, 'small' | 'default' | 'large' | 'xlarge' | undefined> = {
  xsmall: 'small',
  small: 'default',
  medium: 'large',
  large: 'xlarge',
  xlarge: undefined,
}

const call = <T>(fn: () => Promise<T>) =>
  withProviderErrors(ID, (error) => (error instanceof ResponseError ? statusToKind(error.response.status) : undefined), fn)

const api = (credentials: Credentials) => new BoatApi(new Configuration({ basePath: BASE, accessToken: credentials.apiKey }))

const isGone = (error: unknown) => error instanceof ResponseError && (error.response.status === 404 || error.response.status === 410)

const toState = (state: string): SandboxState => {
  switch (state) {
    case 'ready':
    case 'idle':
    case 'running':
      return 'RUNNING'
    case 'archiving':
    case 'archived':
      return 'STOPPED'
    case 'cancelled':
      return 'TERMINATED'
    case 'error':
      return 'ERROR'
    default:
      return 'STARTING'
  }
}

export const boatProvider: SandboxProvider = {
  info: {
    id: ID,
    name: 'Boat',
    description: 'Cloud sandboxes for coding agents that archive with their disk after a TTL and resume.',
    website: 'https://boat.dev',
    keysUrl: 'https://boat.dev/dashboard?tab=api-keys',
    fields: [{ key: 'apiKey', label: 'API key', secret: true, required: true }],
    primaryField: 'apiKey',
    templateLabel: 'Environment',
    defaultTemplate: '',
    capabilities: { portsAtCreate: false, pauseWhenIdle: false, snapshots: false },
    sizes: sizeOptions((id) => (TYPES[id] ? MACHINE_SPECS[id] : 'Not on Boat')),
  },

  verify: (credentials) =>
    call(async () => {
      await api(credentials).sandboxes({ limit: 1 })
    }),

  create: (credentials, input) =>
    call(async () => {
      const created = await api(credentials).create({
        createSandboxRequest: {
          name: `lunal-${input.sandboxId.toLowerCase()}`,
          type: TYPES[input.size ?? 'small'] ?? 'default',
          ttlSeconds: Math.ceil(input.timeoutMs / 1000),
          env: input.env,
          labels: input.labels,
          ...(input.template ? { environment: input.template } : { noEnv: true }),
        },
      })
      return { externalId: created.sandbox.id, state: toState(created.sandbox.state) }
    }),

  getState: (credentials, externalId) =>
    call(async () => {
      try {
        return toState((await api(credentials).get({ sandboxId: externalId })).sandbox.state)
      } catch (error) {
        if (isGone(error)) return 'TERMINATED'
        throw error
      }
    }),

  exec: (credentials, externalId, input) =>
    call(async () => {
      const result = await api(credentials).command({
        sandboxId: externalId,
        commandRequest: { command: input.command, cwd: input.cwd, env: input.env, timeoutSeconds: Math.ceil(input.timeoutMs / 1000) },
      })
      if (!('stdout' in result)) throw new Error('Boat started the command in the background instead of running it.')
      if (result.timedOut) throw Object.assign(new Error('The command ran out of time.'), { name: 'TimeoutError' })
      return { exitCode: result.exitCode ?? -1, stdout: truncateOutput(result.stdout), stderr: truncateOutput(result.stderr) }
    }),

  getBrowserUrl: (credentials, externalId, port) =>
    call(async () => {
      const hosted = await api(credentials).hostPort({ sandboxId: externalId, hostPortRequest: { port, _public: true, title: 'Lunal' } })
      return hosted.url ? { url: hosted.url } : null
    }),

  // Resumes an archived sandbox and pushes its TTL out.
  keepAwake: (credentials, externalId, timeoutMs) =>
    call(async () => {
      const client = api(credentials)
      const { sandbox } = await client.get({ sandboxId: externalId })
      if (sandbox.state === 'archived' || sandbox.state === 'archiving') await client.resume({ sandboxId: externalId })
      await client.update({ sandboxId: externalId, updateSandboxRequest: { ttlSeconds: Math.ceil(timeoutMs / 1000), extendOnly: true } })
    }),

  // Stops it and keeps its disk snapshots (archived); keepAwake resumes it. A refused stop throws, so Lunal keeps it and retries.
  pause: (credentials, externalId) =>
    call(async () => {
      await api(credentials).stop({ sandboxId: externalId })
    }),

  destroy: (credentials, externalId) =>
    call(async () => {
      try {
        await api(credentials).deleteSandbox({ sandboxId: externalId, xAsciiConfirmDelete: externalId })
      } catch (error) {
        if (!isGone(error)) throw error
      }
    }),
}
