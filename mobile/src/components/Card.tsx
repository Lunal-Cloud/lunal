import type { ReactNode } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import Icon from '@/components/Icon'
import { useColors } from '@/lib/theme'

/** A settings group: its title above, then one card of rows divided by hairlines (design.md 5.1). */
export function Section({ title, children }: { title?: string; children: ReactNode }) {
  const c = useColors()
  return (
    <View style={styles.section}>
      {title ? <Text style={[styles.sectionTitle, { color: c.fgMuted }]}>{title}</Text> : null}
      <View style={[styles.card, { backgroundColor: c.surface, borderColor: c.border }]}>{children}</View>
    </View>
  )
}

/** A row in a card: an optional tile, a title and a line, then a value or a chevron. */
export function Row({
  title,
  line,
  value,
  tile,
  first,
  danger,
  onPress,
  chevron = !!onPress,
}: {
  title: string
  line?: string | null
  value?: string
  tile?: ReactNode
  first?: boolean
  danger?: boolean
  onPress?: () => void
  chevron?: boolean
}) {
  const c = useColors()
  const body = (
    <>
      {tile}
      <View style={styles.rowText}>
        <Text numberOfLines={1} style={[styles.rowTitle, { color: danger ? c.danger : c.foreground }]}>
          {title}
        </Text>
        {line ? (
          <Text numberOfLines={2} style={[styles.rowLine, { color: c.fgSubtle }]}>
            {line}
          </Text>
        ) : null}
      </View>
      {value ? <Text style={[styles.value, { color: c.fgSubtle }]}>{value}</Text> : null}
      {chevron && <Icon ios="chevron.right" md="chevron_right" size={14} color={c.fgFaint} />}
    </>
  )
  const edge = !first && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: c.border }
  if (!onPress) return <View style={[styles.row, edge]}>{body}</View>
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.row, edge, pressed && { backgroundColor: c.wash }]}>
      {body}
    </Pressable>
  )
}

/** A 32px icon tile on a wash, before a row's title. */
export function Tile({ children }: { children: ReactNode }) {
  const c = useColors()
  return <View style={[styles.tile, { backgroundColor: c.wash }]}>{children}</View>
}

const styles = StyleSheet.create({
  section: { gap: 8 },
  sectionTitle: { fontSize: 13, fontWeight: '500', paddingHorizontal: 4 },
  card: { borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
  row: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 12 },
  rowText: { flex: 1, gap: 2 },
  rowTitle: { fontSize: 15, fontWeight: '500' },
  rowLine: { fontSize: 13, lineHeight: 18 },
  value: { fontSize: 14 },
  tile: { width: 32, height: 32, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
})
