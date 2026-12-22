import { Sandbox, UnikraftCloud, UnikraftCloudError } from '@unikraft/cloud'
import { MACHINE_SPECS, sizeOptions, type Credentials, type SandboxProvider, type SandboxState } from '../types.js'
import { statusToKind, truncateOutput, withProviderErrors } from '../util.js'

/*
 * Unikraft Cloud: unikernel microVMs that boot in milliseconds, each with
 * Unikraft's sandbox plugin answering commands. Instances run until stopped.
 * The daemon is installed at start.
 */

const ID = 'unikraft'
const IMAGE = 'debian-slim:latest'
const DEFAULT_METRO = 'fra'

const call = <T>(fn: () => Promise<T>) =>
  withProviderErrors(ID, (error) => (error instanceof UnikraftCloudError ? statusToKind(error.status) : undefined), fn)

const metroOf = (credentials: Credentials) => credentials.metro || DEFAULT_METRO

const cloud = (credentials: Credentials) => new UnikraftCloud({ token: credentials.apiKey, metro: metroOf(credentials) })

const connect = (credentials: Credentials, externalId: string) =>
  Sandbox.connect({ uuid: externalId, metro: metroOf(credentials) }, { token: credentials.apiKey, metro: metroOf(credentials) })

const isGone = (error: unknown) => error instanceof UnikraftCloudError && (error.status === 404 || error.status === 410)

const toState = (state: string | undefined): SandboxState => {
  switch (state) {
    case 'running':
      return 'RUNNING'
    case 'standby':
    case 'stopped':
    case 'stopping':
    case 'draining':
      return 'STOPPED'
    case 'deleted':
      return 'TERMINATED'
    default:
      return 'STARTING'
  }
}

const stateOf = async (credentials: Credentials, externalId: string) =>
  ((await cloud(credentials).instances.get({ uuid: externalId })) as { state?: string }).state

export const unikraftProvider: SandboxProvider = {
  info: {
    id: ID,
    name: 'Unikraft Cloud',
    description: 'Unikernel microVMs that boot in milliseconds, driven by Unikraft’s sandbox plugin.',
    website: 'https://unikraft.com',
    keysUrl: 'https://console.unikraft.cloud',
    fields: [
      { key: 'apiKey', label: 'API token', secret: true, required: true },
      {
        key: 'metro',
        label: 'Metro',
        secret: false,
        required: false,
        options: [
          { value: 'fra', label: 'Frankfurt' },
          { value: 'dal', label: 'Dallas' },
          { value: 'was', label: 'Washington' },
          { value: 'sfo', label: 'San Francisco' },
          { value: 'sin', label: 'Singapore' },
        ],
      },
    ],
    primaryField: 'apiKey',
    templateLabel: 'Image',
    defaultTemplate: IMAGE,
    capabilities: { portsAtCreate: false, pauseWhenIdle: false, snapshots: false },
    sizes: sizeOptions(),
  },

  // The account's per-instance bounds in its metro (user quotas).
  sizeLimits: async (credentials) => {
    const [quota] = await cloud(credentials).users.quotas({ metros: metroOf(credentials) })
    const limits = quota?.limits
    return {
      maxCpus: limits?.max_vcpus || null,
      maxMemoryGB: limits?.max_memory_mb ? limits.max_memory_mb / 1024 : null,
    }
  },

  verify: (credentials) =>
    call(async () => {
      for await (const _ of cloud(credentials).metro(metroOf(credentials)).sandboxes.list({ pageSize: 1 })) break
    }),

  create: (credentials, input) =>
    call(async () => {
      const spec = MACHINE_SPECS[input.size ?? 'small']
      const sandbox = await cloud(credentials)
        .metro(metroOf(credentials))
        .sandboxes.create({
          name: `lunal-${input.sandboxId.toLowerCase()}`,
          image: input.template || IMAGE,
          vcpus: spec.cpus,
          memory_mb: spec.memoryGB * 1024,
          env: input.env,
          tags: ['lunal'],
        })
      return { externalId: sandbox.uuid, state: 'RUNNING' as const }
    }),

  getState: (credentials, externalId) =>
    call(async () => {
      try {
        return toState(await stateOf(credentials, externalId))
      } catch (error) {
        if (isGone(error)) return 'TERMINATED'
        throw error
      }
    }),

  exec: (credentials, externalId, input) =>
    call(async () => {
      const sandbox = await connect(credentials, externalId)
      const result = await sandbox.exec(input.command, { cwd: input.cwd, env: input.env, timeoutSeconds: Math.ceil(input.timeoutMs / 1000) })
      return { exitCode: result.exitcode ?? -1, stdout: truncateOutput(result.stdout), stderr: truncateOutput(result.stderr) }
    }),

  keepAwake: (credentials, externalId) =>
    call(async () => {
      const state = await stateOf(credentials, externalId)
      if (state === 'stopped' || state === 'standby') await cloud(credentials).instances.get({ uuid: externalId }).start()
    }),

  // Suspends it to standby, memory and all; keepAwake starts it again.
  pause: (credentials, externalId) =>
    call(async () => {
      await cloud(credentials).instances.get({ uuid: externalId }).suspend()
    }),

  destroy: (credentials, externalId) =>
    call(async () => {
      try {
        await cloud(credentials).instances.get({ uuid: externalId }).delete()
      } catch (error) {
        if (!isGone(error)) throw error
      }
    }),
}
