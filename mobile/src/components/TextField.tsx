import { useState } from 'react'
import { StyleSheet, Text, TextInput, type TextInputProps, View } from 'react-native'
import { noFocusRing, useColors } from '@/lib/theme'

type Props = TextInputProps & { label: string }

/** A labelled 44px field: 16px text, a wash fill, a hairline that strengthens while focused (design.md 5.5). */
export default function TextField({ label, style, onFocus, onBlur, ...input }: Props) {
  const c = useColors()
  const [focused, setFocused] = useState(false)
  return (
    <View style={styles.field}>
      <Text style={[styles.label, { color: c.fgMuted }]}>{label}</Text>
      <TextInput
        placeholderTextColor={c.fgFaint}
        autoCapitalize="none"
        autoCorrect={false}
        accessibilityLabel={label}
        onFocus={(e) => {
          setFocused(true)
          onFocus?.(e)
        }}
        onBlur={(e) => {
          setFocused(false)
          onBlur?.(e)
        }}
        style={[
          styles.input,
          { color: c.foreground, backgroundColor: c.wash, borderColor: focused ? c.borderFocus : c.border },
          style,
        ]}
        {...input}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  field: { gap: 6 },
  label: { fontSize: 13, fontWeight: '500' },
  input: { height: 44, borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12, fontSize: 16, ...noFocusRing },
})
