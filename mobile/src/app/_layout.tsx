import { ClerkProvider, useAuth } from '@clerk/expo'
import { tokenCache } from '@clerk/expo/token-cache'
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query'
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router'
import * as SplashScreen from 'expo-splash-screen'
import { StatusBar } from 'expo-status-bar'
import * as WebBrowser from 'expo-web-browser'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { StyleSheet, Text, useColorScheme, View } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { SheetHost } from '@/components/Sheet'
import { clerkPublishableKey } from '@/lib/config'
import { useColors } from '@/lib/theme'

// On web, Google and GitHub sign in in a popup that lands on /sso-callback: this
// hands its result back to the app and closes it.
WebBrowser.maybeCompleteAuthSession()
void SplashScreen.preventAutoHideAsync()

export default function RootLayout() {
  const dark = useColorScheme() === 'dark'
  const c = useColors()
  const base = dark ? DarkTheme : DefaultTheme
  const theme = { ...base, colors: { ...base.colors, background: c.background, card: c.background, text: c.foreground, border: c.border } }
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { staleTime: 5 * 60 * 1000, retry: 2 } } }),
  )

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
    <ThemeProvider value={theme}>
      {clerkPublishableKey ? (
        <ClerkProvider publishableKey={clerkPublishableKey} tokenCache={tokenCache}>
          <QueryClientProvider client={queryClient}>
            <ClearCacheOnUserChange />
            <RootStack />
          </QueryClientProvider>
        </ClerkProvider>
      ) : (
        <ClerkSetupRequired />
      )}
      <SheetHost />
      <StatusBar style="auto" />
    </ThemeProvider>
    </GestureHandlerRootView>
  )
}

/** Signed in: the app. Signed out: sign-in. The splash screen stays up until Clerk knows which. */
function RootStack() {
  const { isLoaded, isSignedIn } = useAuth()

  useEffect(() => {
    if (isLoaded) void SplashScreen.hideAsync()
  }, [isLoaded])

  // Until Clerk knows, guarding would bounce a deep link (say /settings) to sign-in and
  // then home. Render nothing; the splash screen covers it.
  if (!isLoaded) return null

  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Protected guard={!!isSignedIn}>
        <Stack.Screen name="(app)" />
      </Stack.Protected>
      <Stack.Protected guard={!isSignedIn}>
        <Stack.Screen name="sign-in" />
      </Stack.Protected>
      <Stack.Screen name="sso-callback" />
    </Stack>
  )
}

/** Another user (or none): drop everything cached for the last one, as web does. */
function ClearCacheOnUserChange() {
  const { isLoaded, userId } = useAuth()
  const queryClient = useQueryClient()
  const last = useRef<string | null | undefined>(undefined)

  useLayoutEffect(() => {
    if (!isLoaded) return
    const current = userId ?? null
    if (last.current !== undefined && last.current !== current) queryClient.clear()
    last.current = current
  }, [isLoaded, userId, queryClient])

  return null
}

function ClerkSetupRequired() {
  const c = useColors()
  useEffect(() => {
    void SplashScreen.hideAsync()
  }, [])
  return (
    <View style={[styles.setup, { backgroundColor: c.background }]}>
      <Text style={[styles.setupTitle, { color: c.foreground }]}>Clerk setup required</Text>
      <Text style={[styles.setupBody, { color: c.fgMuted }]}>
        Add your Clerk publishable key to mobile/.env (see mobile/.env.example) and restart the dev server.
      </Text>
      <Text style={[styles.setupCode, { color: c.foreground, backgroundColor: c.wash }]}>
        EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_test_xxxxx
      </Text>
    </View>
  )
}

const styles = StyleSheet.create({
  setup: { flex: 1, justifyContent: 'center', padding: 24, gap: 12 },
  setupTitle: { fontSize: 17, fontWeight: '600' },
  setupBody: { fontSize: 14, lineHeight: 20 },
  setupCode: { fontFamily: 'monospace', fontSize: 12.5, padding: 12, borderRadius: 10, overflow: 'hidden' },
})
