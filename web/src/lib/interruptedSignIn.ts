import type { SignInMethod } from '@/lib/lastSignIn'

/**
 * A sign-in with Apple, Google or GitHub that came back to another browser than it started in
 * (from X's or Instagram's built-in one, say). The Worker sends it to /auth?interrupted=<provider>
 * (web/worker/oauthCallback.ts), which starts it again here by itself, once.
 */
export const INTERRUPTED_PARAM = 'interrupted'

export type OAuthMethod = Exclude<SignInMethod, 'email'>

const KEY = 'lunal.signin.restarted'
/** Interrupted again this soon: it isn't going to work by itself, so stop and say so. */
const AGAIN_MS = 2 * 60_000

const isOAuthMethod = (value: string | null): value is OAuthMethod => value === 'apple' || value === 'google' || value === 'github'

/** The sign-in to start again, or null to leave it to them. Counts as the one try. */
export function takeRestart(provider: string | null, now = Date.now()): OAuthMethod | null {
  if (!isOAuthMethod(provider)) return null
  try {
    // localStorage, not sessionStorage: the next way back can open in another tab.
    const last = Number(localStorage.getItem(KEY))
    if (last && now - last < AGAIN_MS) return null
    localStorage.setItem(KEY, String(now))
    return provider
  } catch {
    // Storage blocked: nothing would stop a loop.
    return null
  }
}
