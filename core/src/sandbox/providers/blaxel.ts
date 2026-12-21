import { sizeOptions, type Credentials, type MachineSize, type SandboxProvider, type SandboxState } from '../types.js'
import { classifyHttp, ProviderHttpError, restClient, waitFor } from '../rest.js'
import { truncateOutput, withProviderErrors } from '../util.js'

/*
 * Blaxel: microVM sandboxes that drop to standby when idle, keeping their
 * memory, and resume in milliseconds on the next request. Its HTTP API
 * directly: the SDK keeps one global login, which won't do with many users'
 * keys. Commands run through the sandbox's own process API, so custom images
 * need Blaxel's binary: new sandboxes use its base image and get the daemon
 * at start.
 */

const ID = 'blaxel'
const API = 'https://api.blaxel.ai/v0'
const API_VERSION = '2026-09-22'
const BASE_IMAGE = 'blaxel/base-image:latest'
const READY_TIMEOUT_MS = 3 * 60_000

interface BlaxelSandbox {
  metadata: { name: string; url?: string }
  status?: string
  state?: 'RUNNING' | 'STANDBY'
}

const call = <T>(fn: () => Promise<T>) => withProviderErrors(ID, classifyHttp, fn)

const headers = (credentials: Credentials) => ({
  Authorization: `Bearer ${credentials.apiKey}`,
  'X-Blaxel-Workspace': credentials.workspace,
  'Blaxel-Version': API_VERSION,
})

const api = (credentials: Credentials) => restClient(API, headers(credentials))

const isGone = (error: unknown) => error instanceof ProviderHttpError && (error.status === 404 || error.status === 410)

const nameFor = (sandboxId: string) => `lunal-${sandboxId.toLowerCase()}`.slice(0, 49)

/** Memory for a size: CPU follows from it here (2 GB a core), so 4 GB per CPU means 2 cores per CPU asked. */
const memoryMb = (size: MachineSize = 'small') => ({ xsmall: 2048, small: 4096, medium: 8192, large: 16384, xlarge: 32768 })[size]

/** Room past a hold's own end before Blaxel kills it, should it hang. */
const HOLD_MARGIN_S = 60
const HOLD_EVERY_S = 5

/**
 * What keeps the sandbox up for `seconds`. Blaxel drops one to standby about
 * 15 seconds after the last request, whatever runs in it, unless a process
 * marked keepAlive does. This one waits for its end, or for a newer one: the
 * file names the latest, so a call can move the end later or earlier.
 */
export const holdCommand = (seconds: number) => {
  const script = [
    'hold=/tmp/lunal-awake',
    'echo $$ > "$hold"',
    `end=$(( $(date +%s) + ${seconds} ))`,
    `while [ "$(cat "$hold" 2>/dev/null)" = "$$" ] && [ "$(date +%s)" -lt "$end" ]; do sleep ${HOLD_EVERY_S}; done`,
  ].join('; ')
  return `sh -c '${script}'`
}

const toState = (sandbox: BlaxelSandbox): SandboxState => {
  switch (sandbox.status) {
    case 'DEPLOYED':
      return sandbox.state === 'STANDBY' ? 'STOPPED' : 'RUNNING'
    case 'ARCHIVED':
    case 'ARCHIVING':
    case 'UNARCHIVING':
    case 'DEACTIVATED':
    case 'DEACTIVATING':
      return 'STOPPED'
    case 'FAILED':
      return 'ERROR'
    case 'DELETING':
    case 'TERMINATED':
      return 'TERMINATED'
    default:
      return 'STARTING'
  }
}

const getSandbox = (credentials: Credentials, name: string) => api(credentials)<BlaxelSandbox>('GET', `/sandboxes/${name}`)

/** The sandbox's own API, where its processes run. */
const sandboxApi = async (credentials: Credentials, name: string) => {
  const sandbox = await getSandbox(credentials, name)
  const url = sandbox.metadata.url ?? `https://run.blaxel.ai/${credentials.workspace}/sandboxes/${name}`
  return restClient(url, headers(credentials))
}

