import { useSSO } from '@clerk/expo'
import * as AuthSession from 'expo-auth-session'
import { useState } from 'react'
import { getClerkError } from '@/lib/clerkErrors'

export type OAuthProvider = 'oauth_google' | 'oauth_github'

/**
 * Google and GitHub through Clerk in the system browser (a popup on web), back to
 * the app's `sso-callback` route. Native redirect URLs (lunal://sso-callback) must
 * be allowed in the Clerk dashboard under Native applications.
 */
export function useOAuth() {
  const { startSSOFlow } = useSSO()
  const [pending, setPending] = useState<OAuthProvider | null>(null)

  const signInWith = async (strategy: OAuthProvider): Promise<string | null> => {
    setPending(strategy)
    try {
      const { createdSessionId, setActive } = await startSSOFlow({
        strategy,
        redirectUrl: AuthSession.makeRedirectUri({ path: 'sso-callback' }),
      })
      if (createdSessionId && setActive) await setActive({ session: createdSessionId })
      // No session and no error: they closed the browser. Nothing to say.
      return null
    } catch (error) {
      return getClerkError(error).message || (error instanceof Error ? error.message : 'Sign-in failed.')
    } finally {
      setPending(null)
    }
  }

  return { signInWith, pending }
}
