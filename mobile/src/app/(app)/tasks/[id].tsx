import { useLocalSearchParams } from 'expo-router'
import { Drawer } from 'expo-router/drawer'
import AppHeader from '@/components/AppHeader'
import EmptyState from '@/components/EmptyState'
import Loader from '@/components/Loader'
import { useEnvironments } from '@/hooks/useEnvironments'
import { useTask } from '@/hooks/useTasks'
import Button from '@/components/Button'
import { View } from 'react-native'

/** A task: its title and where it runs in the header; the chat fills the screen (next). */
export default function TaskScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  const task = useTask(id)
  const environments = useEnvironments()
  const place = environments.data?.find((e) => e.id === task.data?.environmentId)?.name ?? task.data?.repoFullName

  return (
    <>
      <Drawer.Screen options={{ header: () => <AppHeader title={task.data?.title ?? 'Task'} subtitle={place} /> }} />
      {task.isLoading ? (
        <Loader />
      ) : task.isError ? (
        <EmptyState ios="exclamationmark.circle" md="error" title="Couldn't open this task" line={task.error.message}>
          <View style={{ marginTop: 12, minWidth: 140 }}>
            <Button label="Try again" variant="secondary" loading={task.isFetching} onPress={() => void task.refetch()} />
          </View>
        </EmptyState>
      ) : (
        <EmptyState ios="bubble.left.and.bubble.right" md="chat_bubble" title="The chat comes next" line="For now, open this task on the web to see and continue its chat." />
      )}
    </>
  )
}
