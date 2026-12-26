import { randomBytes } from 'node:crypto'
import { type Credentials, type SandboxProvider, type SandboxState } from '../types.js'
import { classifyHttp, ProviderHttpError, restClient, shellScript } from '../rest.js'
import { truncateOutput, withProviderErrors } from '../util.js'

/*
 * Freestyle VMs: full Linux VMs that suspend when idle, keeping their memory,
 * and start again where they were; snapshots and forks are cheap. Its HTTP
 * API directly. The machine size is Freestyle's own; the daemon is installed
 * at start.
 */

const ID = 'freestyle'
const API = 'https://api.freestyle.sh'

interface Vm {
  id: string
  state: 'starting' | 'running' | 'suspending' | 'suspended' | 'stopped'
}

/** A name on the internet, and the VM's port it goes to. */
interface TlsRule {
  domain: string
  source: { public?: true }
  destination: { vmId?: string; port?: number }
}

const call = <T>(fn: () => Promise<T>) => withProviderErrors(ID, classifyHttp, fn)

const api = (credentials: Credentials) => restClient(API, { Authorization: `Bearer ${credentials.apiKey}` })

const isGone = (error: unknown) => error instanceof ProviderHttpError && (error.status === 404 || error.status === 410)

const toState = (state: Vm['state']): SandboxState => {
  switch (state) {
    case 'running':
      return 'RUNNING'
    case 'suspending':
    case 'suspended':
    case 'stopped':
      return 'STOPPED'
    default:
      return 'STARTING'
  }
}

export const freestyleProvider: SandboxProvider = {
  info: {
    id: ID,
    name: 'Freestyle',
    description: 'Linux VMs that start fast, suspend with their memory when idle, and fork cheaply.',
    website: 'https://freestyle.sh',
    keysUrl: 'https://admin.freestyle.sh',
    fields: [{ key: 'apiKey', label: 'API key', secret: true, required: true }],
    primaryField: 'apiKey',
    templateLabel: 'Snapshot',
    defaultTemplate: '',
    capabilities: { portsAtCreate: false, pauseWhenIdle: true, snapshots: true },
    // Freestyle picks the VM's size.
    sizes: [],
  },

  verify: (credentials) =>
    call(async () => {
      await api(credentials)('GET', '/v1/vms')
    }),

  create: (credentials, input) =>
    call(async () => {
      const vm = await api(credentials)<{ id: string }>('POST', '/v1/vms', {
        body: {
          snapshotId: input.snapshot || input.template || undefined,
          idleTimeoutSeconds: Math.ceil(input.timeoutMs / 1000),
          // Kept through suspends; deleted with the sandbox.
          persistence: input.pauseWhenIdle ? { type: 'persistent' } : { type: 'ephemeral', deleteEvent: 'OnSuspend' },
        },
        timeoutMs: 3 * 60_000,
      })
      return { externalId: vm.id, state: 'RUNNING' as const }
    }),

  getState: (credentials, externalId) =>
    call(async () => {
      try {
        return toState((await api(credentials)<Vm>('GET', `/v1/vms/${externalId}`)).state)
      } catch (error) {
        if (isGone(error)) return 'TERMINATED'
        throw error
      }
    }),

  exec: (credentials, externalId, input) =>
    call(async () => {
      const result = await api(credentials)<{ stdout?: string | null; stderr?: string | null; statusCode?: number | null }>(
        'POST',
        `/v1/vms/${externalId}/exec-await`,
        { body: { command: shellScript(input), timeoutMs: input.timeoutMs }, timeoutMs: input.timeoutMs + 30_000 },
      )
      return { exitCode: result.statusCode ?? 0, stdout: truncateOutput(result.stdout ?? ''), stderr: truncateOutput(result.stderr ?? '') }
    }),

  // A free name under style.dev, sent to the port. Freestyle removes it with the VM.
  getBrowserUrl: (credentials, externalId, port) =>
    call(async () => {
      const request = api(credentials)
      const { rules } = await request<{ rules: TlsRule[] }>('GET', '/v5/tls', { query: { vmId: externalId } })
      const found = rules.find(({ source, destination }) => source.public && destination.vmId === externalId && destination.port === port)
      if (found) return { url: `https://${found.domain}` }
      const domain = `lunal-${randomBytes(10).toString('hex')}.style.dev`
      await request('POST', '/v5/tls', {
        body: { action: 'allow', domain, source: { public: true }, destination: { vmId: externalId, port } },
      })
      return { url: `https://${domain}` }
    }),

  keepAwake: (credentials, externalId, timeoutMs) =>
    call(async () => {
      const request = api(credentials)
      const { state } = await request<Vm>('GET', `/v1/vms/${externalId}`)
      // Starting again also sets how long it may idle before it suspends.
      if (state !== 'running' && state !== 'starting') {
        await request('POST', `/v1/vms/${externalId}/start`, {
          body: { idleTimeoutSeconds: Math.ceil(timeoutMs / 1000) },
          timeoutMs: 2 * 60_000,
        })
      }
    }),

  snapshot: (credentials, externalId) =>
    call(
      async () =>
        (await api(credentials)<{ snapshotId: string }>('POST', `/v1/vms/${externalId}/snapshot`, { body: {}, timeoutMs: 10 * 60_000 }))
          .snapshotId,
    ),

  deleteSnapshot: (credentials, snapshotId) =>
    call(async () => {
      try {
        await api(credentials)('DELETE', `/v1/vms/snapshots/${snapshotId}`)
      } catch (error) {
        if (!isGone(error)) throw error
      }
    }),

  destroy: (credentials, externalId) =>
    call(async () => {
      try {
        await api(credentials)('DELETE', `/v1/vms/${externalId}`)
      } catch (error) {
        if (!isGone(error)) throw error
      }
    }),
}
