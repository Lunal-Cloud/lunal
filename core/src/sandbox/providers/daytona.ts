import {
  Daytona,
  DaytonaAuthenticationError,
  DaytonaBadRequestError,
  DaytonaError,
  DaytonaForbiddenError,
  DaytonaNotFoundError,
  DaytonaRateLimitError,
  DaytonaTimeoutError,
} from '@daytonaio/sdk'
import { env } from '../../config/env.js'
import { MACHINE_SPECS, ProviderError, sizeOptions, type Credentials, type SandboxProvider, type SandboxState } from '../types.js'
import { statusToKind, truncateOutput, withProviderErrors } from '../util.js'

const ID = 'daytona'
const DEFAULT_API_URL = 'https://app.daytona.io/api'
/** Whether each key's organization has its internet limited, as last checked: a tier changes rarely. */
const egressChecked = new Map<string, { limited: boolean; at: number }>()
const EGRESS_CACHE_MS = 5 * 60_000
/** How long a signed port URL (terminals straight from the daemon) works for. */
const SIGNED_URL_SECONDS = 60 * 60

const classify = (error: unknown) => {
  if (error instanceof DaytonaAuthenticationError || error instanceof DaytonaForbiddenError) return 'auth'
  if (error instanceof DaytonaNotFoundError) return 'not_found'
  if (error instanceof DaytonaRateLimitError) return 'rate_limited'
  if (error instanceof DaytonaTimeoutError) return 'timeout'
  if (error instanceof DaytonaBadRequestError) return 'invalid_request'
  if (error instanceof DaytonaError) return statusToKind(error.statusCode)
  return undefined
}

const call = <T>(fn: () => Promise<T>) => withProviderErrors(ID, classify, fn)

const client = (credentials: Credentials) =>
  new Daytona({ apiKey: credentials.apiKey, target: credentials.target || undefined })

const toState = (state: string | undefined): SandboxState => {
  switch (state) {
    case 'started':
      return 'RUNNING'
    case 'stopped':
    case 'stopping':
    case 'paused':
    case 'pausing':
    case 'archived':
    case 'archiving':
      return 'STOPPED'
    case 'destroyed':
    case 'destroying':
      return 'TERMINATED'
    case 'error':
    case 'build_failed':
      return 'ERROR'
    default:
      return 'STARTING'
  }
}

/** Gets the sandbox and starts it if it was auto-stopped. */
const getRunning = async (credentials: Credentials, externalId: string) => {
  const sandbox = await client(credentials).get(externalId)
  if (sandbox.state !== 'started') await sandbox.start(60)
  return sandbox
}

