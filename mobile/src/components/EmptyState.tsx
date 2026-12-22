import type { ReactNode } from 'react'
import { StyleSheet, Text, View } from 'react-native'
import Icon from '@/components/Icon'
import { useColors } from '@/lib/theme'

/** A screen with nothing to show yet: a thin icon, a title and a line, centered (design.md 5.1). */
export default function EmptyState({
  ios,
  md,
  title,
  line,
  children,
}: {
  ios: Parameters<typeof Icon>[0]['ios']
  md: Parameters<typeof Icon>[0]['md']
  title: string
  line?: string
  children?: ReactNode
}) {
  const c = useColors()
  return (
    <View style={styles.center}>
      <Icon ios={ios} md={md} size={40} color={c.fgFaint} />
      <Text style={[styles.title, { color: c.fgMuted }]}>{title}</Text>
      {line ? <Text style={[styles.line, { color: c.fgSubtle }]}>{line}</Text> : null}
      {children}
    </View>
  )
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 8 },
  title: { fontSize: 15, fontWeight: '500', marginTop: 6 },
  line: { fontSize: 13.5, lineHeight: 19, textAlign: 'center', maxWidth: 300 },
})
