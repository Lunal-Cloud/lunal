import { useEffect, useRef } from 'react'
import AppLoader from '@/components/shared/AppLoader'
import { useAuth } from '@/hooks/useAuth'
import { takeRestart } from '@/lib/interruptedSignIn'
import { noteSignInAttempt } from '@/lib/lastSignIn'
import { toast } from '@/lib/toast'

/** Starts an interrupted sign-in again (lib/interruptedSignIn.ts). `onGiveUp` brings the sign-in card back. */
export default function RestartSignIn({ provider, onGiveUp }: { provider: string; onGiveUp: () => void }) {
  const { loginWithOAuth, isReady } = useAuth()
  const started = useRef(false)

  useEffect(() => {
    if (!isReady || started.current) return
    started.current = true
    const giveUp = () => {
      toast.error("Sign-in didn't finish. Please try again.")
      onGiveUp()
    }
    const method = takeRestart(provider)
    if (!method) return giveUp()
    noteSignInAttempt(method)
    loginWithOAuth(`oauth_${method}`).catch(giveUp)
  }, [isReady, provider, loginWithOAuth, onGiveUp])

  // Back from the provider's page to this one, kept as it was: the loader would never end.
  useEffect(() => {
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted) onGiveUp()
    }
    window.addEventListener('pageshow', onShow)
    return () => window.removeEventListener('pageshow', onShow)
  }, [onGiveUp])

  return <AppLoader message="Signing you in…" />
}
