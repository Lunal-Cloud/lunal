import { Platform } from 'react-native'

const key = process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY?.trim()

/** Null until mobile/.env has a real key: the app shows how to set it. */
export const clerkPublishableKey = key && key !== 'pk_test_xxx' ? key : null

/**
 * Core's API, with `/api` and without a trailing slash. The web build calls its
 * own origin, which Metro passes to core (metro.config.js), so it works behind a
 * preview URL too; the native apps need a URL the phone can reach.
 */
export const apiUrl = (
  (Platform.OS === 'web' ? process.env.EXPO_PUBLIC_WEB_API_URL : process.env.EXPO_PUBLIC_API_URL)?.trim() ||
  (Platform.OS === 'web' ? '/api' : 'http://localhost:4000/api')
).replace(/\/+$/, '')
