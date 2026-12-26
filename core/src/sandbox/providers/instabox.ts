import { randomUUID } from 'node:crypto'
import {
  sizeOptions,
  type Credentials,
  type MachineSize,
  type ProviderErrorKind,
  type SandboxProvider,
  type SandboxState,
} from '../types.js'
import { classifyHttp, ProviderHttpError, restClient } from '../rest.js'
import { truncateOutput, withProviderErrors } from '../util.js'

/*
 * Instabox: Firecracker microVMs (Debian, Docker inside) with a persistent
 * /data disk. They pause after 30 idle minutes, keeping their memory, and
 * wake on the next command; an activity lease keeps one up for a while.
 * Lifecycle calls return an operation to wait on. Its HTTP API directly. A
 * sandbox starts from the agent-browser template; the daemon is installed at
 * start.
 *
 * It also runs macOS (a leased Mac, one size, never paused) and Windows
 * Server (pauses like Linux; commands run in Git Bash), on its Pro plan and up.
 */

const ID = 'instabox'
const API = 'https://api.instabox.sh/v1'
const TEMPLATE = 'agent-browser'
/** Instabox's idle pause when a create names none, which the free plan can't change. */
const IDLE_PAUSE_S = 30 * 60
/** Lunal's one lease per sandbox, renewed by each keepAwake. */
const LEASE = 'lunal'
const READY_TIMEOUT_MS = 5 * 60_000
/** A Mac takes longer to come up than a microVM. */
const MAC_READY_TIMEOUT_MS = 15 * 60_000
/** Saving a snapshot waits its turn in Instabox's queue, then uploads the disks. */
const SNAPSHOT_TIMEOUT_MS = 10 * 60_000
const MAX_EXEC_S = 600

/** The template each operating system starts from. */
const OS_TEMPLATES = { macos: 'macos', windows: 'windows' } as const
/** Windows comes in 4/8 (its default), 8/16 and 16/32: Lunal's sizes with the same machine. */
const WINDOWS_SIZES: MachineSize[] = ['small', 'medium', 'large']

/**
 * Instabox's sizes have 2 GB per CPU (2/4 up to 32/64): each of Lunal's
 * sizes gets the one with its memory. 4/8 is the default, and the only
 * size on the free plan.
 */
const SIZES: Record<MachineSize, { cpus: number; memoryGB: number }> = {
  xsmall: { cpus: 2, memoryGB: 4 },
  small: { cpus: 4, memoryGB: 8 },
  medium: { cpus: 8, memoryGB: 16 },
  large: { cpus: 16, memoryGB: 32 },
  xlarge: { cpus: 32, memoryGB: 64 },
}

type MachineStatus =
  | 'creating'
  | 'starting'
  | 'running'
  | 'stopping'
  | 'stopped'
  | 'suspending'
  | 'suspended'
  | 'resuming'
  | 'deleting'
  | 'deleted'
  | 'error'

interface Machine {
  id: string
  state: MachineStatus
  operationId?: string | null
  storage?: { synced?: boolean }
  /** False for a Mac, which is never paused: no lease to keep it up. */
  suspendable?: boolean
}

interface Operation {
  id: string
  machineId?: string
  type: string
  state: 'queued' | 'running' | 'succeeded' | 'failed'
  error?: { code?: string; message?: string } | null
}

interface Snapshot {
  id: string
  status: 'pending' | 'ready' | 'failed'
  error?: string | null
}

/** Codes Instabox answers with 403 that are about the plan, not the key. */
const PLAN_CODES = new Set([
  'spec_not_allowed',
  'template_not_allowed',
  'template_job_only',
  'template_limit',
  'quota_exceeded',
  'credit_exhausted',
  'spend_limit_reached',
  'subscription_required',
  'payment_method_required',
  'early_allowance_ended',
  'minimum_lease_required',
])

/** By Instabox's error code first: its 403s are mostly plan limits, which aren't a bad key. */
const classify = (error: unknown): ProviderErrorKind | undefined => {
  const code = (error as { code?: string })?.code
  if (code === 'rate_limited' || code === 'concurrency_limit') return 'rate_limited'
  if (code && PLAN_CODES.has(code)) return 'quota_exceeded'
  if (code === 'no_capacity' || code === 'host_unavailable' || code === 'kernel_unavailable' || code === 'template_unavailable')
    return 'unavailable'
  return classifyHttp(error)
}

const call = <T>(fn: () => Promise<T>) => withProviderErrors(ID, classify, fn)

const auth = (credentials: Credentials) => ({ Authorization: `Bearer ${credentials.apiKey}` })

const api = (credentials: Credentials) => restClient(API, auth(credentials))

