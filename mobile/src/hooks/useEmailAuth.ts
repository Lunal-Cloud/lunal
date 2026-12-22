import { useClerk } from '@clerk/expo'
// The classic custom-flow hooks, as web uses (`@clerk/react/legacy`).
import { useSignIn, useSignUp } from '@clerk/expo/legacy'
import { useRef } from 'react'
import { getClerkError, isExistingIdentifier, isIdentifierNotFound, isSessionExists } from '@/lib/clerkErrors'

export type AuthResult =
  | { ok: true; status: 'signed_in' }
  | { ok: true; status: 'verify_code'; message: string }
  | { ok: false; message: string }

// Second factors finished with a 6-digit code. Clerk's "client trust" (a sign-in
// from a new device) uses email_code.
type SecondFactor = 'email_code' | 'phone_code' | 'totp'
const SECOND_FACTOR_ORDER: SecondFactor[] = ['email_code', 'phone_code', 'totp']
const SECOND_FACTOR_MESSAGE: Record<SecondFactor, string> = {
  email_code: 'We sent a 6-digit code to your email. Enter it to finish signing in.',
  phone_code: 'We sent a 6-digit code by text message. Enter it to finish signing in.',
  totp: 'Enter the 6-digit code from your authenticator app to finish signing in.',
}

// Clerk Protect wants a bot check that only its web UI can show (not native custom flows yet).
const PROTECT_CHECK: AuthResult = {
  ok: false,
  message: "Clerk asked for a bot check this app can't show yet. Sign up on the web, then sign in here.",
}

const NOT_READY: AuthResult = { ok: false, message: 'Sign-in is still loading. Try again in a moment.' }
const SIGNED_IN: AuthResult = { ok: true, status: 'signed_in' }

/**
 * Email and password sign-in, sign-up and password reset, the same flows as web
 * (web/src/hooks/useAuth.ts). Once a session is active the root layout's guard
 * swaps to the app, so nothing here navigates.
 */