export const blaxelProvider: SandboxProvider = {
  info: {
    id: ID,
    name: 'Blaxel',
    description: 'microVMs that go to standby when idle, keeping their memory, and resume in milliseconds.',
    website: 'https://blaxel.ai',
    keysUrl: 'https://app.blaxel.ai/profile/security',
    fields: [
      { key: 'apiKey', label: 'API key', secret: true, required: true },
      { key: 'workspace', label: 'Workspace', secret: false, required: true, placeholder: 'my-workspace' },
      {
        key: 'region',
        label: 'Region',
        secret: false,
        required: false,
        options: [
          { value: 'us-pdx-1', label: 'US West (Portland)' },
          { value: 'us-was-1', label: 'US East (Washington)' },
          { value: 'eu-lon-1', label: 'Europe (London)' },
        ],
      },
    ],
    primaryField: 'apiKey',
    templateLabel: 'Image',
    defaultTemplate: BASE_IMAGE,
    capabilities: { portsAtCreate: false, pauseWhenIdle: true, snapshots: false },
    sizes: sizeOptions((id) => ({ cpus: memoryMb(id) / 2048, memoryGB: memoryMb(id) / 1024 })),
    beta: true,
  },

  verify: (credentials) =>
    call(async () => {
      await api(credentials)('GET', '/sandboxes')
    }),

  create: (credentials, input) =>
    call(async () => {
      const name = nameFor(input.sandboxId)
      const request = api(credentials)
      await request('POST', '/sandboxes', {
        body: {
          metadata: { name, labels: input.labels },
          spec: {
            region: credentials.region || 'us-pdx-1',
            runtime: {
              image: input.template || BASE_IMAGE,
              memory: memoryMb(input.size),
              envs: Object.entries(input.env ?? {}).map(([key, value]) => ({ name: key, value })),
              generation: 'mk3',
            },
            // Without pausing, it goes away at the timeout for good; standby is automatic either way.
            ...(!input.pauseWhenIdle && {
              lifecycle: { expirationPolicies: [{ type: 'ttl-idle', value: `${Math.ceil(input.timeoutMs / 1000)}s`, action: 'delete' }] },
            }),
          },
        },
        timeoutMs: READY_TIMEOUT_MS,
      })
      await waitFor(async () => {
        const sandbox = await getSandbox(credentials, name)
        if (sandbox.status === 'FAILED') throw new Error('Blaxel couldn’t start the sandbox.')
        return sandbox.status === 'DEPLOYED'
      }, READY_TIMEOUT_MS)
      return { externalId: name, state: 'RUNNING' as const }
    }),

  getState: (credentials, externalId) =>
    call(async () => {
      try {
        return toState(await getSandbox(credentials, externalId))
      } catch (error) {
        if (isGone(error)) return 'TERMINATED'
        throw error
      }
    }),

  exec: (credentials, externalId, input) =>
    call(async () => {
      const run = await sandboxApi(credentials, externalId)
      const result = await run<{ exitCode: number; stdout?: string; stderr?: string; logs?: string }>('POST', '/process', {
        body: {
          command: input.command,
          env: input.env,
          workingDir: input.cwd,
          waitForCompletion: true,
          timeout: Math.ceil(input.timeoutMs / 1000),
        },
        timeoutMs: input.timeoutMs + 30_000,
      })
      return {
        exitCode: result.exitCode,
        stdout: truncateOutput(result.stdout ?? result.logs ?? ''),
        stderr: truncateOutput(result.stderr ?? ''),
      }
    }),

  // The request wakes it if it's in standby; the process it starts keeps it up.
  keepAwake: (credentials, externalId, timeoutMs) =>
    call(async () => {
      const run = await sandboxApi(credentials, externalId)
      const seconds = Math.ceil(timeoutMs / 1000)
      await run('POST', '/process', {
        body: { command: holdCommand(seconds), keepAlive: true, timeout: seconds + HOLD_MARGIN_S, waitForCompletion: false },
      })
    }),

  destroy: (credentials, externalId) =>
    call(async () => {
      try {
        await api(credentials)('DELETE', `/sandboxes/${externalId}`)
      } catch (error) {
        if (!isGone(error)) throw error
      }
    }),
}
