import { APIError, ExecError, SpritesClient } from '@fly/sprites'
import { MACHINE_SPECS, sizeOptions, type Credentials, type SandboxProvider, type SandboxState } from '../types.js'
import { shellScript } from '../rest.js'
import { statusToKind, truncateOutput, withProviderErrors } from '../util.js'

/*
 * Fly.io Sprites: persistent Linux machines (Ubuntu, 100 GB disk) that sleep
 * when idle and wake on the next call, with nothing billed while asleep. No
 * custom images: the daemon is installed at start. A sprite keeps its disk
 * through sleep but not its processes once it goes cold, so the daemon is
 * started again on wake (core does that when it reconnects).
 */

const ID = 'sprites'

const classify = (error: unknown) => {
  if (error instanceof APIError) return statusToKind(error.statusCode)
  return statusToKind((error as { status?: number })?.status)
}

const call = <T>(fn: () => Promise<T>) => withProviderErrors(ID, classify, fn)

const client = (credentials: Credentials) => new SpritesClient(credentials.token)

/** Our sprite names: unique in the organization, lowercase. */
const nameFor = (sandboxId: string) => `lunal-${sandboxId.toLowerCase()}`

const isGone = (error: unknown) => error instanceof APIError && (error.statusCode === 404 || error.statusCode === 410)

const toState = (status: string | undefined): SandboxState => {
  if (status === 'running') return 'RUNNING'
  // Warm and cold sprites are asleep; any call wakes them.
  if (status === 'warm' || status === 'cold' || status === 'suspended') return 'STOPPED'
  return 'STARTING'
}

const text = (value: string | Buffer) => (typeof value === 'string' ? value : value.toString('utf8'))

export const spritesProvider: SandboxProvider = {
  info: {
    id: ID,
    name: 'Sprites',
    description: 'Fly.io’s persistent Linux machines for agents: a 100 GB disk, asleep and free when idle.',
    website: 'https://sprites.dev',
    keysUrl: 'https://sprites.dev',
    fields: [{ key: 'token', label: 'API token', secret: true, required: true }],
    primaryField: 'token',
    templateLabel: 'Base image',
    defaultTemplate: '',
    capabilities: { portsAtCreate: false, pauseWhenIdle: true, snapshots: false },
    sizes: sizeOptions(),
  },

  verify: (credentials) =>
    call(async () => {
      await client(credentials).listSprites({ maxResults: 1 })
    }),

  create: (credentials, input) =>
    call(async () => {
      const spec = MACHINE_SPECS[input.size ?? 'small']
      const sprite = await client(credentials).createSprite(nameFor(input.sandboxId), {
        cpus: spec.cpus,
        ramMB: spec.memoryGB * 1024,
      })
      return { externalId: sprite.name, state: 'RUNNING' as const }
    }),

  getState: (credentials, externalId) =>
    call(async () => {
      try {
        return toState((await client(credentials).getSprite(externalId)).status)
      } catch (error) {
        if (isGone(error)) return 'TERMINATED'
        throw error
      }
    }),

  // Waking a sleeping sprite is part of the call.
  exec: (credentials, externalId, input) =>
    call(async () => {
      const sprite = client(credentials).sprite(externalId)
      try {
        const result = await sprite.execFileHTTP('/bin/sh', ['-c', shellScript(input)], { timeout: input.timeoutMs })
        return { exitCode: result.exitCode, stdout: truncateOutput(text(result.stdout)), stderr: truncateOutput(text(result.stderr)) }
      } catch (error) {
        if (error instanceof ExecError) {
          return { exitCode: error.exitCode, stdout: truncateOutput(text(error.stdout)), stderr: truncateOutput(text(error.stderr)) }
        }
        throw error
      }
    }),

  destroy: (credentials, externalId) =>
    call(async () => {
      try {
        await client(credentials).deleteSprite(externalId)
      } catch (error) {
        if (!isGone(error)) throw error
      }
    }),
}
