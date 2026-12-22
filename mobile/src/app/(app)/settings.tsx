import { useAuth } from '@clerk/expo'
import Constants from 'expo-constants'
import { Image } from 'expo-image'
import { useState } from 'react'
import { Linking, ScrollView, StyleSheet, Text, View } from 'react-native'
import Button from '@/components/Button'
import { Row, Section } from '@/components/Card'
import { useGetMe } from '@/hooks/useMe'
import { useColors } from '@/lib/theme'

const SUPPORT_EMAIL = 'therinkit@gmail.com'
const SUPPORT_X = 'https://x.com/damngruz'
const SUPPORT_DISCORD = 'https://discord.gg/3jJSy3HWX9'
const REPO = 'https://github.com/lunal-cloud/lunal'

/** Settings: web's account menu and settings, a card per group, Sign out at the end. */
export default function Settings() {
  const c = useColors()
  const { data: me } = useGetMe()
  const { signOut } = useAuth()
  const [signingOut, setSigningOut] = useState(false)
  if (!me) return null
  const name = [me.firstName, me.lastName].filter(Boolean).join(' ')

  return (
    <ScrollView contentContainerStyle={styles.page}>
      <View style={styles.profile}>
        {me.imageUrl ? (
          <Image source={me.imageUrl} style={styles.avatar} />
        ) : (
          <View style={[styles.avatar, styles.initial, { backgroundColor: c.washStrong }]}>
            <Text style={[styles.initialText, { color: c.foreground }]}>{(name || me.email).charAt(0).toUpperCase()}</Text>
          </View>
        )}
        <View style={styles.profileText}>
          {name ? <Text style={[styles.name, { color: c.foreground }]}>{name}</Text> : null}
          <Text numberOfLines={1} style={[styles.email, { color: c.fgMuted }]}>
            {me.email}
          </Text>
        </View>
      </View>

      <Section title="Appearance">
        <Row first title="Mode" value="System" line="Light or dark follows your phone." />
      </Section>

      <Section title="Support">
        <Row first title="Email" line={SUPPORT_EMAIL} onPress={() => void Linking.openURL(`mailto:${SUPPORT_EMAIL}`)} />
        <Row title="X" line="@damngruz" onPress={() => void Linking.openURL(SUPPORT_X)} />
        <Row title="Discord" line="Join the community" onPress={() => void Linking.openURL(SUPPORT_DISCORD)} />
      </Section>

      <Section title="About">
        <Row first title="Lunal on GitHub" line="lunal-cloud/lunal" onPress={() => void Linking.openURL(REPO)} />
        <Row title="Version" value={Constants.expoConfig?.version ?? '–'} />
      </Section>

      <Button
        label="Sign out"
        variant="secondary"
        loading={signingOut}
        onPress={() => {
          setSigningOut(true)
          void signOut().finally(() => setSigningOut(false))
        }}
      />
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  page: { padding: 16, paddingBottom: 40, gap: 24 },
  profile: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 4, paddingTop: 4 },
  avatar: { width: 56, height: 56, borderRadius: 13 },
  initial: { alignItems: 'center', justifyContent: 'center' },
  initialText: { fontSize: 22, fontWeight: '600' },
  profileText: { flex: 1, gap: 2 },
  name: { fontSize: 20, fontWeight: '600', letterSpacing: -0.3 },
  email: { fontSize: 14 },
})
