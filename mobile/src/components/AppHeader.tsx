import { useNavigation, useRouter } from 'expo-router'
import type { ReactNode } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import Icon from '@/components/Icon'
import { useColors } from '@/lib/theme'

/**
 * The bar over every signed-in screen: the menu button (opens the sidebar), the
 * title (a line under it when there is one), and New task on the right, except on
 * New task itself.
 */
export default function AppHeader({ title, subtitle, newTask = true, right }: { title?: string; subtitle?: string | null; newTask?: boolean; right?: ReactNode }) {
  const c = useColors()
  const insets = useSafeAreaInsets()
  // Inside the drawer, the screen's navigation can open it.
  const navigation = useNavigation<{ openDrawer: () => void }>()
  const router = useRouter()
  return (
    <View style={[styles.bar, { paddingTop: insets.top, backgroundColor: c.background }]}>
      <View style={styles.row}>
        <HeaderButton label="Open sidebar" onPress={() => navigation.openDrawer()}>
          <Icon ios="line.3.horizontal" md="menu" size={22} color={c.foreground} />
        </HeaderButton>
        <View style={styles.titles}>
          {title ? (
            <Text numberOfLines={1} accessibilityRole="header" style={[styles.title, { color: c.foreground }]}>
              {title}
            </Text>
          ) : null}
          {subtitle ? (
            <Text numberOfLines={1} style={[styles.subtitle, { color: c.fgSubtle }]}>
              {subtitle}
            </Text>
          ) : null}
        </View>
        {right ??
          (newTask ? (
            <HeaderButton label="New task" onPress={() => router.navigate('/')}>
              <Icon ios="square.and.pencil" md="edit_square" size={21} color={c.foreground} />
            </HeaderButton>
          ) : (
            <View style={styles.button} />
          ))}
      </View>
    </View>
  )
}

export function HeaderButton({ label, onPress, children }: { label: string; onPress: () => void; children: ReactNode }) {
  const c = useColors()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed }) => [styles.button, pressed && { backgroundColor: c.washStrong }]}
    >
      {children}
    </Pressable>
  )
}

const styles = StyleSheet.create({
  bar: {},
  row: { height: 52, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 6, gap: 4 },
  button: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  titles: { flex: 1, alignItems: 'center' },
  title: { fontSize: 17, fontWeight: '600', letterSpacing: -0.2 },
  subtitle: { fontSize: 12.5, marginTop: 1 },
})
