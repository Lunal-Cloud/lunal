import { env } from '../config/env.js'

/**
 * WEB_ORIGINS entries are exact origins (`https://app.example.com`) or, for hosts
 * whose subdomain changes per instance (a sandbox's preview URL), a wildcard over
 * exactly one leading label: `https://*.preview.example.com`. Same scheme and
 * port are still required, and the wildcard never matches the bare domain or
 * several labels (`a.b.preview...`), so it can't be widened by accident.
 */
const wildcard = (entry: string) => {
  const m = /^(https?):\/\/\*\.([^/*]+)$/.exec(entry)
  return m ? new RegExp(`^${m[1]}://[a-z0-9]([a-z0-9-]*[a-z0-9])?\\.${m[2]!.replace(/[.+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') : null
}

const exact = env.WEB_ORIGINS.filter((o) => !o.includes('*'))
const patterns = env.WEB_ORIGINS.map(wildcard).filter((r): r is RegExp => !!r)

export const isAllowedOrigin = (origin: string | undefined | null): boolean =>
  !!origin && (exact.includes(origin) || patterns.some((r) => r.test(origin)))

/**
 * The `azp` values to accept for a request from `origin`: that origin when it's
 * allowed (Clerk compares exactly, so a pattern match is passed through as the
 * one origin), otherwise only the exact entries.
 */
export const authorizedPartiesFor = (origin: string | undefined | null): string[] =>
  origin && isAllowedOrigin(origin) ? [origin] : exact

/**
 * The parties to hand Clerk for a request. The mobile app is native: it sends no
 * Origin, and Clerk mints its tokens without `azp`, which Clerk's own check
 * refuses. So with no Origin Clerk checks nothing (`[]`) and `requireAuth`
 * checks the claim with `isAzpAllowedWithoutOrigin` instead.
 */
export const clerkPartiesFor = (origin: string | undefined | null): string[] =>
  origin ? authorizedPartiesFor(origin) : []

/** No Origin: a native app's token (no `azp`), or one minted for an exact origin, as before. */
export const isAzpAllowedWithoutOrigin = (azp: unknown): boolean =>
  azp === undefined || azp === null || (typeof azp === 'string' && exact.includes(azp))
