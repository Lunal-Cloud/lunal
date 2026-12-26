import type { TokenStorage } from '@clerk/electron'
import { safeStorage } from 'electron'
import { Store } from './store.ts'

const store = new Store<Record<string, string>>('session.json')
/** Decrypted once: Clerk asks for its token before every request. */
const known = new Map<string, string>()

/** Clerk's session token, encrypted with a key in the Mac's keychain. Never written in the clear. */
export const sessionToken: TokenStorage & { saved: () => Promise<void> } = {
  getItem(key) {
    const cached = known.get(key)
    if (cached !== undefined) return cached
    const sealed = store.get()[key]
    if (!sealed) return null
    try {
      const value = safeStorage.decryptString(Buffer.from(sealed, 'base64'))
      known.set(key, value)
      return value
    } catch {
      // The keychain's key changed or was refused: they sign in again.
      return null
    }
  },
  async setItem(key, value) {
    if (known.get(key) === value) return
    known.set(key, value)
    if (!safeStorage.isEncryptionAvailable()) return
    await store.set({ [key]: safeStorage.encryptString(value).toString('base64') })
  },
  async removeItem(key) {
    known.delete(key)
    await store.set({ [key]: '' })
  },
  saved: () => store.saved(),
}
