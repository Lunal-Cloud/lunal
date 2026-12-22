import { useState } from 'react'
import { FlatList, StyleSheet, TextInput, View } from 'react-native'
import EmptyState from '@/components/EmptyState'
import Icon from '@/components/Icon'
import ThreadRow from '@/components/ThreadRow'
import { THREADS_MAX, useTasks } from '@/hooks/useTasks'
import { noFocusRing, useColors } from '@/lib/theme'

/** Search: threads by title for now (web's palette also finds pages, commands and what was said). */
export default function Search() {
  const c = useColors()
  const [query, setQuery] = useState('')
  const tasks = useTasks(false, THREADS_MAX)
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const matches = words.length ? (tasks.data ?? []).filter((t) => words.every((w) => t.title.toLowerCase().includes(w))) : []

  return (
    <View style={{ flex: 1, backgroundColor: c.background }}>
      <View style={[styles.field, { backgroundColor: c.wash, borderColor: c.border }]}>
        <Icon ios="magnifyingglass" md="search" size={18} color={c.fgSubtle} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder="Search threads"
          placeholderTextColor={c.fgFaint}
          autoFocus
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          clearButtonMode="while-editing"
          accessibilityLabel="Search threads"
          style={[styles.input, { color: c.foreground }]}
        />
      </View>
      {!words.length ? (
        <EmptyState ios="magnifyingglass" md="search" title="Search your threads" line="By their title." />
      ) : !matches.length ? (
        <EmptyState ios="magnifyingglass" md="search" title="No results" line={`Nothing matches “${query.trim()}”.`} />
      ) : (
        <FlatList
          data={matches}
          keyExtractor={(t) => t.id}
          renderItem={({ item }) => <ThreadRow task={item} active={false} />}
          contentContainerStyle={styles.list}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
        />
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  field: {
    height: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 16,
    marginTop: 8,
    marginBottom: 8,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
  },
  input: { flex: 1, fontSize: 16, height: 44, ...noFocusRing },
  list: { paddingHorizontal: 8, paddingBottom: 24 },
})
