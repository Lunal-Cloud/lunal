import { SandboxClient } from 'langsmith/sandbox'
import { MACHINE_SPECS, sizeOptions, type Credentials, type SandboxProvider, type SandboxState } from '../types.js'
import { truncateOutput, withProviderErrors } from '../util.js'

/*
 * LangSmith Sandboxes: persistent microVMs that stop when idle, keeping their
 * memory when asked, and resume on the next request. A sandbox is addressed by
 * its name. Snapshots boot new ones. The daemon is installed at start.
 */

const ID = 'langsmith'
const US = 'https://api.smith.langchain.com'
const DISK_BYTES = 20 * 1024 ** 3

// The SDK's error classes aren't exported; their names are.
const classify = (error: unknown) => {
  switch ((error as Error)?.name) {
    case 'LangSmithSandboxAuthenticationError':
      return 'auth'
    case 'LangSmithResourceNotFoundError':
      return 'not_found'
    case 'LangSmithQuotaExceededError':
      return 'quota_exceeded'
    case 'LangSmithResourceTimeoutError':
      return 'timeout'
    case 'LangSmithValidationError':
      return 'invalid_request'
    case 'LangSmithSandboxConnectionError':
    case 'LangSmithSandboxRetryableConnectionError':
      return 'unavailable'
    default:
      return undefined
  }
}

const call = <T>(fn: () => Promise<T>) => withProviderErrors(ID, classify, fn)

// Explicit endpoint, so our own LANGSMITH_ENDPOINT never leaks in.
const client = (credentials: Credentials) =>
  new SandboxClient({ apiKey: credentials.apiKey, apiEndpoint: `${credentials.region || US}/api/v2/sandboxes` })

const isGone = (error: unknown) => classify(error) === 'not_found'

const toState = (status: string | undefined): SandboxState => {
  switch (status) {
    case 'ready':
      return 'RUNNING'
    case 'stopped':
      return 'STOPPED'
    case 'failed':
      return 'ERROR'
    default:
      return 'STARTING'
  }
}

export const langsmithProvider: SandboxProvider = {
  info: {
    id: ID,
    name: 'LangSmith Sandboxes',
    description: 'Persistent microVMs that stop when idle, keeping memory, and resume on the next request.',
    website: 'https://docs.langchain.com/langsmith/sandboxes',
    keysUrl: 'https://smith.langchain.com/settings',
    fields: [
      { key: 'apiKey', label: 'API key', secret: true, required: true, placeholder: 'lsv2_…' },
      {
        key: 'region',
        label: 'Region',
        secret: false,
        required: false,
        options: [
          { value: US, label: 'US' },
          { value: 'https://eu.api.smith.langchain.com', label: 'Europe' },
        ],
      },
    ],
    primaryField: 'apiKey',
    templateLabel: 'Snapshot name',
    defaultTemplate: '',
    capabilities: { portsAtCreate: false, pauseWhenIdle: true, snapshots: true },
    sizes: sizeOptions(),
  },

  // The workspace's sandbox quota: CPU and memory across all its sandboxes, so no one sandbox can be bigger.
  sizeLimits: async (credentials) => {
    const response = await fetch(`${credentials.region || US}/api/v2/sandboxes/usage`, {
      headers: { 'x-api-key': credentials.apiKey! },
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) return { maxCpus: null, maxMemoryGB: null }
    const usage = (await response.json()) as { cpu_limit_millicores?: unknown; memory_limit_bytes?: unknown }
    const cpu = typeof usage.cpu_limit_millicores === 'number' && usage.cpu_limit_millicores > 0 ? usage.cpu_limit_millicores : null
    const memory = typeof usage.memory_limit_bytes === 'number' && usage.memory_limit_bytes > 0 ? usage.memory_limit_bytes : null
    return { maxCpus: cpu && cpu / 1000, maxMemoryGB: memory && memory / 1024 ** 3 }
  },

  verify: (credentials) =>
    call(async () => {
      await client(credentials).listSandboxes()
    }),

  create: (credentials, input) =>
    call(async () => {
      const spec = MACHINE_SPECS[input.size ?? 'small']
      const options = {
        name: `lunal-${input.sandboxId.toLowerCase()}`,
        persistent: true,
        preserveMemoryOnStop: true,
        ...(!input.snapshot && input.template && { snapshotName: input.template }),
        vCpus: spec.cpus,
        memBytes: spec.memoryGB * 1024 ** 3,
        fsCapacityBytes: DISK_BYTES,
        labels: input.labels,
        ...(input.pauseWhenIdle && { idleTtlSeconds: Math.ceil(input.timeoutMs / 1000) }),
      }
      const sandbox = input.snapshot
        ? await client(credentials).createSandbox(input.snapshot, options)
        : await client(credentials).createSandbox(options)
      return { externalId: sandbox.name, state: toState(sandbox.status) }
    }),

  getState: (credentials, externalId) =>
    call(async () => {
      try {
        return toState((await client(credentials).getSandbox(externalId)).status)
      } catch (error) {
        if (isGone(error)) return 'TERMINATED'
        throw error
      }
    }),

  // A stopped sandbox resumes when a request reaches it.
  exec: (credentials, externalId, input) =>
    call(async () => {
      const sandbox = await client(credentials).getSandbox(externalId)
      const result = await sandbox.run(input.command, {
        cwd: input.cwd,
        env: input.env,
        timeout: Math.ceil(input.timeoutMs / 1000),
        wait: true,
      })
      if (!('exit_code' in result)) throw new Error('LangSmith started the command in the background instead of running it.')
      return { exitCode: result.exit_code, stdout: truncateOutput(result.stdout), stderr: truncateOutput(result.stderr) }
    }),

  keepAwake: (credentials, externalId, timeoutMs) =>
    call(async () => {
      const api = client(credentials)
      const sandbox = await api.getSandbox(externalId)
      if (sandbox.status === 'stopped') await api.startSandbox(externalId)
      await api.updateSandbox(externalId, { idleTtlSeconds: Math.ceil(timeoutMs / 1000) })
    }),

  snapshot: (credentials, externalId, name) => call(async () => (await client(credentials).captureSnapshot(externalId, name)).id),

  deleteSnapshot: (credentials, snapshotId) =>
    call(async () => {
      try {
        await client(credentials).deleteSnapshot(snapshotId)
      } catch (error) {
        if (!isGone(error)) throw error
      }
    }),

  destroy: (credentials, externalId) =>
    call(async () => {
      try {
        await client(credentials).deleteSandbox(externalId)
      } catch (error) {
        if (!isGone(error)) throw error
      }
    }),
}
