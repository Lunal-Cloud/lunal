import { isDaemonFrameId } from '@lunal/shared'
import { MethodError } from './rpc.ts'
import { nativePath } from './windows.ts'

/*
 * Checks for params from core. The daemon trusts core, but a malformed call
 * should fail clearly rather than half-run.
 */

const invalid = (key: string, what: string) => new MethodError('invalid_params', `"${key}" must be ${what}.`)

export const object = (params: unknown): Record<string, unknown> => {
  if (typeof params !== 'object' || params === null || Array.isArray(params)) throw invalid('params', 'an object')
  return params as Record<string, unknown>
}

export const string = (params: Record<string, unknown>, key: string, max = 4096): string => {
  const value = params[key]
  if (typeof value !== 'string' || value.length > max) throw invalid(key, `a string of at most ${max} characters`)
  return value
}

export const frameId = (params: Record<string, unknown>) => {
  const id = string(params, 'id', 64)
  if (!isDaemonFrameId(id)) throw invalid('id', 'a non-empty printable ASCII string')
  return id
}

export const optionalString = (params: Record<string, unknown>, key: string, max = 4096) =>
  params[key] === undefined ? undefined : string(params, key, max)

export const int = (params: Record<string, unknown>, key: string, min: number, max: number): number => {
  const value = params[key]
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw invalid(key, `a whole number from ${min} to ${max}`)
  }
  return value
}

/** An absolute path, as this system writes it. */
export const path = (params: Record<string, unknown>, key = 'path') => {
  const value = string(params, key)
  if (!value.startsWith('/')) throw invalid(key, 'an absolute path')
  return nativePath(value)
}

export const optionalPath = (params: Record<string, unknown>, key: string) => {
  const value = optionalString(params, key)
  return value === undefined ? undefined : nativePath(value)
}

export const env = (params: Record<string, unknown>, key = 'env'): Record<string, string> | undefined => {
  const value = params[key]
  if (value === undefined) return undefined
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw invalid(key, 'an object of strings')
  for (const item of Object.values(value)) if (typeof item !== 'string') throw invalid(key, 'an object of strings')
  return value as Record<string, string>
}
