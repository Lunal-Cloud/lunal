import { randomUUID } from 'node:crypto'
import { errorReason } from '../../lib/error-reason.js'
import {
  sizeOptions,
  type Credentials,
  type ExecInput,
  type ExecResult,
  type MachineSize,
  type SandboxProvider,
  type SandboxState,
} from '../types.js'
import { classifyHttp, ProviderHttpError, restClient, waitFor } from '../rest.js'
import { truncateOutput, withProviderErrors } from '../util.js'

/*
 * Blaxel: microVM sandboxes that drop to standby when idle, keeping their
 * memory, and resume in milliseconds on the next request. Its HTTP API
 * directly: the SDK keeps one global login, which won't do with many users'
 * keys. Commands run through the sandbox's own process API, so custom images
 * need Blaxel's binary: new sandboxes use one of its images, get the tools it
 * lacks right after they boot, and the daemon at start.
 */

const ID = 'blaxel'
const API = 'https://api.blaxel.ai/v0'
const API_VERSION = '2026-09-22'
/**
 * Blaxel's Debian image, with Node and git. Not its base image, which is Alpine:
 * the desktop can't run there, and npm packages with native code often have no build for it.
 */
const IMAGE = 'blaxel/ts-app:latest'
const READY_TIMEOUT_MS = 3 * 60_000
const TOOLS_TIMEOUT_MS = 2 * 60_000

/**
 * Adds the tools our own image has and Blaxel's lacks: the ones the daemon,
 * the agents' installers and the desktop call (curl, pgrep), the usual command
 * line ones, and pnpm and yarn. Only what's missing, and only on Debian or Ubuntu.
 */
export const TOOLS_COMMAND = `
command -v apt-get >/dev/null 2>&1 || exit 0
has() { command -v "$1" >/dev/null 2>&1; }
system() {
  has curl && has pgrep && has rg && has jq && has python3 && has pip3 && has unzip && has xz && has lsof && has less && return 0
  export DEBIAN_FRONTEND=noninteractive
  apt-get -o Acquire::Retries=3 update -qq &&
    apt-get -o Acquire::Retries=3 install -y -qq --no-install-recommends ca-certificates curl procps ripgrep jq python3 python3-pip python3-venv unzip xz-utils lsof less
}
managers() {
  has npm || return 0
  has pnpm && has yarn && return 0
  npm install -g --no-fund --no-audit --loglevel=error pnpm yarn
}
system >/tmp/lunal-tools.log 2>&1 & system_job=$!
managers >/tmp/lunal-managers.log 2>&1 & managers_job=$!
failed=0
wait $system_job || { tail -c 400 /tmp/lunal-tools.log >&2; failed=1; }
wait $managers_job || { tail -c 400 /tmp/lunal-managers.log >&2; failed=1; }
exit $failed
`

/** The public URL for the daemon's port. */
const PREVIEW_NAME = 'lunal'
interface BlaxelPreview {
  spec: { port?: number; url?: string }
}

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

/*
 * What keeps the sandbox up is a hold: a `sleep` marked keepAlive, as Blaxel
 * drops a sandbox to standby about 15 seconds after the last request, whatever
 * else runs in it. `sleep` counts time the machine ran, so the clock jumping
 * after a standby doesn't move its end. Each hold's name carries an order
 * number from Blaxel's own process list, which keeps finished holds too:
 * nothing in the sandbox's files, and no dependence on any server's clock.
 */
const HOLD_NAME = /^lunal-awake-(\d+)(?:-[a-z0-9]+)?$/

interface BlaxelProcess {
  name: string
  status: string
}

const holdNumber = (process: BlaxelProcess) => Number(HOLD_NAME.exec(process.name)?.[1] ?? 0)
const newestHold = (processes: BlaxelProcess[]) => processes.reduce((max, process) => Math.max(max, holdNumber(process)), 0)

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

type Run = Awaited<ReturnType<typeof sandboxApi>>

/** Last hold number handed out to a sandbox on this server, in call order. */
const holdOrder = new Map<string, Promise<number>>()

/**
 * Numbers a hold from Blaxel's process list, finished holds included, so a
 * server whose clock is behind older holds still gets a higher number instead
 * of killing its own. The chain keeps overlapping calls on this server in the
 * order they were made, however their requests land. If two servers list at
 * the same instant they get equal numbers with different suffixes; neither
 * kills the other until the next call clears both. A failed list rejects
 * rather than falling back to a low number that a later list would kill.
 */
