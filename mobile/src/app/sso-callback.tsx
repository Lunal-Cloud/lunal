import { useAuth } from '@clerk/expo'
import { Redirect } from 'expo-router'
import Loader from '@/components/Loader'

/**
 * Where Google and GitHub send people back (lunal://sso-callback, or the web
 * popup). useOAuth finishes the sign-in; this only moves on once it has.
 */
export default function SsoCallback() {
  const { isLoaded, isSignedIn } = useAuth()
  if (!isLoaded) return <Loader message="Signing you in…" />
  return <Redirect href={isSignedIn ? '/' : '/sign-in'} />
}