export function useEmailAuth() {
  const { signIn, setActive, isLoaded } = useSignIn()
  const { signUp, isLoaded: isSignUpLoaded } = useSignUp()
  const clerk = useClerk()
  const secondFactor = useRef<SecondFactor | null>(null)

  const activate = async (sessionId: string | null) => {
    if (!sessionId || !setActive) return { ok: false, message: "Couldn't start the session. Try again." } as AuthResult
    await setActive({ session: sessionId })
    return SIGNED_IN
  }

  const fail = (error: unknown, fallback: string): AuthResult => {
    const { code, message } = getClerkError(error)
    if (isSessionExists(code)) return SIGNED_IN
    return { ok: false, message: message || fallback }
  }

  const beginSecondFactor = async (): Promise<AuthResult> => {
    const supported = signIn?.supportedSecondFactors ?? []
    const strategy = SECOND_FACTOR_ORDER.find((s) => supported.some((f) => f.strategy === s))
    if (!signIn || !strategy) {
      return { ok: false, message: "This sign-in needs a verification method Lunal doesn't support yet. Try Google or GitHub." }
    }
    secondFactor.current = strategy
    // An authenticator app has nothing to send.
    if (strategy !== 'totp') await signIn.prepareSecondFactor({ strategy })
    return { ok: true, status: 'verify_code', message: SECOND_FACTOR_MESSAGE[strategy] }
  }

  /** Strict sign-in: never creates an account. */
  const signInWithEmail = async (email: string, password: string): Promise<AuthResult> => {
    if (!isLoaded || !signIn) return NOT_READY
    if (clerk.session) return SIGNED_IN
    try {
      const attempt = await signIn.create({ strategy: 'password', identifier: email, password })
      if (attempt.status === 'complete') return await activate(attempt.createdSessionId)
      if (attempt.status === 'needs_client_trust' || attempt.status === 'needs_second_factor') return await beginSecondFactor()
      if (attempt.status === 'needs_protect_check') return PROTECT_CHECK
      return { ok: false, message: 'Additional verification is required for this sign-in.' }
    } catch (error) {
      if (isIdentifierNotFound(getClerkError(error).code)) {
        return { ok: false, message: 'No account found with that email and password.' }
      }
      return fail(error, 'Email sign-in failed.')
    }
  }

  const sendSignUpCode = () => signUp?.prepareEmailAddressVerification({ strategy: 'email_code' })

  const signUpWithEmail = async (email: string, password: string): Promise<AuthResult> => {
    if (!isSignUpLoaded || !signUp) return NOT_READY
    if (clerk.session) return SIGNED_IN
    try {
      const attempt = await signUp.create({ emailAddress: email, password })
      if (attempt.status === 'complete') return await activate(attempt.createdSessionId)
      if (attempt.missingFields.includes('protect_check') && !attempt.unverifiedFields.includes('email_address')) return PROTECT_CHECK
      if (attempt.unverifiedFields.includes('email_address')) {
        await sendSignUpCode()
        return { ok: true, status: 'verify_code', message: 'We sent a 6-digit code to your email. Enter it to finish signing up.' }
      }
      return { ok: false, message: 'Signup needs more information before it can continue.' }
    } catch (error) {
      if (
        isExistingIdentifier(getClerkError(error).code) &&
        signUp.emailAddress?.toLowerCase() === email.toLowerCase() &&
        signUp.unverifiedFields.includes('email_address')
      ) {
        await sendSignUpCode()
        return { ok: true, status: 'verify_code', message: 'That email is already awaiting verification. We sent a new code.' }
      }
      return fail(error, 'Unable to create an account.')
    }
  }

  const verifySignUpCode = async (code: string): Promise<AuthResult> => {
    if (!isSignUpLoaded || !signUp) return NOT_READY
    try {
      const attempt = await signUp.attemptEmailAddressVerification({ code })
      if (attempt.status === 'complete') return await activate(attempt.createdSessionId)
      if (attempt.missingFields.includes('protect_check')) return PROTECT_CHECK
      return { ok: false, message: "That code didn't work. Please try again." }
    } catch (error) {
      return fail(error, 'Invalid or expired verification code.')
    }
  }

  const resendSignUpCode = async (): Promise<AuthResult> => {
    try {
      await sendSignUpCode()
      return { ok: true, status: 'verify_code', message: 'We sent a new code to your email.' }
    } catch (error) {
      return fail(error, 'Unable to resend the code.')
    }
  }

  const verifySignInCode = async (code: string): Promise<AuthResult> => {
    const strategy = secondFactor.current
    if (!isLoaded || !signIn || !strategy) return { ok: false, message: 'Sign-in expired. Please start again.' }
    try {
      const attempt = await signIn.attemptSecondFactor({ strategy, code })
      if (attempt.status === 'complete') return await activate(attempt.createdSessionId)
      return { ok: false, message: "That code didn't work. Please try again." }
    } catch (error) {
      return fail(error, 'Invalid or expired verification code.')
    }
  }

  const resendSignInCode = async (): Promise<AuthResult> => {
    const strategy = secondFactor.current
    if (!isLoaded || !signIn || !strategy) return { ok: false, message: 'Sign-in expired. Please start again.' }
    try {
      if (strategy !== 'totp') await signIn.prepareSecondFactor({ strategy })
      return { ok: true, status: 'verify_code', message: SECOND_FACTOR_MESSAGE[strategy] }
    } catch (error) {
      return fail(error, 'Unable to resend the code.')
    }
  }

  const sendPasswordResetCode = async (email: string): Promise<AuthResult> => {
    if (!isLoaded || !signIn) return NOT_READY
    try {
      await signIn.create({ strategy: 'reset_password_email_code', identifier: email })
      return { ok: true, status: 'verify_code', message: 'We sent a 6-digit code to your email.' }
    } catch (error) {
      if (isIdentifierNotFound(getClerkError(error).code)) return { ok: false, message: 'No account found with that email.' }
      return fail(error, 'Unable to send a reset code.')
    }
  }

  const resetPassword = async (code: string, password: string): Promise<AuthResult> => {
    if (!isLoaded || !signIn) return NOT_READY
    try {
      const attempt = await signIn.attemptFirstFactor({ strategy: 'reset_password_email_code', code, password })
      if (attempt.status === 'complete') return await activate(attempt.createdSessionId)
      if (attempt.status === 'needs_client_trust' || attempt.status === 'needs_second_factor') return await beginSecondFactor()
      return { ok: false, message: "That code didn't work. Please try again." }
    } catch (error) {
      return fail(error, 'Invalid or expired code.')
    }
  }

  return {
    signInWithEmail,
    signUpWithEmail,
    verifySignUpCode,
    resendSignUpCode,
    verifySignInCode,
    resendSignInCode,
    sendPasswordResetCode,
    resetPassword,
  }
}