const assignHold = (credentials: Credentials, externalId: string): Promise<{ run: Run; hold: number; name: string }> => {
  const assignment = (holdOrder.get(externalId) ?? Promise.resolve(0)).then(async (previous) => {
    const run = await sandboxApi(credentials, externalId)
    const processes = await run<BlaxelProcess[]>('GET', '/process')
    const hold = Math.max(newestHold(processes) + 1, previous + 1)
    return { run, hold, name: `lunal-awake-${hold}-${randomUUID().slice(0, 8)}` }
  })
  holdOrder.set(
    externalId,
    assignment.then(
      ({ hold }) => hold,
      () => 0,
    ),
  )
  return assignment
}

/** Runs a command in the sandbox and waits for it to end. */
const runProcess = async (credentials: Credentials, name: string, input: ExecInput): Promise<ExecResult> => {
  const run = await sandboxApi(credentials, name)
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
    defaultTemplate: IMAGE,
    capabilities: { portsAtCreate: false, pauseWhenIdle: true, snapshots: false },
    sizes: sizeOptions((id) => ({ cpus: memoryMb(id) / 2048, memoryGB: memoryMb(id) / 1024 })),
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
              image: input.template || IMAGE,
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
      // A sandbox without them still runs a task: worth a warning, not a failed start.
      const tools = await runProcess(credentials, name, { command: TOOLS_COMMAND, timeoutMs: TOOLS_TIMEOUT_MS }).catch(
        (error: unknown) => ({
          exitCode: null,
          stderr: errorReason(error),
        }),
      )
      if (tools.exitCode !== 0) console.warn('[blaxel] tools not installed', name, tools.stderr.slice(-800))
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

  exec: (credentials, externalId, input) => call(() => runProcess(credentials, externalId, input)),

  // Blaxel ends a connection after 15 minutes: what was on it goes on through core.
  getBrowserUrl: (credentials, externalId, port) =>
    call(async () => {
      const request = api(credentials)
      const previews = `/sandboxes/${externalId}/previews`
      const preview = await request<BlaxelPreview>('GET', `${previews}/${PREVIEW_NAME}`).catch((error: unknown) => {
        if (!isGone(error)) throw error
        return request<BlaxelPreview>('POST', previews, { body: { metadata: { name: PREVIEW_NAME }, spec: { port, public: true } } })
      })
      return preview.spec.url && preview.spec.port === port ? { url: preview.spec.url } : null
    }),

  // The request wakes it if it's in standby; the process it starts keeps it up.
  keepAwake: (credentials, externalId, timeoutMs) =>
    call(async () => {
      if (!Number.isFinite(timeoutMs)) throw new Error(`[blaxel] invalid keepAwake duration: ${timeoutMs}`)
      const seconds = Math.max(1, Math.ceil(timeoutMs / 1000))
      // Taken before anything is awaited: the latest call wins, however its requests land.
      const { run, name } = await assignHold(credentials, externalId)
      await run('POST', '/process', {
        body: {
          name,
          command: `sleep ${seconds}`,
          keepAlive: true,
          timeout: seconds + HOLD_MARGIN_S,
          waitForCompletion: false,
        },
      })
      // Only once the new one runs, so there's no gap. Of overlapping calls, whichever lists here
      // last sees every hold, ended ones too, and kills all running holds below the newest number,
      // including its own if a higher one landed in between. A failure here only leaves the
      // sandbox up until the older hold ends, or the next call clears it.
      try {
        const processes = await run<BlaxelProcess[]>('GET', '/process')
        const newest = newestHold(processes)
        const older = processes.filter((process) => process.status === 'running' && holdNumber(process) > 0 && holdNumber(process) < newest)
        // Blaxel answers 404 when a hold finished between the list and the kill, which is not a failure.
        const kills = await Promise.allSettled(older.map((process) => run('DELETE', `/process/${process.name}/kill`)))
        const failed = kills
          .filter((result): result is PromiseRejectedResult => result.status === 'rejected' && !isGone(result.reason))
          .map((result) => errorReason(result.reason))
        if (failed.length) console.warn('[blaxel] older holds', externalId, failed.join('; '))
      } catch (error) {
        console.warn('[blaxel] older holds', externalId, errorReason(error))
      }
    }),

  destroy: (credentials, externalId) =>
    call(async () => {
      try {
        await api(credentials)('DELETE', `/sandboxes/${externalId}`)
      } catch (error) {
        if (!isGone(error)) throw error
      }
      holdOrder.delete(externalId)
    }),
}
