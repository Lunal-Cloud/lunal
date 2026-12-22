import { KoyebApi, Sandbox, SandboxApiError, SandboxRequestError, SandboxTimeoutError } from '@koyeb/sandbox-sdk'
import { sizeOptions, type Credentials, type MachineSize, type SandboxProvider, type SandboxState } from '../types.js'
import { statusToKind, truncateOutput, withProviderErrors } from '../util.js'

/*
 * Koyeb sandboxes: microVMs (Kata on Cloud Hypervisor) that scale to zero
 * after an idle timeout and wake on the next request. Commands go through
 * Koyeb's executor, which lives in its sandbox image, so sandboxes start from
 * that image and get the daemon at start.
 */

/** The longest a sandbox stays in Light Sleep (memory kept) before Deep Sleep: 6 hours. */
const LIGHT_SLEEP_MAX_S = 6 * 60 * 60

const ID = 'koyeb'
const BASE_IMAGE = 'koyeb/sandbox'
/** Koyeb's instance types for our sizes: the nearest with at least the CPUs. */
const INSTANCE: Record<MachineSize, { type: string; cpus: number; memoryGB: number } | string> = {
  xsmall: { type: 'large', cpus: 2, memoryGB: 4 },
  small: { type: 'xlarge', cpus: 4, memoryGB: 8 },
  medium: { type: '2xlarge', cpus: 8, memoryGB: 16 },
  large: 'Not on Koyeb',
  xlarge: 'Not on Koyeb',
}

const classify = (error: unknown) => {
  if (error instanceof SandboxApiError) return statusToKind(error.status)
  if (error instanceof SandboxRequestError) return statusToKind(error.status_code)
  if (error instanceof SandboxTimeoutError) return 'timeout'
  return statusToKind((error as { status?: number })?.status)
}

const call = <T>(fn: () => Promise<T>) => withProviderErrors(ID, classify, fn)

const isGone = (error: unknown) =>
  (error instanceof SandboxApiError && (error.status === 404 || error.status === 410)) ||
  (error instanceof SandboxRequestError && error.status_code === 404)

const toState = (status: string | undefined): SandboxState => {
  switch (status) {
    case 'HEALTHY':
    case 'DEGRADED':
      return 'RUNNING'
    case 'PAUSED':
    case 'PAUSING':
      return 'STOPPED'
    case 'DELETING':
    case 'DELETED':
      return 'TERMINATED'
    case 'UNHEALTHY':
      return 'ERROR'
    default:
      return 'STARTING'
  }
}

const connect = (credentials: Credentials, externalId: string) => Sandbox.get_from_id(externalId, credentials.token)

export const koyebProvider: SandboxProvider = {
  info: {
    id: ID,
    name: 'Koyeb',
    description: 'microVM sandboxes that scale to zero when idle and wake on the next request.',
    website: 'https://www.koyeb.com/sandboxes',
    keysUrl: 'https://app.koyeb.com/settings/api',
    fields: [
      { key: 'token', label: 'API token', secret: true, required: true },
      {
        key: 'region',
        label: 'Region',
        secret: false,
        required: false,
        options: [
          { value: 'na', label: 'North America' },
          { value: 'eu', label: 'Europe' },
          { value: 'ap', label: 'Asia Pacific' },
        ],
      },
    ],
    primaryField: 'token',
    templateLabel: 'Image',
    defaultTemplate: BASE_IMAGE,
    capabilities: { portsAtCreate: false, pauseWhenIdle: true, snapshots: false },
    sizes: sizeOptions((id) => INSTANCE[id]),
  },

  verify: (credentials) =>
    call(async () => {
      await Sandbox.list({ api_token: credentials.token })
    }),

  create: (credentials, input) =>
    call(async () => {
      const instance = INSTANCE[input.size ?? 'xsmall']
      const sandbox = await Sandbox.create({
        api_token: credentials.token,
        image: input.template || BASE_IMAGE,
        name: `lunal-${input.sandboxId.toLowerCase()}`.slice(0, 63),
        instance_type: typeof instance === 'string' ? 'large' : instance.type,
        env: input.env,
        region: credentials.region || 'na',
        // Asleep after this long without requests; 0 keeps it up until deleted.
        idle_timeout: input.pauseWhenIdle ? Math.ceil(input.timeoutMs / 1000) : 0,
        // Light Sleep first, which keeps memory and running processes; Deep Sleep (disk only) only after the longest wait Koyeb allows.
        ...(input.pauseWhenIdle && { _experimental_enable_light_sleep: true, _experimental_deep_sleep_value: LIGHT_SLEEP_MAX_S }),
        ...(!input.pauseWhenIdle && { delete_after_delay: Math.ceil(input.timeoutMs / 1000) }),
        wait_ready: true,
      })
      return { externalId: sandbox.service_id, state: 'RUNNING' as const }
    }),

  getState: (credentials, externalId) =>
    call(async () => {
      try {
        return toState((await new KoyebApi(credentials.token).getService(externalId)).status)
      } catch (error) {
        if (isGone(error)) return 'TERMINATED'
        throw error
      }
    }),

  // A request to a sleeping sandbox wakes it.
  exec: (credentials, externalId, input) =>
    call(async () => {
      const sandbox = await connect(credentials, externalId)
      const result = await sandbox.exec(input.command, {
        cwd: input.cwd,
        env: input.env,
        timeout: Math.ceil(input.timeoutMs / 1000),
        stream: false,
      })
      return { exitCode: result.code, stdout: truncateOutput(result.stdout), stderr: truncateOutput(result.stderr) }
    }),

  destroy: (credentials, externalId) =>
    call(async () => {
      try {
        await new KoyebApi(credentials.token).deleteService(externalId)
      } catch (error) {
        if (!isGone(error)) throw error
      }
    }),
}
