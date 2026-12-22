import { getClerkInstance } from '@clerk/expo'
import { apiUrl } from '@/lib/config'

/** A non-2xx answer from core: its status, and its `{ error: { code, message } }`. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | undefined,
    message: string,
  ) {
    super(message)
  }
}

export const isAuthRejection = (error: unknown) =>
  error instanceof ApiError && (error.status === 401 || error.status === 403)

type Options = { method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; body?: unknown; token?: string | null; timeout?: number }

/** Calls core with a fresh Clerk session token (short-lived, refreshed by Clerk). */
export async function api<T>(path: string, { method = 'GET', body, token, timeout = 12_000 }: Options = {}): Promise<T> {
  const bearer = token !== undefined ? token : await getClerkInstance().session?.getToken()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  try {
    const res = await fetch(`${apiUrl}${path}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    })
    const json = await res.json().catch(() => null)
    if (!res.ok) {
      throw new ApiError(res.status, json?.error?.code, json?.error?.message || `Request failed (${res.status}).`)
    }
    return json as T
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError(0, 'network', "Couldn't reach the server. Check your connection.")
  } finally {
    clearTimeout(timer)
  }
}
