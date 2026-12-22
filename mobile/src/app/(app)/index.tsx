import { Image } from 'expo-image'
import { useState } from 'react'
import { KeyboardAvoidingView, Platform, Pressable, StyleSheet, TextInput, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import Icon from '@/components/Icon'
import { notify } from '@/lib/feedback'
import { noFocusRing, useColors } from '@/lib/theme'

/**
 * New task: web's task box, at the bottom of the screen above the keyboard. The
 * Harness, Model, Sandbox and Environment chips, and starting the task, come next.
 */
export default function NewTask() {
  const c = useColors()
  const insets = useSafeAreaInsets()
  const [prompt, setPrompt] = useState('')
  const ready = prompt.trim().length > 0

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: c.background }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={Platform.OS === 'ios' ? insets.top + 52 : 0}
    >
      <View style={styles.middle}>
        <Image source={require('@/assets/images/logo.webp')} style={[styles.logo, { borderColor: c.border }]} accessibilityIgnoresInvertColors />
      </View>
      <View style={[styles.boxWrap, { paddingBottom: Math.max(insets.bottom, 12) }]}>
        <View style={[styles.box, { backgroundColor: c.surface, borderColor: c.border }]}>
          <TextInput
            value={prompt}
            onChangeText={setPrompt}
            placeholder="Describe a task"
            placeholderTextColor={c.fgFaint}
            multiline
            accessibilityLabel="Task"
            style={[styles.input, { color: c.foreground }]}
          />
          <View style={styles.footer}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Attach files"
              hitSlop={8}
              onPress={() => notify('Attaching files comes next.')}
              style={({ pressed }) => [styles.plus, pressed && { backgroundColor: c.washStrong }]}
            >
              <Icon ios="plus" md="add" size={18} color={c.fgMuted} />
            </Pressable>
            <View style={{ flex: 1 }} />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Start task"
              accessibilityState={{ disabled: !ready }}
              disabled={!ready}
              hitSlop={6}
              onPress={() => notify('Starting tasks from the app comes next.', 'For now, start it on the web: it shows up here in Threads.')}
              style={({ pressed }) => [styles.send, { backgroundColor: c.foreground, opacity: !ready ? 0.3 : pressed ? 0.8 : 1 }]}
            >
              <Icon ios="arrow.up" md="arrow_upward" size={18} color={c.background} />
            </Pressable>
          </View>
        </View>
      </View>
    </KeyboardAvoidingView>
  )
}

const styles = StyleSheet.create({
  middle: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  logo: { width: 56, height: 56, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, opacity: 0.9 },
  boxWrap: { paddingHorizontal: 12, paddingTop: 8 },
  box: { borderRadius: 18, borderWidth: StyleSheet.hairlineWidth, paddingTop: 12, paddingHorizontal: 14, paddingBottom: 10, gap: 8 },
  input: { fontSize: 16, lineHeight: 22, minHeight: 44, maxHeight: 160, padding: 0, textAlignVertical: 'top', ...noFocusRing },
  footer: { flexDirection: 'row', alignItems: 'center' },
  plus: { width: 32, height: 32, borderRadius: 8, alignItems: 'center', justifyContent: 'center', marginLeft: -6 },
  send: { width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' },
})
