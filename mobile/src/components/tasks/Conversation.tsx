import { FlashList, type FlashListRef } from '@shopify/flash-list'
import type { RunState } from '@lunal/shared'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { type NativeScrollEvent, type NativeSyntheticEvent, Platform, Pressable, StyleSheet, View } from 'react-native'
import Animated, { FadeInDown, FadeOut, useAnimatedStyle } from 'react-native-reanimated'
import { useLift } from '@/components/AboveKeyboard'
import Icon from '@/components/Icon'
import Logo from '@/components/Logo'
import { type PendingSteer, type Row, timelineRows } from '@/components/tasks/timeline'
import { TimelineRow } from '@/components/tasks/TimelineRow'
import type { TaskMessage } from '@/hooks/useTasks'
import { useRefreshTask } from '@/hooks/useTasks'
import { haptics } from '@/lib/feedback'
import { useLiveRun } from '@/lib/liveRun'
import { useColors } from '@/lib/theme'

/** The steers each of these runs shows, by step id. */
export const steersIn = (runs: (RunState | null | undefined)[]) =>
  new Set(runs.flatMap((run) => (run?.steps ?? []).flatMap((step) => (step.kind === 'steer' ? [step.id] : []))))

/**
 * A chat's messages, newest at the bottom, following the reply as it's written
 * unless you scrolled up to read. It holds the live run itself, so a streaming
 * reply draws this list and not the screen around it.
 */
export default function Conversation({
  taskId,
  chatId,
  messages,
  messageId,
  steers,
  emptyAgent,
}: {
  taskId: string
  chatId: string
  messages: TaskMessage[]
  /** The chat's reply is running on the server: follow it live. */
  messageId: string | undefined
  steers: PendingSteer[]
  /** The agent whose mark stands in an empty chat. */
  emptyAgent: string | undefined
}) {
  const c = useColors()
  const list = useRef<FlashListRef<Row>>(null)
  const refresh = useRefreshTask(taskId)
  const active = !!messageId
  const live = useLiveRun(taskId, chatId, messageId, refresh)
  const [open, setOpen] = useState<ReadonlySet<string>>(NONE)
  const [far, setFar] = useState(false)

  const rows = useMemo(() => {
    const shown = steers.length ? steersIn([...messages.map((message) => message.run), live?.run]) : null
    return timelineRows(messages, live, open, shown ? steers.filter((steer) => !shown.has(`steer-${steer.id}`)) : steers)
  }, [messages, live, open, steers])

  // A finished run tells the hand, if you're watching it.
  const wasLive = useRef(false)
  useEffect(() => {
    if (wasLive.current && !active) haptics.success()
    wasLive.current = active
  }, [active])

  // What you send is always in view, wherever you had scrolled to.
  const lastSent = messages.findLast((message) => message.role === 'USER')?.id
  const sent = useRef(lastSent)
  useEffect(() => {
    if (sent.current === lastSent && !steers.length) return
    sent.current = lastSent
    list.current?.scrollToEnd({ animated: true })
  }, [lastSent, steers.length])

  const toggle = useCallback(
    (id: string) =>
      setOpen((all) => {
        const next = new Set(all)
        if (!next.delete(id)) next.add(id)
        return next
      }),
    [],
  )
  const keyExtractor = useCallback((row: Row) => row.key, [])
  const getItemType = useCallback((row: Row) => row.type, [])
  const renderItem = useCallback(({ item }: { item: Row }) => <TimelineRow row={item} onToggle={toggle} />, [toggle])
  const onScroll = useCallback(
    ({ nativeEvent: { contentSize, contentOffset, layoutMeasurement } }: NativeSyntheticEvent<NativeScrollEvent>) => {
      setFar(contentSize.height - contentOffset.y - layoutMeasurement.height > 320)
    },
    [],
  )

  // The keyboard pushes the top of this out of sight: the mark stays in the middle of the rest.
  const { lift, lifted } = useLift()
  const centered = useAnimatedStyle(() => ({ transform: [{ translateY: lift.value / 2 }] }))

  if (!rows.length) {
    return (
      <Animated.View style={[styles.empty, centered]}>
        <Animated.View key={emptyAgent} entering={FadeInDown.duration(240)}>
          <Logo id={emptyAgent} size={72} />
        </Animated.View>
      </Animated.View>
    )
  }
  return (
    <View style={styles.fill}>
      <FlashList
        ref={list}
        data={rows}
        keyExtractor={keyExtractor}
        getItemType={getItemType}
        renderItem={renderItem}
        maintainVisibleContentPosition={FOLLOW}
        drawDistance={400}
        onScroll={onScroll}
        scrollEventThrottle={64}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
        // Room to scroll the first messages down into sight, without moving any now. iOS only: on Android scrolling puts the keyboard away.
        contentInset={{ top: lifted }}
        scrollIndicatorInsets={{ top: lifted }}
        contentContainerStyle={styles.content}
      />
      {far && (
        <Animated.View entering={FadeInDown.duration(180)} exiting={FadeOut.duration(120)} style={styles.jump} pointerEvents="box-none">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Scroll to the latest"
            hitSlop={8}
            onPress={() => list.current?.scrollToEnd({ animated: true })}
            style={({ pressed }) => [styles.jumpButton, { backgroundColor: pressed ? c.wash : c.surface, borderColor: c.border }]}
          >
            <Icon ios="arrow.down" md="arrow_downward" size={16} color={c.fgMuted} />
          </Pressable>
        </Animated.View>
      )}
    </View>
  )
}

const NONE: ReadonlySet<string> = new Set()
/** Opens at the latest message, and stays there while it grows unless you've scrolled up. */
const FOLLOW = { startRenderingFromBottom: true, autoscrollToBottomThreshold: 0.15, animateAutoScrollToBottom: false }

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { paddingHorizontal: 16, paddingBottom: 20 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  jump: { position: 'absolute', bottom: 10, left: 0, right: 0, alignItems: 'center' },
  jumpButton: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
    boxShadow: '0 4px 16px rgba(0,0,0,0.10)',
  },
})
