// A message for the sign-in screen to show once (after core refused the session,
// which signs out and swaps screens). React Native Web has no Alert.
let notice: string | null = null

export const setAuthNotice = (message: string) => {
  notice = message
}

export const takeAuthNotice = () => {
  const message = notice
  notice = null
  return message
}
