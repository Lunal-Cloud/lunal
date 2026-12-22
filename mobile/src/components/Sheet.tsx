import { type ReactNode, useEffect, useState } from 'react'
import { ActionSheetIOS, Alert, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import Button from '@/components/Button'
import TextField from '@/components/TextField'
import { ROW_HEIGHT, useColors } from '@/lib/theme'

/*
 * A list of actions (a thread's long-press menu) and a one-field prompt (Rename).
 * iOS uses its own action sheet and prompt; Android and the web build use the
 * same look drawn here, from <SheetHost /> in the root layout.
 */

export type SheetAction = {
  label: string
  icon?: ReactNode
  destructive?: boolean
  disabled?: boolean
  /** A hairline above it, as web's menu separator. */
  separated?: boolean
  onPress: () => void
}

type Request =
  | { kind: 'actions'; title?: string; actions: SheetAction[] }
  | { kind: 'prompt'; title: string; value: string; action: string; resolve: (value: string | null) => void }

let open: ((request: Request) => void) | null = null

export function showActions(title: string | undefined, actions: SheetAction[]) {
  if (Platform.OS === 'ios') {
    const enabled = actions
    ActionSheetIOS.showActionSheetWithOptions(
      {
        title,
        options: [...enabled.map((a) => a.label), 'Cancel'],
        cancelButtonIndex: enabled.length,
        destructiveButtonIndex: enabled.flatMap((a, i) => (a.destructive ? [i] : [])),
        disabledButtonIndices: enabled.flatMap((a, i) => (a.disabled ? [i] : [])),
      },
      (index) => enabled[index]?.onPress(),
    )
    return
  }
  open?.({ kind: 'actions', title, actions })
}

/** Asks for one line of text; null if cancelled. */
export function promptText(title: string, value: string, action = 'Save'): Promise<string | null> {
  if (Platform.OS === 'ios') {
    return new Promise((resolve) =>
      Alert.prompt(title, undefined, [
        { text: 'Cancel', style: 'cancel', onPress: () => resolve(null) },
        { text: action, onPress: (text?: string) => resolve(text ?? null) },
      ], 'plain-text', value),
    )
  }
  return new Promise((resolve) => (open ? open({ kind: 'prompt', title, value, action, resolve }) : resolve(null)))
}

export function SheetHost() {
  const [request, setRequest] = useState<Request | null>(null)
  useEffect(() => {
    open = setRequest
    return () => {
      open = null
    }
  }, [])

  const close = () => {
    if (request?.kind === 'prompt') request.resolve(null)
    setRequest(null)
  }

  return (
    <Modal
      visible={!!request}
      transparent
      animationType={request?.kind === 'prompt' ? 'fade' : 'slide'}
      onRequestClose={close}
      statusBarTranslucent
    >
      {request?.kind === 'actions' && <ActionList request={request} onDone={() => setRequest(null)} />}
      {request?.kind === 'prompt' && (
        <Prompt
          request={request}
          onDone={(value) => {
            request.resolve(value)
            setRequest(null)
          }}
        />
      )}
    </Modal>
  )
}

function ActionList({ request, onDone }: { request: Extract<Request, { kind: 'actions' }>; onDone: () => void }) {
  const c = useColors()
  const insets = useSafeAreaInsets()
  return (
    <View style={styles.bottom}>
      <Pressable accessibilityLabel="Close" style={[StyleSheet.absoluteFill, { backgroundColor: c.scrim }]} onPress={onDone} />
      <View style={[styles.sheet, { backgroundColor: c.surface, paddingBottom: insets.bottom + 8 }]}>
        <View style={[styles.grabber, { backgroundColor: c.washStrong }]} />
        {request.title ? (
          <Text numberOfLines={1} style={[styles.sheetTitle, { color: c.fgMuted }]}>
            {request.title}
          </Text>
        ) : null}
        {request.actions.map((action) => (
          <View key={action.label}>
            {action.separated && <View style={[styles.separator, { backgroundColor: c.border }]} />}
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: !!action.disabled }}
              disabled={action.disabled}
              onPress={() => {
                onDone()
                action.onPress()
              }}
              style={({ pressed }) => [styles.action, { opacity: action.disabled ? 0.55 : 1 }, pressed && { backgroundColor: c.washStrong }]}
            >
              {action.icon}
              <Text style={[styles.actionLabel, { color: action.destructive ? c.danger : c.foreground }]}>{action.label}</Text>
            </Pressable>
          </View>
        ))}
      </View>
    </View>
  )
}

function Prompt({ request, onDone }: { request: Extract<Request, { kind: 'prompt' }>; onDone: (value: string | null) => void }) {
  const c = useColors()
  const [value, setValue] = useState(request.value)
  return (
    <KeyboardAvoidingView style={styles.center} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Pressable accessibilityLabel="Close" style={[StyleSheet.absoluteFill, { backgroundColor: c.scrim }]} onPress={() => onDone(null)} />
      <View style={[styles.card, { backgroundColor: c.surface, borderColor: c.border }]}>
        <Text style={[styles.cardTitle, { color: c.foreground }]}>{request.title}</Text>
        <TextField
          label="Name"
          value={value}
          onChangeText={setValue}
          autoFocus
          selectTextOnFocus
          maxLength={200}
          returnKeyType="done"
          onSubmitEditing={() => onDone(value)}
        />
        <View style={styles.cardActions}>
          <View style={styles.cardButton}>
            <Button label="Cancel" variant="ghost" onPress={() => onDone(null)} />
          </View>
          <View style={styles.cardButton}>
            <Button label={request.action} onPress={() => onDone(value)} />
          </View>
        </View>
      </View>
    </KeyboardAvoidingView>
  )
}

const styles = StyleSheet.create({
  bottom: { flex: 1, justifyContent: 'flex-end' },
  sheet: { borderTopLeftRadius: 16, borderTopRightRadius: 16, paddingHorizontal: 8, paddingTop: 8 },
  grabber: { alignSelf: 'center', width: 36, height: 5, borderRadius: 999, marginBottom: 8 },
  sheetTitle: { fontSize: 13, fontWeight: '500', paddingHorizontal: 12, paddingBottom: 6 },
  separator: { height: StyleSheet.hairlineWidth, marginVertical: 4, marginHorizontal: 12 },
  action: { height: ROW_HEIGHT + 4, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 12, borderRadius: 10 },
  actionLabel: { fontSize: 16 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  card: { width: '100%', maxWidth: 360, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, padding: 20, gap: 16 },
  cardTitle: { fontSize: 17, fontWeight: '600' },
  cardActions: { flexDirection: 'row', gap: 8, justifyContent: 'flex-end' },
  cardButton: { minWidth: 96 },
})
