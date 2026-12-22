import { ActivityIndicator, StyleSheet, Text, View } from 'react-native'
import { useColors } from '@/lib/theme'

export default function Loader({ message }: { message?: string }) {
  const c = useColors()
  return (
    <View style={[styles.center, { backgroundColor: c.background }]}>
      <ActivityIndicator color={c.fgSubtle} />
      {message ? <Text style={[styles.message, { color: c.fgMuted }]}>{message}</Text> : null}
    </View>
  )
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
  message: { fontSize: 14 },
})
