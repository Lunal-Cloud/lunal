import { CodeSandbox, VMTier } from '@codesandbox/sdk'
import { sizeOptions, type Credentials, type MachineSize, type SandboxProvider } from '../types.js'
import { truncateOutput, withProviderErrors } from '../util.js'

/*
 * CodeSandbox SDK: Firecracker microVMs that hibernate when idle, keeping
 * memory, and resume in a couple of seconds. Commands run over a session the
 * SDK opens per call. The daemon is installed at start.
 */

const ID = 'codesandbox'
/** Hibernation's bounds, in seconds. */
const HIBERNATE_MIN_S = 60
const HIBERNATE_MAX_S = 86_400
/** How long a token for a port's URL works for. */
const HOST_TOKEN_MS = 60 * 60_000

/** Our sizes on CodeSandbox's tiers. */
const TIERS: Record<MachineSize, VMTier> = {
  xsmall: VMTier.Pico,
  small: VMTier.Nano,
  medium: VMTier.Micro,
  large: VMTier.Small,
  xlarge: VMTier.Medium,
}

// The SDK's errors carry only messages.
const classify = (error: unknown) => {
  const message = error instanceof Error ? error.message : ''
  if (/Unauthorized|401|403/i.test(message)) return 'auth'
  if (/not found/i.test(message)) return 'not_found'
  if (/rate limit|429/i.test(message) || (error as Error)?.name === 'RateLimitError') return 'rate_limited'
  return undefined
}

const call = <T>(fn: () => Promise<T>) => withProviderErrors(ID, classify, fn)

const sdk = (credentials: Credentials) => new CodeSandbox(credentials.apiKey)

/** The SDK's CommandError, for a command that exited non-zero (its type isn't exported). */
const commandFailure = (error: unknown) =>
  error instanceof Error && error.name === 'CommandError' && typeof (error as { exitCode?: unknown }).exitCode === 'number'
    ? (error as Error & { exitCode: number; output: string })
    : undefined

const isGone = (error: unknown) => classify(error) === 'not_found'

const hibernateSeconds = (ms: number) => Math.min(HIBERNATE_MAX_S, Math.max(HIBERNATE_MIN_S, Math.ceil(ms / 1000)))

const timeout = <T>(work: Promise<T>, ms: number) =>
  Promise.race([
    work,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(Object.assign(new Error('The command ran out of time.'), { name: 'TimeoutError' })), ms).unref(),
    ),
  ])

export const codesandboxProvider: SandboxProvider = {
  info: {
    id: ID,
    name: 'CodeSandbox',
    description: 'microVMs that hibernate when idle, keeping memory, and resume in seconds.',
    website: 'https://codesandbox.io/sdk',
    keysUrl: 'https://codesandbox.io/t/api',
    fields: [{ key: 'apiKey', label: 'API token', secret: true, required: true, placeholder: 'csb_…' }],
    primaryField: 'apiKey',
    templateLabel: 'Template ID',
    defaultTemplate: '',
    capabilities: { portsAtCreate: false, pauseWhenIdle: true, snapshots: false },
    sizes: sizeOptions((id) => ({ cpus: TIERS[id].cpuCores, memoryGB: TIERS[id].memoryGiB })),
  },

  verify: (credentials) =>
    call(async () => {
      await sdk(credentials).sandboxes.list({ limit: 1 })
    }),

  create: (credentials, input) =>
    call(async () => {
      const sandbox = await sdk(credentials).sandboxes.create({
        ...(input.template && { id: input.template }),
        title: `lunal-${input.sandboxId}`,
        privacy: 'private',
        tags: ['lunal'],
        vmTier: TIERS[input.size ?? 'small'],
        hibernationTimeoutSeconds: hibernateSeconds(input.timeoutMs),
      })
      return { externalId: sandbox.id, state: 'RUNNING' as const }
    }),

  getState: (credentials, externalId) =>
    call(async () => {
      const client = sdk(credentials)
      try {
        await client.sandboxes.get(externalId)
      } catch (error) {
        if (isGone(error)) return 'TERMINATED'
        throw error
      }
      const running = await client.sandboxes.listRunning()
      return running.vms.some((vm: { id?: string }) => vm.id === externalId) ? 'RUNNING' : 'STOPPED'
    }),

  // Resuming wakes a hibernated sandbox; a session runs the command.
  exec: (credentials, externalId, input) =>
    call(async () => {
      const sandbox = await sdk(credentials).sandboxes.resume(externalId)
      const session = await sandbox.connect()
      try {
        const output: string = await timeout(session.commands.run(input.command, { cwd: input.cwd, env: input.env }), input.timeoutMs)
        return { exitCode: 0, stdout: truncateOutput(output), stderr: '' }
      } catch (error) {
        const failed = commandFailure(error)
        if (failed) return { exitCode: failed.exitCode, stdout: truncateOutput(failed.output ?? ''), stderr: '' }
        throw error
      } finally {
        session.dispose()
      }
    }),

  // Its sandboxes are private: a token in the URL opens the port.
  getBrowserUrl: (credentials, externalId, port) =>
    call(async () => {
      const { hosts } = sdk(credentials)
      const expiresAt = Date.now() + HOST_TOKEN_MS
      const token = await hosts.createToken(externalId, { expiresAt: new Date(expiresAt) })
      return { url: hosts.getUrl(token, port), expiresAt }
    }),

  keepAwake: (credentials, externalId, timeoutMs) =>
    call(async () => {
      const sandbox = await sdk(credentials).sandboxes.resume(externalId)
      await sandbox.updateHibernationTimeout(hibernateSeconds(timeoutMs))
    }),

  destroy: (credentials, externalId) =>
    call(async () => {
      try {
        await sdk(credentials).sandboxes.delete(externalId)
      } catch (error) {
        if (!isGone(error)) throw error
      }
    }),
}
