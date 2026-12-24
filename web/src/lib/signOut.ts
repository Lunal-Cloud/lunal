/**
 * Lunal's website, where signing out ends up: the app's own sign-in page when
 * there's none for this copy of the app (self-hosted).
 */
const SIGNED_OUT_URL =
  window.location.hostname === 'app.lunal.cloud' ? 'https://lunal.cloud/' : import.meta.env.DEV ? 'http://localhost:4321/' : '/auth'

let signingOut = false

/** From the click until the page is left: the sign-in page shows the loader instead of itself. */
export const isSigningOut = () => signingOut
export const setSigningOut = (value: boolean) => {
  signingOut = value
}

/** A full page load, so nothing of the account stays in memory. */
export const leaveSignedOut = () => window.location.replace(SIGNED_OUT_URL)