/** For lifecycle calls, which each need their own Idempotency-Key. */
const lifecycle = (credentials: Credentials, headers: Record<string, string> = {}) =>
  restClient(API, { ...auth(credentials), 'Idempotency-Key': `lunal-${randomUUID()}`, ...headers })

const machinePath = (id: string) => `/machines/${encodeURIComponent(id)}`

const isGone = (error: unknown) =>
  error instanceof ProviderHttpError && (error.status === 404 || error.status === 410 || error.code === 'not_found')

const isBusy = (error: unknown) => error instanceof ProviderHttpError && error.code === 'operation_conflict'

const toState = (status: MachineStatus): SandboxState => {
  switch (status) {
    case 'running':
      return 'RUNNING'
    case 'stopping':
    case 'stopped':
    case 'suspending':
    case 'suspended':
      return 'STOPPED'
    case 'deleting':
    case 'deleted':
      return 'TERMINATED'
    case 'error':
      return 'ERROR'
    default:
      return 'STARTING'
  }
}

/** Waits for an operation to end (long polls), and throws its error if it failed. */
const settle = async (credentials: Credentials, operation: Operation, timeoutMs = READY_TIMEOUT_MS) => {
  const deadline = Date.now() + timeoutMs
  let current = operation
  while (current.state !== 'succeeded' && current.state !== 'failed') {
    if (Date.now() > deadline) throw Object.assign(new Error(`Instabox's ${current.type} took too long.`), { name: 'TimeoutError' })
    current = await api(credentials)<Operation>('GET', `/operations/${encodeURIComponent(current.id)}`, {
      query: { wait: '25s' },
      timeoutMs: 40_000,
    })
  }
  if (current.state === 'failed') {
    const code = current.error?.code
    throw new ProviderHttpError(
      code === 'no_capacity' ? 503 : 500,
      current.error?.message || `Instabox couldn't ${current.type} the sandbox.`,
      code,
    )
  }
  return current
}

/** Retries a call while another operation on the sandbox is still running. */
const whenFree = async <T>(fn: () => Promise<T>, timeoutMs = 2 * 60_000): Promise<T> => {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      return await fn()
    } catch (error) {
      if (!isBusy(error) || Date.now() > deadline) throw error
      await new Promise((resolve) => setTimeout(resolve, 2_000))
    }
  }
}

const getMachine = (credentials: Credentials, id: string) => api(credentials)<Machine>('GET', machinePath(id))

const removeSnapshot = async (credentials: Credentials, snapshotId: string) => {
  try {
    await lifecycle(credentials, { 'X-Confirm-Delete': snapshotId })('DELETE', `/snapshots/${encodeURIComponent(snapshotId)}`)
  } catch (error) {
    if (!isGone(error)) throw error
  }
}

/** Waits until a snapshot is saved: before that, a create from it is refused. */
const snapshotReady = async (credentials: Credentials, snapshot: Snapshot) => {
  const deadline = Date.now() + SNAPSHOT_TIMEOUT_MS
  let current = snapshot
  while (current.status !== 'ready') {
    if (current.status === 'failed') throw new Error(current.error || "Instabox couldn't save the snapshot.")
    if (Date.now() > deadline) throw Object.assign(new Error('Instabox took too long to save the snapshot.'), { name: 'TimeoutError' })
    await new Promise((resolve) => setTimeout(resolve, 2_000))
    current = await api(credentials)<Snapshot>('GET', `/snapshots/${encodeURIComponent(snapshot.id)}`)
  }
}

/** Runs a start, resume or stop and waits for it. */
const transition = async (credentials: Credentials, id: string, action: 'start' | 'resume' | 'stop', body?: unknown) =>
  settle(credentials, await whenFree(() => lifecycle(credentials)<Operation>('POST', `${machinePath(id)}/${action}`, { body: body ?? {} })))

/** Brings a paused or stopped sandbox back up; one already up is left alone. Says what it found. */
const ensureRunning = async (credentials: Credentials, id: string) => {
  const machine = await getMachine(credentials, id)
  const { state } = machine
  if (state === 'suspended' || state === 'suspending') await transition(credentials, id, 'resume')
  // A Mac's start may open a new lease of it, which needs the consent its create gave.
  else if (state === 'stopped' || state === 'stopping') {
    await transition(credentials, id, 'start', machine.suspendable === false ? { acceptMinimumLease: true } : undefined)
  }
  return machine
}

