import { useRouter } from 'expo-router'
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native'
import { GitHubIcon } from '@/components/BrandIcons'
import Icon from '@/components/Icon'
import { showActions, promptText } from '@/components/Sheet'
import { useEnvironments } from '@/hooks/useEnvironments'
import { type TaskSummary, useDeleteTask, useUpdateTask } from '@/hooks/useTasks'
import { confirmDestructive, haptics, notify } from '@/lib/feedback'
import { shortAge } from '@/lib/time'
import { useColors } from '@/lib/theme'

/**
 * A thread, two lines, as web's sidebar row: the title (a spinner before it while
 * it runs) with its age on the right, then where it runs (its environment, else its
 * repo). A long press opens web's ⋯ menu: Rename, Pin, Archive, then Delete.
 */
export default function ThreadRow({ task, active, onOpen }: { task: TaskSummary; active: boolean; onOpen?: () => void }) {
  const c = useColors()
  const router = useRouter()
  const environments = useEnvironments()
  const actions = useThreadActions(task, active)
  const environment = environments.data?.find((e) => e.id === task.environmentId)
  const place = environment?.name ?? (task.repoFullName || null)
  const running = task.status === 'RUNNING'

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[task.title, place, running ? 'Working now' : `Updated ${shortAge(task.updatedAt)} ago`].filter(Boolean).join(', ')}
      accessibilityHint="Long press for options"
      accessibilityState={{ selected: active }}
      onPress={() => {
        onOpen?.()
        router.navigate({ pathname: '/tasks/[id]', params: { id: task.id } })
      }}
      onLongPress={() => {
        haptics.press()
        actions.open()
      }}
      delayLongPress={350}
      style={({ pressed }) => [styles.row, (active || pressed) && { backgroundColor: active ? c.washStrong : c.wash }]}
    >
      <View style={styles.titleLine}>
        {running && <ActivityIndicator size="small" color={c.fgSubtle} style={styles.spinner} />}
        <Text numberOfLines={1} style={[styles.title, { color: active ? c.foreground : c.fgMuted }]}>
          {task.title}
        </Text>
        {task.pinned ? (
          <Icon ios="pin.fill" md="push_pin" size={13} color={c.fgFaint} />
        ) : (
          <Text style={[styles.age, { color: c.fgFaint }]}>{shortAge(task.updatedAt)}</Text>
        )}
      </View>
      {place ? (
        <View style={styles.placeLine}>
          {environment ? <Icon ios="square.3.layers.3d" md="layers" size={14} color={c.fgSubtle} /> : <GitHubIcon size={13} color={c.fgSubtle} />}
          <Text numberOfLines={1} style={[styles.place, { color: c.fgSubtle }]}>
            {place}
          </Text>
        </View>
      ) : null}
    </Pressable>
  )
}

/** A thread's options, as web's menu: shown at once, and put back with a note if the server refuses. */
function useThreadActions(task: TaskSummary, active: boolean) {
  const c = useColors()
  const router = useRouter()
  const update = useUpdateTask()
  const remove = useDeleteTask()
  const running = task.status === 'RUNNING'

  const change = (input: { title?: string; pinned?: boolean; archived?: boolean }) =>
    update.mutate({ id: task.id, ...input }, { onError: (error) => notify("Couldn't update the task", error.message) })

  const rename = async () => {
    const value = await promptText('Rename task', task.title, 'Rename')
    const title = value?.trim()
    if (title && title !== task.title) change({ title })
  }

  const destroy = async () => {
    const yes = await confirmDestructive(
      'Delete this task?',
      `“${task.title}” and its sandbox are deleted. Changes that weren't pushed are lost.`,
      'Delete',
    )
    if (!yes) return
    if (active) router.navigate('/')
    remove.mutate(task.id, {
      onSuccess: () => haptics.success(),
      onError: (error) => {
        haptics.error()
        notify("Couldn't delete the task", error.message)
      },
    })
  }

  const open = () =>
    showActions(task.title, [
      { label: 'Rename', icon: <Icon ios="pencil" md="edit" color={c.fgMuted} />, onPress: () => void rename() },
      {
        label: task.pinned ? 'Unpin' : 'Pin',
        icon: <Icon ios={task.pinned ? 'pin.slash' : 'pin'} md="push_pin" color={c.fgMuted} />,
        onPress: () => change({ pinned: !task.pinned }),
      },
      {
        label: task.archived ? 'Unarchive' : 'Archive',
        icon: <Icon ios={task.archived ? 'tray.and.arrow.up' : 'archivebox'} md={task.archived ? 'unarchive' : 'archive'} color={c.fgMuted} />,
        onPress: () => change({ archived: !task.archived }),
      },
      {
        label: 'Delete',
        icon: <Icon ios="trash" md="delete" color={c.danger} />,
        destructive: true,
        disabled: running,
        separated: true,
        onPress: () => void destroy(),
      },
    ])

  return { open }
}

const styles = StyleSheet.create({
  row: { borderRadius: 8, paddingHorizontal: 12, paddingVertical: 9, gap: 2 },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 20 },
  spinner: { transform: [{ scale: 0.75 }], marginHorizontal: -3 },
  title: { flex: 1, fontSize: 15, lineHeight: 20 },
  age: { fontSize: 12.5, fontVariant: ['tabular-nums'] },
  placeLine: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 18 },
  place: { flex: 1, fontSize: 13 },
})