export const daytonaProvider: SandboxProvider = {
  info: {
    id: ID,
    name: 'Daytona',
    description: 'Stateful dev sandboxes with snapshots, auto-stop and resume, and preview links.',
    website: 'https://daytona.io',
    keysUrl: 'https://app.daytona.io/dashboard/keys',
    fields: [
      { key: 'apiKey', label: 'API key', secret: true, required: true, placeholder: 'dtn_…' },
      {
        key: 'target',
        label: 'Region',
        secret: false,
        required: false,
        placeholder: 'us',
        help: 'Optional. Defaults to your organization’s region.',
      },
    ],
    primaryField: 'apiKey',
    templateLabel: 'Snapshot',
    // Blank: our sandbox image, at the size picked. A named snapshot fixes its own size.
    defaultTemplate: '',
    capabilities: { portsAtCreate: false, pauseWhenIdle: true, snapshots: true },
    sizes: sizeOptions(),
  },

  verify: (credentials) =>
    call(async () => {
      for await (const _ of client(credentials).list({ limit: 1 })) break
    }),

  // Tiers 1 and 2 let sandboxes reach only package registries and the like, not Lunal's server or the daemon's download.
  // Daytona doesn't say the tier, but it does say whether that limit is on.
  preflight: async (credentials) => {
    const cached = egressChecked.get(credentials.apiKey!)
    let limited = cached && Date.now() - cached.at < EGRESS_CACHE_MS ? cached.limited : undefined
    if (limited === undefined) {
      const response = await fetch(`${process.env.DAYTONA_API_URL || DEFAULT_API_URL}/organizations`, {
        headers: { authorization: `Bearer ${credentials.apiKey}` },
        signal: AbortSignal.timeout(10_000),
      }).catch(() => null)
      if (!response?.ok) return
      const organizations = (await response.json().catch(() => [])) as { sandboxLimitedNetworkEgress?: boolean }[]
      // Every organization the key reaches is limited: one that isn't may be the key's.
      limited = organizations.length > 0 && organizations.every((organization) => organization.sandboxLimitedNetworkEgress === true)
      egressChecked.set(credentials.apiKey!, { limited, at: Date.now() })
    }
    if (limited) {
      throw new ProviderError(
        'network_limited',
        'Your Daytona organization limits its sandboxes’ internet access, as Daytona does on Tiers 1 and 2. Lunal’s sandboxes need it to connect. Move up to Tier 3 in Daytona, or ask support@daytona.io for unrestricted access.',
        ID,
      )
    }
  },

  // The organization's per-sandbox caps, which depend on its tier.
  sizeLimits: async (credentials) => {
    const response = await fetch(`${process.env.DAYTONA_API_URL || DEFAULT_API_URL}/organizations`, {
      headers: { authorization: `Bearer ${credentials.apiKey}` },
      signal: AbortSignal.timeout(10_000),
    })
    if (!response.ok) return { maxCpus: null, maxMemoryGB: null }
    const organizations = (await response.json()) as { maxCpuPerSandbox?: number | null; maxMemoryPerSandbox?: number | null }[]
    const organization = organizations.length === 1 ? organizations[0] : undefined
    return { maxCpus: organization?.maxCpuPerSandbox ?? null, maxMemoryGB: organization?.maxMemoryPerSandbox ?? null }
  },

  create: (credentials, input) =>
    call(async () => {
      const base = {
        envVars: input.env,
        labels: input.labels,
        // Daytona's lifetime knob is idle-based, in minutes.
        autoStopInterval: Math.max(1, Math.ceil(input.timeoutMs / 60_000)),
      }
      const named = input.snapshot || input.template
      const spec = MACHINE_SPECS[input.size ?? 'small']
      const sandbox = await (named
        ? client(credentials).create({ ...base, snapshot: named }, { timeout: 120 })
        : // Daytona turns the image into a snapshot the first time, which takes a few minutes; later starts are fast.
          client(credentials).create(
            { ...base, image: env.SANDBOX_IMAGE, resources: { cpu: spec.cpus, memory: spec.memoryGB } },
            { timeout: 900 },
          )
      ).catch((error: unknown) => {
        // A build that failed because the image couldn't be pulled says why, instead of "unexpected error".
        const message = error instanceof Error ? error.message : ''
        if (/build_failed/.test(message) && /401|unauthori[sz]ed|failed to authorize/i.test(message)) {
          throw new ProviderError(
            'invalid_request',
            `Daytona couldn't pull the image ${named || env.SANDBOX_IMAGE}: it's private. Make it public, or pick another image.`,
            ID,
            error,
          )
        }
        if (/build_failed/.test(message)) {
          throw new ProviderError('invalid_request', `Daytona couldn't build the sandbox: ${message.replace(/^.*error reason:\s*/s, '').slice(0, 240)}`, ID, error)
        }
        throw error
      })
      return { externalId: sandbox.id, state: toState(sandbox.state) }
    }),

  snapshot: (credentials, externalId, name) =>
    call(async () => {
      const sandbox = await getRunning(credentials, externalId)
      // Building the image can take a while for big disks.
      await sandbox.createSnapshot(name, 900)
      return name
    }),

  deleteSnapshot: (credentials, snapshotId) =>
    call(async () => {
      try {
        await client(credentials).snapshot.delete(snapshotId)
      } catch (error) {
        if (!(error instanceof DaytonaNotFoundError)) throw error
      }
    }),

  getState: (credentials, externalId) =>
    call(async () => {
      try {
        const sandbox = await client(credentials).get(externalId)
        return toState(sandbox.state)
      } catch (error) {
        if (error instanceof DaytonaNotFoundError) return 'TERMINATED'
        throw error
      }
    }),

  exec: (credentials, externalId, input) =>
    call(async () => {
      const sandbox = await getRunning(credentials, externalId)
      const result = await sandbox.process.executeCommand(
        input.command,
        input.cwd,
        input.env,
        Math.ceil(input.timeoutMs / 1000),
      )
      // Daytona returns stdout and stderr merged.
      return { exitCode: result.exitCode, stdout: truncateOutput(result.result), stderr: '' }
    }),

  getPreviewUrl: (credentials, externalId, port) =>
    call(async () => {
      const sandbox = await getRunning(credentials, externalId)
      const preview = await sandbox.getPreviewLink(port)
      return { url: preview.url, token: preview.token, tokenHeader: 'x-daytona-preview-token' }
    }),

  // Signed: the token is in the URL, so a browser needs no header.
  getBrowserUrl: (credentials, externalId, port) =>
    call(async () => {
      const sandbox = await getRunning(credentials, externalId)
      const signed = await sandbox.getSignedPreviewUrl(port, SIGNED_URL_SECONDS)
      return { url: signed.url, expiresAt: Date.now() + SIGNED_URL_SECONDS * 1000 }
    }),

  // Auto-stop is idle-based, and a long command alone doesn't count as
  // activity: widen the window while one runs. Setting it also resets the timer.
  keepAwake: (credentials, externalId, timeoutMs) =>
    call(async () => {
      const sandbox = await getRunning(credentials, externalId)
      await sandbox.setAutostopInterval(Math.max(1, Math.ceil(timeoutMs / 60_000)))
    }),

  destroy: (credentials, externalId) =>
    call(async () => {
      try {
        const sandbox = await client(credentials).get(externalId)
        await sandbox.delete(60)
      } catch (error) {
        if (error instanceof DaytonaNotFoundError) return
        throw error
      }
    }),
}