/** A single-quoted shell word. */
const shellQuote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`

/**
 * Windows takes no variables at create: they go in the profile Git Bash's
 * login shells read, which exec's are, so the daemon and agents get them.
 */
const writeWindowsEnv = async (credentials: Credentials, id: string, env: Record<string, string>) => {
  const lines = Object.entries(env).map(([name, value]) => `export ${name}=${shellQuote(value)}\n`)
  if (!lines.length) return
  const result = await api(credentials)<{ exitCode: number; stderr?: string }>('POST', `${machinePath(id)}/exec`, {
    body: { cmd: 'cat >> "$HOME/.bash_profile"', stdin: lines.join(''), timeoutSeconds: 60 },
    timeoutMs: 90_000,
  })
  if (result.exitCode !== 0) throw new Error(`Couldn't set the sandbox's variables: ${(result.stderr ?? '').trim().slice(-300)}`)
}

export const instaboxProvider: SandboxProvider = {
  info: {
    id: ID,
    name: 'Instabox',
    description: 'Firecracker microVMs with Docker inside that pause with their memory when idle and wake on the next command.',
    website: 'https://instabox.sh',
    keysUrl: 'https://dashboard.instabox.sh/api-keys',
    fields: [{ key: 'apiKey', label: 'API key', secret: true, required: true, placeholder: 'ibk_…' }],
    primaryField: 'apiKey',
    templateLabel: 'Template',
    defaultTemplate: TEMPLATE,
    capabilities: { portsAtCreate: false, pauseWhenIdle: true, snapshots: true },
    sizes: sizeOptions((id) => SIZES[id]),
    platforms: [
      { os: 'macos', fixedLabel: 'Mac, 24 GB', pauseWhenIdle: false, note: 'Pro plan · $0.50/hour, 24-hour minimum' },
      { os: 'windows', sizes: WINDOWS_SIZES, note: 'Pro plan · license $0.04/CPU-hour' },
    ],
  },

  verify: (credentials) =>
    call(async () => {
      await api(credentials)('GET', '/machines', { query: { limit: '1' } })
    }),

  // The sizes this key's workspace may create: on the free plan, 4 CPU / 8 GB alone, so the rest lock and it's picked.
  sizeLimits: async (credentials) => {
    try {
      const me = await api(credentials)<{ allowedSpecs?: { vcpus: number; memMiB: number }[]; org?: { tier?: string } }>('GET', '/me', {
        timeoutMs: 10_000,
      })
      const specs = me.allowedSpecs ?? []
      // Macs and Windows machines are for Pro and up: the free plan's are locked before a start, not refused at one.
      const lockedPlatforms = me.org?.tier === 'free' ? { macos: 'Needs Pro plan', windows: 'Needs Pro plan' } : undefined
      if (!specs.length) return { maxCpus: null, maxMemoryGB: null, lockedPlatforms }
      return {
        maxCpus: Math.max(...specs.map((spec) => spec.vcpus)),
        maxMemoryGB: Math.max(...specs.map((spec) => spec.memMiB)) / 1024,
        allowed: specs.map((spec) => ({ cpus: spec.vcpus, memoryGB: spec.memMiB / 1024 })),
        lockedPlatforms,
      }
    } catch {
      return { maxCpus: null, maxMemoryGB: null }
    }
  },

  create: (credentials, input) =>
    call(async () => {
      const { os } = input
      // A Mac has one size; Windows only some, each the same machine as Linux's.
      const spec = os === 'macos' ? SIZES.small : SIZES[input.size ?? 'small']
      const lifetimeS = Math.ceil(input.timeoutMs / 1000)
      const operation = await lifecycle(credentials)<Operation>('POST', '/machines', {
        body: {
          name: `lunal-${input.sandboxId.toLowerCase()}`,
          // A snapshot keeps the size it was saved at.
          ...(input.snapshot
            ? { snapshotId: input.snapshot }
            : {
                templateId: os ? OS_TEMPLATES[os] : input.template || TEMPLATE,
                // The default size goes unnamed: the free plan refuses any size named, even this one.
                ...(spec !== SIZES.small && { vcpus: spec.cpus, memMiB: spec.memoryGB * 1024 }),
              }),
          // A Mac is leased whole for at least a day: Instabox asks to agree to that.
          ...(os === 'macos' && { acceptMinimumLease: true }),
          ...(os !== 'windows' && { env: input.env }),
          metadata: input.labels,
          // One with a fixed lifetime is deleted at its end; one that pauses, or a Mac, lives until Lunal deletes it.
          ...(!input.pauseWhenIdle && !os && lifetimeS <= 86_400 && { deleteAfterSeconds: Math.max(60, lifetimeS) }),
        },
        timeoutMs: 60_000,
      })
      const done = await settle(credentials, operation, os === 'macos' ? MAC_READY_TIMEOUT_MS : READY_TIMEOUT_MS)
      const externalId = done.machineId ?? operation.machineId
      if (!externalId) throw new Error('Instabox made no sandbox.')
      if (os === 'windows' && input.env) await writeWindowsEnv(credentials, externalId, input.env)
      return { externalId, state: 'RUNNING' as const }
    }),

  getState: (credentials, externalId) =>
    call(async () => {
      try {
        return toState((await getMachine(credentials, externalId)).state)
      } catch (error) {
        if (isGone(error)) return 'TERMINATED'
        throw error
      }
    }),

  // One paused for idleness wakes on it.
  exec: (credentials, externalId, input) =>
    call(async () => {
      const result = await api(credentials)<{ exitCode: number; stdout?: string; stderr?: string }>(
        'POST',
        `${machinePath(externalId)}/exec`,
        {
          body: {
            cmd: input.command,
            cwd: input.cwd,
            envs: input.env,
            timeoutSeconds: Math.min(MAX_EXEC_S, Math.max(1, Math.ceil(input.timeoutMs / 1000))),
          },
          timeoutMs: input.timeoutMs + 30_000,
        },
      )
      return { exitCode: result.exitCode, stdout: truncateOutput(result.stdout ?? ''), stderr: truncateOutput(result.stderr ?? '') }
    }),

  // Publishing a port that's published keeps its URL.
  getBrowserUrl: (credentials, externalId, port) =>
    call(async () => {
      const { url } = await api(credentials)<{ url: string }>('POST', `${machinePath(externalId)}/ports`, {
        body: { port, name: 'Lunal', access: 'public' },
      })
      return { url }
    }),

  // Instabox pauses a full idle period after the lease ends, so the lease is that much shorter than the time asked for.
  keepAwake: (credentials, externalId, timeoutMs) =>
    call(async () => {
      const machine = await ensureRunning(credentials, externalId)
      // A Mac is never paused, so there's nothing to hold off.
      if (machine.suspendable === false) return
      const ttlSeconds = Math.min(3600, Math.max(30, Math.ceil(timeoutMs / 1000) - IDLE_PAUSE_S))
      await api(credentials)('PUT', `${machinePath(externalId)}/activity-leases/${LEASE}`, { body: { ttlSeconds } })
    }),

  // Only the personal key that made a machine may: a workspace's key gets a 403, which doesn't make it a bad key.
  screenLink: (credentials, externalId, ttlMs) =>
    call(async () => {
      try {
        const link = await api(credentials)<{ url: string }>('POST', `${machinePath(externalId)}/desktop/stream`, {
          body: { viewOnly: false, ttlSeconds: Math.min(86_400, Math.max(60, Math.round(ttlMs / 1000))) },
        })
        return link.url
      } catch (error) {
        if (error instanceof ProviderHttpError && error.code === 'permission_denied') return null
        throw error
      }
    }),

  endScreenLinks: (credentials, externalId) =>
    call(async () => {
      await api(credentials)('DELETE', `${machinePath(externalId)}/desktop/stream`)
    }),

  // Saved stopped: quick, and doesn't depend on live snapshots. Memory isn't saved either way.
  snapshot: (credentials, externalId, name) =>
    call(async () => {
      let machine = await getMachine(credentials, externalId)
      // A paused one is woken first, so writes it hadn't flushed are kept.
      if (machine.state === 'suspended' || machine.state === 'suspending') await transition(credentials, externalId, 'resume')
      if (machine.state !== 'stopped' && machine.state !== 'stopping') await transition(credentials, externalId, 'stop')
      const deadline = Date.now() + READY_TIMEOUT_MS
      for (;;) {
        machine = await getMachine(credentials, externalId)
        if (machine.state === 'stopped' && machine.storage?.synced !== false && !machine.operationId) break
        if (Date.now() > deadline) throw Object.assign(new Error('Instabox took too long to save the sandbox.'), { name: 'TimeoutError' })
        await new Promise((resolve) => setTimeout(resolve, 2_000))
      }
      // 1-128 of letters, digits, '.', '_' or '-', from a letter or digit; unique in the workspace.
      const base =
        name
          .replace(/[^A-Za-z0-9._-]+/g, '-')
          .replace(/^[^A-Za-z0-9]+/, '')
          .slice(0, 110) || 'lunal'
      const snapshot = await lifecycle(credentials)<Snapshot>('POST', `${machinePath(externalId)}/snapshots`, {
        body: { name: `${base}-${Date.now().toString(36)}` },
        timeoutMs: 10 * 60_000,
      })
      try {
        await snapshotReady(credentials, snapshot)
      } catch (error) {
        // The caller never learns its id, so it would be left behind.
        await removeSnapshot(credentials, snapshot.id).catch(() => {})
        throw error
      }
      return snapshot.id
    }),

  deleteSnapshot: (credentials, snapshotId) => call(() => removeSnapshot(credentials, snapshotId)),

  destroy: (credentials, externalId) =>
    call(async () => {
      try {
        await whenFree(() => lifecycle(credentials, { 'X-Confirm-Delete': externalId })('DELETE', machinePath(externalId)))
      } catch (error) {
        if (!isGone(error)) throw error
      }
    }),
}
