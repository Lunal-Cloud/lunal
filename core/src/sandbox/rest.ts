import type { ExecInput } from './types.js'
import { statusToKind } from './util.js'

/*
 * For adapters that call a provider's HTTP API directly (no SDK, or an SDK
 * that keeps one global login, which won't do with many users' keys).
 */

/** A provider answered with an error status. */
export class ProviderHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** The provider's own error code, where its error body has one. */
    readonly code?: string,
  ) {
    super(message)
    this.name = 'ProviderHttpError'
  }
}

/** Picks the error kind from the HTTP status, for `withProviderErrors`. */
export const classifyHttp = (error: unknown) => statusToKind((error as { status?: number })?.status)

const DEFAULT_TIMEOUT_MS = 60_000

/** The provider's own error message, out of whatever shape its error body has. */
const messageOf = (body: string, status: number) => {
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>
    const found = [parsed.message, parsed.error, (parsed.error as Record<string, unknown> | undefined)?.message, parsed.detail]
      .find((value) => typeof value === 'string' && value.trim())
    if (typeof found === 'string') return found
  } catch {
    // Not JSON.
  }
  return body.trim().slice(0, 300) || `HTTP ${status}`
}

/** The provider's own error code (`code` or `error.code`), where its error body has one. */
const codeOf = (body: string) => {
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>
    const code = parsed.code ?? (parsed.error as Record<string, unknown> | undefined)?.code
    return typeof code === 'string' ? code : undefined
  } catch {
    return undefined
  }
}

/** A JSON client for one provider account: its base URL and auth headers. */
export const restClient =
  (base: string, headers: Record<string, string>) =>
  async <T = unknown>(
    method: string,
    path: string,
    options: { body?: unknown; query?: Record<string, string | undefined>; timeoutMs?: number } = {},
  ): Promise<T> => {
    const url = new URL(base.replace(/\/$/, '') + path)
    for (const [key, value] of Object.entries(options.query ?? {})) if (value !== undefined) url.searchParams.set(key, value)
    const response = await fetch(url, {
      method,
      headers: { Accept: 'application/json', ...(options.body !== undefined && { 'Content-Type': 'application/json' }), ...headers },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    })
    const text = await response.text()
    if (!response.ok) throw new ProviderHttpError(response.status, messageOf(text, response.status), codeOf(text))
    if (!text) return undefined as T
    try {
      return JSON.parse(text) as T
    } catch {
      return text as T
    }
  }

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`

/**
 * One shell script that runs `input.command` with its env and working folder,
 * for providers whose exec takes only a command line.
 */
export const shellScript = (input: Pick<ExecInput, 'command' | 'cwd' | 'env'>) => {
  const exports = Object.entries(input.env ?? {})
    .filter(([key]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key))
    .map(([key, value]) => `export ${key}=${quote(value)}`)
  const cd = input.cwd ? [`cd ${quote(input.cwd)} || exit 1`] : []
  return [...exports, ...cd, input.command].join('\n')
}

/** The polling wait for a machine to come up: checks `ready` until it says so, or gives up. */
export const waitFor = async (ready: () => Promise<boolean>, timeoutMs: number, everyMs = 1_000) => {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await ready()) return
    await new Promise((resolve) => setTimeout(resolve, everyMs))
  }
  throw Object.assign(new Error('The sandbox took too long to start.'), { name: 'TimeoutError' })
}
