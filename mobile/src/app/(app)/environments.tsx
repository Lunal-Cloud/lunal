import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native'
import Button from '@/components/Button'
import { Row, Section, Tile } from '@/components/Card'
import EmptyState from '@/components/EmptyState'
import Icon from '@/components/Icon'
import Loader from '@/components/Loader'
import { useEnvironments } from '@/hooks/useEnvironments'
import { useColors } from '@/lib/theme'

/** Environments: one card, a row each with its name and repos (editing them comes later). */
export default function Environments() {
  const c = useColors()
  const environments = useEnvironments()

  if (environments.isLoading) return <Loader />
  if (environments.isError) {
    return (
      <EmptyState ios="exclamationmark.circle" md="error" title="Couldn't load environments" line={environments.error.message}>
        <View style={styles.retry}>
          <Button label="Try again" variant="secondary" loading={environments.isFetching} onPress={() => void environments.refetch()} />
        </View>
      </EmptyState>
    )
  }
  if (!environments.data?.length) {
    return <EmptyState ios="square.3.layers.3d" md="layers" title="No environments yet" line="An environment is the repos, scripts and variables a task starts with. Create one on the web for now." />
  }
  return (
    <ScrollView
      contentContainerStyle={styles.page}
      refreshControl={<RefreshControl refreshing={environments.isRefetching} onRefresh={() => void environments.refetch()} tintColor={c.fgSubtle} />}
    >
      <Section>
        {environments.data.map((env, i) => (
          <Row
            key={env.id}
            first={i === 0}
            title={env.name}
            line={env.repos.map((r) => r.fullName).join(', ') || 'No repos'}
            tile={
              <Tile>
                <Icon ios="square.3.layers.3d" md="layers" size={18} color={c.fgMuted} />
              </Tile>
            }
          />
        ))}
      </Section>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  page: { padding: 16, paddingBottom: 32 },
  retry: { marginTop: 12, minWidth: 140 },
})
