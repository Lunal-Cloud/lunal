import { MACHINE_SPECS, sizeOptions, type Credentials, type SandboxProvider, type SandboxState } from '../types.js'
import { classifyHttp, ProviderHttpError, restClient, shellScript, waitFor } from '../rest.js'
import { truncateOutput, withProviderErrors } from '../util.js'

/*
 * Morph Cloud: VMs that start from snapshots, pause with their memory and
 * resume where they left off, and snapshot in well under a second. Its HTTP
 * API directly (its SDK drags in SSH). A new sandbox boots a snapshot of
 * Morph's minimal image at the picked size; the daemon is installed at start.
 */

const ID = 'morph'
const API = 'https://cloud.morph.so/api'
const BASE_IMAGE = 'morphvm-minimal'
const DISK_MB = 20 * 1024
const READY_TIMEOUT_MS = 3 * 60_000

interface Instance {
  id: string
  status: 'pending' | 'ready' | 'paused' | 'saving' | 'error'
  networking?: { http_services?: { name: string; port: number; url: string }[] }
}

const call = <T>(fn: () => Promise<T>) => withProviderErrors(ID, classifyHttp, fn)

const api = (credentials: Credentials) => restClient(API, { Authorization: `Bearer ${credentials.apiKey}` })

const isGone = (error: unknown) => error instanceof ProviderHttpError && (error.status === 404 || error.status === 410)

const toState = (status: Instance['status']): SandboxState => {
  switch (status) {
    case 'ready':
      return 'RUNNING'
    case 'paused':
    case 'saving':
      return 'STOPPED'
    case 'error':
      return 'ERROR'
    default:
      return 'STARTING'
  }
}

export const morphProvider: SandboxProvider = {
  info: {
    id: ID,
    name: 'Morph',
    description: 'VMs that pause with their memory and snapshot or branch in under a second.',
    website: 'https://cloud.morph.so',
    keysUrl: 'https://cloud.morph.so/web/keys',
    fields: [{ key: 'apiKey', label: 'API key', secret: true, required: true, placeholder: 'morph_…' }],
    primaryField: 'apiKey',
    templateLabel: 'Base image',
    defaultTemplate: BASE_IMAGE,
    capabilities: { portsAtCreate: false, pauseWhenIdle: true, snapshots: true },
    sizes: sizeOptions(),
  },

  verify: (credentials) =>
    call(async () => {
      await api(credentials)('GET', '/instance')
    }),

  create: (credentials, input) =>
    call(async () => {
      const request = api(credentials)
      let snapshotId = input.snapshot
      if (!snapshotId) {
        const spec = MACHINE_SPECS[input.size ?? 'small']
        const image = input.template || BASE_IMAGE
        const snapshot = await request<{ id: string }>('POST', '/snapshot', {
          body: {
            image_id: image,
            vcpus: spec.cpus,
            memory: spec.memoryGB * 1024,
            disk_size: DISK_MB,
            // The same image and size give the same snapshot, so later sandboxes reuse it.
            digest: `lunal-${image}-${spec.cpus}-${spec.memoryGB}-${DISK_MB}`,
            readiness_check: { type: 'timeout', timeout: 10 },
            metadata: input.labels,
          },
        })
        snapshotId = snapshot.id
      }
      const instance = await request<Instance>('POST', '/instance', {
        query: { snapshot_id: snapshotId },
        body: {
          metadata: input.labels,
          ttl_seconds: Math.ceil(input.timeoutMs / 1000),
          // Pausing keeps memory and disk; otherwise it stops for good at the timeout.
          ttl_action: input.pauseWhenIdle ? 'pause' : 'stop',
        },
        timeoutMs: READY_TIMEOUT_MS,
      })
      await waitFor(async () => {
        const { status } = await request<Instance>('GET', `/instance/${instance.id}`)
        if (status === 'error') throw new Error('Morph couldn’t start the instance.')
        return status === 'ready'
      }, READY_TIMEOUT_MS)
      return { externalId: instance.id, state: 'RUNNING' as const }
    }),

  getState: (credentials, externalId) =>
    call(async () => {
      try {
        return toState((await api(credentials)<Instance>('GET', `/instance/${externalId}`)).status)
      } catch (error) {
        if (isGone(error)) return 'TERMINATED'
        throw error
      }
    }),

  exec: (credentials, externalId, input) =>
    call(async () => {
      const result = await api(credentials)<{ exit_code: number; stdout: string; stderr: string }>('POST', `/instance/${externalId}/exec`, {
        body: { command: ['/bin/sh', '-c', shellScript(input)] },
        timeoutMs: input.timeoutMs + 30_000,
      })
      return { exitCode: result.exit_code, stdout: truncateOutput(result.stdout ?? ''), stderr: truncateOutput(result.stderr ?? '') }
    }),

  getBrowserUrl: (credentials, externalId, port) =>
    call(async () => {
      const request = api(credentials)
      const find = async () =>
        (await request<Instance>('GET', `/instance/${externalId}`)).networking?.http_services?.find((service) => service.port === port)
      let service = await find()
      if (!service) {
        await request('POST', `/instance/${externalId}/http`, { body: { name: 'lunal', port } })
        service = await find()
      }
      return service ? { url: service.url } : null
    }),

  keepAwake: (credentials, externalId, timeoutMs) =>
    call(async () => {
      const request = api(credentials)
      const { status } = await request<Instance>('GET', `/instance/${externalId}`)
      if (status === 'paused') await request('POST', `/instance/${externalId}/resume`, { timeoutMs: READY_TIMEOUT_MS })
      // From now: pause once it's gone this long without being kept awake again.
      await request('POST', `/instance/${externalId}/ttl`, {
        body: { ttl_seconds: Math.ceil(timeoutMs / 1000), ttl_action: 'pause' },
      })
    }),

  snapshot: (credentials, externalId) =>
    call(
      async () =>
        (
          await api(credentials)<{ id: string }>('POST', `/instance/${externalId}/snapshot`, {
            body: { metadata: {} },
            timeoutMs: 10 * 60_000,
          })
        ).id,
    ),

  deleteSnapshot: (credentials, snapshotId) =>
    call(async () => {
      try {
        await api(credentials)('DELETE', `/snapshot/${snapshotId}`)
      } catch (error) {
        if (!isGone(error)) throw error
      }
    }),

  destroy: (credentials, externalId) =>
    call(async () => {
      try {
        await api(credentials)('DELETE', `/instance/${externalId}`)
      } catch (error) {
        if (!isGone(error)) throw error
      }
    }),
}
