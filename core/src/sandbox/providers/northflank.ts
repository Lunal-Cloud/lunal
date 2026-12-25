import { ApiClient, ApiClientInMemoryContextProvider } from '@northflank/js-client'
import { sizeOptions, type Credentials, type MachineSize, type SandboxProvider, type SandboxState } from '../types.js'
import { shellScript } from '../rest.js'
import { statusToKind, truncateOutput, withProviderErrors } from '../util.js'
import { env } from '../../config/env.js'

/*
 * Northflank: each sandbox is a deployment service in the user's project,
 * running an image that sleeps until commands arrive over Northflank's exec
 * API. Services run until stopped; no idle pause. The daemon is installed at
 * start, so the default image carries curl and git: Lunal's sandbox image, which
 * has the daemon already (so nothing is downloaded), and its tools.
 */

const ID = 'northflank'
const IMAGE = env.SANDBOX_IMAGE
/** Goes in the port's public address. */
const PORT_NAME = 'lunal'

/** Our sizes on Northflank's compute plans. */
const PLANS: Record<MachineSize, string> = {
  xsmall: 'nf-compute-100-4',
  small: 'nf-compute-200-8',
  medium: 'nf-compute-400-16',
  large: 'nf-compute-800-32',
  xlarge: 'nf-compute-1600-64',
}

const call = <T>(fn: () => Promise<T>) => withProviderErrors(ID, (error) => statusToKind((error as { status?: number })?.status), fn)

/** One client per token: each keeps its own exec connections. */
const clients = new Map<string, Promise<ApiClient>>()
const MAX_CLIENTS = 100
const client = (credentials: Credentials) => {
  const token = credentials.apiKey!
  let found = clients.get(token)
  if (!found) {
    found = (async () => {
      const context = new ApiClientInMemoryContextProvider()
      await context.addContext({ name: 'lunal', token })
      return new ApiClient(context, { throwErrorOnHttpErrorCode: true })
    })()
    found.catch(() => clients.delete(token))
    if (clients.size >= MAX_CLIENTS) clients.delete(clients.keys().next().value!)
    clients.set(token, found)
  }
  return found
}

/** What we read off a deployment service (Northflank types every service kind as one union). */
type ServiceView = { deployment?: { instances?: number }; status?: { deployment?: { status?: string } } }
const serviceOf = async (credentials: Credentials, serviceId: string) =>
  (await (await client(credentials)).get.service({ parameters: where(credentials, serviceId) })).data as ServiceView

const where = (credentials: Credentials, serviceId: string) => ({ projectId: credentials.projectId!, serviceId })

const isGone = (error: unknown) => (error as { status?: number })?.status === 404

const timeout = <T>(work: Promise<T>, ms: number) =>
  Promise.race([
    work,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(Object.assign(new Error('The command ran out of time.'), { name: 'TimeoutError' })), ms).unref(),
    ),
  ])

export const northflankProvider: SandboxProvider = {
  info: {
    id: ID,
    name: 'Northflank',
    description: 'Containers run as services in your Northflank project, on its compute plans.',
    website: 'https://northflank.com',
    keysUrl: 'https://app.northflank.com/s/account/settings/api/tokens',
    fields: [
      { key: 'apiKey', label: 'API token', secret: true, required: true },
      { key: 'projectId', label: 'Project ID', secret: false, required: true, placeholder: 'my-project' },
    ],
    primaryField: 'apiKey',
    templateLabel: 'Image',
    defaultTemplate: IMAGE,
    capabilities: { portsAtCreate: false, pauseWhenIdle: false, snapshots: false },
    sizes: sizeOptions(),
  },

  verify: (credentials) =>
    call(async () => {
      await (await client(credentials)).get.project({ parameters: { projectId: credentials.projectId! } })
    }),

  create: (credentials, input) =>
    call(async () => {
      const api = await client(credentials)
      const created = await api.create.service.deployment({
        parameters: { projectId: credentials.projectId! },
        data: {
          name: `lunal-${input.sandboxId.toLowerCase()}`.slice(0, 39),
          tags: [],
          billing: { deploymentPlan: PLANS[input.size ?? 'small'] },
          deployment: {
            instances: 1,
            external: { imagePath: input.template || IMAGE },
            docker: { configType: 'customCommand', customCommand: 'sleep infinity' },
          },
          runtimeEnvironment: input.env ?? {},
        },
      })
      return { externalId: created.data.id, state: 'STARTING' as const }
    }),

  getState: (credentials, externalId) =>
    call(async (): Promise<SandboxState> => {
      try {
        const data = await serviceOf(credentials, externalId)
        if (data.deployment?.instances === 0) return 'STOPPED'
        switch (data.status?.deployment?.status) {
          case 'COMPLETED':
            return 'RUNNING'
          case 'FAILED':
            return 'ERROR'
          default:
            return 'STARTING'
        }
      } catch (error) {
        if (isGone(error)) return 'TERMINATED'
        throw error
      }
    }),

  exec: (credentials, externalId, input) =>
    call(async () => {
      const api = await client(credentials)
      const result = await timeout(
        api.exec.execServiceCommand(where(credentials, externalId), { command: ['/bin/sh', '-c', shellScript(input)] }),
        input.timeoutMs,
      )
      return {
        exitCode: result.commandResult.exitCode,
        stdout: truncateOutput(result.stdOut),
        stderr: truncateOutput(result.stdErr || (result.commandResult.status === 'Failure' ? (result.commandResult.message ?? '') : '')),
      }
    }),

  // Setting ports replaces them all, so a service the user has given ports of their own is left as it is.
  getBrowserUrl: (credentials, externalId, port) =>
    call(async () => {
      const api = await client(credentials)
      const parameters = where(credentials, externalId)
      const find = async () => (await api.get.service.ports({ parameters })).data.ports
      let ports = await find()
      if (!ports.length) {
        await api.update.service.ports({
          parameters,
          data: { ports: [{ name: PORT_NAME, internalPort: port, public: true, protocol: 'HTTP' }] },
        })
        ports = await find()
      }
      const found = ports.find((open) => open.internalPort === port && open.public)
      return found?.dns ? { url: `https://${found.dns}` } : null
    }),

  // A stopped (scaled to zero) service comes back with one instance.
  keepAwake: (credentials, externalId) =>
    call(async () => {
      const data = await serviceOf(credentials, externalId)
      if (data.deployment?.instances === 0)
        await (await client(credentials)).resume.service({ parameters: where(credentials, externalId), data: { instances: 1 } })
    }),

  destroy: (credentials, externalId) =>
    call(async () => {
      try {
        await (await client(credentials)).delete.service({ parameters: where(credentials, externalId) })
      } catch (error) {
        if (!isGone(error)) throw error
      }
    }),
}
