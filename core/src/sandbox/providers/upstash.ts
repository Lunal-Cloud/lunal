import { Box, BoxError } from '@upstash/box'
import { MACHINE_SPECS, type Credentials, type MachineSize, type SandboxProvider, type SandboxState } from '../types.js'
import { shellScript } from '../rest.js'
import { statusToKind, truncateOutput, withProviderErrors } from '../util.js'

/*
 * Upstash Box: durable Debian containers billed by active CPU time. A box
 * pauses on its own when idle, keeping its disk, and resumes on use. Its
 * runtime image is Upstash's; the daemon is installed at start.
 */

const ID = 'upstash'
/** Box sizes for ours; Upstash names three. */
const SIZE: Record<MachineSize, 'small' | 'medium' | 'large' | string> = {
  xsmall: 'small',
  small: 'medium',
  medium: 'large',
  large: 'Not on Upstash Box',
  xlarge: 'Not on Upstash Box',
}

const call = <T>(fn: () => Promise<T>) =>
  withProviderErrors(ID, (error) => (error instanceof BoxError ? statusToKind(error.statusCode) : undefined), fn)

const options = (credentials: Credentials) => ({ apiKey: credentials.apiKey })

const isGone = (error: unknown) => error instanceof BoxError && (error.statusCode === 404 || error.statusCode === 410)

const toState = (status: string): SandboxState => {
  switch (status) {
    case 'running':
    case 'idle':
    case 'ready':
      return 'RUNNING'
    case 'paused':
    case 'pausing':
      return 'STOPPED'
    case 'deleted':
      return 'TERMINATED'
    case 'error':
      return 'ERROR'
    default:
      return 'STARTING'
  }
}

export const upstashProvider: SandboxProvider = {
  info: {
    id: ID,
    name: 'Upstash Box',
    description: 'Durable containers billed by active CPU time that pause when idle and resume weeks later.',
    website: 'https://upstash.com/docs/box',
    keysUrl: 'https://console.upstash.com/box',
    fields: [{ key: 'apiKey', label: 'API key', secret: true, required: true, placeholder: 'box_…' }],
    primaryField: 'apiKey',
    templateLabel: 'Runtime',
    defaultTemplate: 'node',
    capabilities: { portsAtCreate: false, pauseWhenIdle: true, snapshots: true },
    sizes: (['xsmall', 'small', 'medium', 'large', 'xlarge'] as const).map((id) => ({
      id,
      ...MACHINE_SPECS[id],
      ...(SIZE[id]!.startsWith('Not') && { unavailable: SIZE[id] }),
    })),
  },

  verify: (credentials) =>
    call(async () => {
      await Box.list(options(credentials))
    }),

  create: (credentials, input) =>
    call(async () => {
      const size = SIZE[input.size ?? 'xsmall']
      const config = {
        ...options(credentials),
        name: `lunal-${input.sandboxId.toLowerCase()}`,
        runtime: (input.template || 'node') as 'node',
        size: (size?.startsWith('Not') ? 'small' : size) as 'small',
        env: input.env,
      }
      const box = input.snapshot ? await Box.fromSnapshot(input.snapshot, config) : await Box.create(config)
      return { externalId: box.id, state: 'RUNNING' as const }
    }),

  getState: (credentials, externalId) =>
    call(async () => {
      try {
        return toState((await (await Box.get(externalId, options(credentials))).getStatus()).status)
      } catch (error) {
        if (isGone(error)) return 'TERMINATED'
        throw error
      }
    }),

  exec: (credentials, externalId, input) =>
    call(async () => {
      const box = await Box.get(externalId, options(credentials))
      const run = await box.exec.command(shellScript(input))
      return { exitCode: run.exitCode ?? 0, stdout: truncateOutput(run.stdout ?? ''), stderr: truncateOutput(run.stderr ?? '') }
    }),

  keepAwake: (credentials, externalId) =>
    call(async () => {
      const box = await Box.get(externalId, options(credentials))
      if ((await box.getStatus()).status === 'paused') await box.resume()
    }),

  snapshot: (credentials, externalId, name) =>
    call(async () => (await (await Box.get(externalId, options(credentials))).snapshot({ name })).id),

  deleteSnapshot: (credentials, snapshotId) =>
    call(async () => {
      try {
        await Box.deleteSnapshots({ ...options(credentials), snapshotIds: [snapshotId] })
      } catch (error) {
        if (!isGone(error)) throw error
      }
    }),

  destroy: (credentials, externalId) =>
    call(async () => {
      try {
        await (await Box.get(externalId, options(credentials))).delete()
      } catch (error) {
        if (!isGone(error)) throw error
      }
    }),
}
