import { Image } from 'expo-image'
import { type Href, useGlobalSearchParams, usePathname, useRouter } from 'expo-router'
import { useDrawerStatus } from 'expo-router/drawer'
import { type ReactNode, useEffect, useState } from 'react'
import { ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import Button from '@/components/Button'
import Icon from '@/components/Icon'
import ThreadRow from '@/components/ThreadRow'
import { useGetMe } from '@/hooks/useMe'
import { THREADS_MAX, THREADS_PAGE, type TaskSummary, useTasks } from '@/hooks/useTasks'
import { ROW_HEIGHT, useColors } from '@/lib/theme'

/*
 * The drawer: web's sidebar on a phone (design.md 5.1). Lunal with its Beta pill,
 * Search, the pages (New task, Environments, Agents, Sandboxes), the threads
 * (Pinned, then Threads by recency, more as it scrolls, Archived at the end), and
 * the account row, which opens Settings.
 */

type Item =
  | { type: 'heading'; key: string; label: string; action?: boolean }
  | { type: 'thread'; key: string; task: TaskSummary }
  | { type: 'empty'; key: string }
  | { type: 'skeleton'; key: string; width: number }
  | { type: 'error'; key: string; message: string }
  | { type: 'more'; key: string }
  | { type: 'archived'; key: string; count: number; open: boolean }

/** Title widths of the placeholder rows while threads load, so they don't look like one block. */
const SKELETON_ROWS = [72, 54, 80, 62, 46, 68, 58]

/** Gets the drawer's navigation (expo-router's own copy of React Navigation): only closing it is used. */
export default function Sidebar({ navigation }: { navigation: { closeDrawer: () => void } }) {
  const c = useColors()
  const insets = useSafeAreaInsets()
  const router = useRouter()
  const pathname = usePathname()
  const { id: openTaskId } = useGlobalSearchParams<{ id?: string }>()

  // A page at a time as the list scrolls; pinned and running threads always come back.
  const [shown, setShown] = useState(THREADS_PAGE)
  const tasks = useTasks(false, shown + 1)
  const [archivedOpen, setArchivedOpen] = useState(false)
  const archived = useTasks(true)
  const [refreshing, setRefreshing] = useState(false)

  // Opening the drawer is when the list is looked at: catch up on threads started or
  // renamed elsewhere (web, another phone). Fresh data (under 30s) isn't fetched again.
  const open = useDrawerStatus() === 'open'
  const { refetch: refetchTasks, isStale } = tasks
  useEffect(() => {
    if (open && isStale) void refetchTasks()
  }, [open, isStale, refetchTasks])

  const go = (href: Href) => {
    navigation.closeDrawer()
    router.navigate(href)
  }
  const closeDrawer = () => navigation.closeDrawer()

  const list = tasks.data ?? []
  const pinned = list.filter((t) => t.pinned)
  const running = list.filter((t) => !t.pinned && t.status === 'RUNNING')
  const others = list.filter((t) => !t.pinned && t.status !== 'RUNNING')
  const loadingMore = tasks.isPlaceholderData
  const rest = [...running, ...others.slice(0, loadingMore ? shown - THREADS_PAGE : shown)].sort((a, b) =>
    a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0,
  )
  const hasMore = loadingMore || (others.length > shown && shown + THREADS_PAGE < THREADS_MAX)
  const archivedCount = archived.data?.length ?? 0

  const items: Item[] = []
  if (!tasks.data && tasks.errorUpdateCount > 0) {
    items.push({ type: 'heading', key: 'h-threads', label: 'Threads', action: true })
    items.push({ type: 'error', key: 'error', message: tasks.error?.message ?? "Couldn't reach the server. Check your connection." })
  } else if (tasks.isLoading) {
    items.push({ type: 'heading', key: 'h-threads', label: 'Threads', action: true })
    SKELETON_ROWS.forEach((width, i) => items.push({ type: 'skeleton', key: `s-${i}`, width }))
  } else {
    if (pinned.length) {
      items.push({ type: 'heading', key: 'h-pinned', label: 'Pinned' })
      pinned.forEach((task) => items.push({ type: 'thread', key: task.id, task }))
    }
    items.push({ type: 'heading', key: 'h-threads', label: 'Threads', action: true })
    if (!rest.length) items.push({ type: 'empty', key: 'empty' })
    rest.forEach((task) => items.push({ type: 'thread', key: task.id, task }))
    if (hasMore) items.push({ type: 'more', key: 'more' })
    else if (archivedCount) {
      items.push({ type: 'archived', key: 'archived', count: archivedCount, open: archivedOpen })
      if (archivedOpen) archived.data!.forEach((task) => items.push({ type: 'thread', key: `a-${task.id}`, task }))
    }
  }
  const sticky = items.flatMap((item, i) => (item.type === 'heading' ? [i] : []))

  const refresh = async () => {
    setRefreshing(true)
    await Promise.allSettled([tasks.refetch(), archived.refetch()])
    setRefreshing(false)
  }

  const render = ({ item }: { item: Item }) => {
    switch (item.type) {
      case 'heading':
        return (
          <View style={[styles.heading, { backgroundColor: c.sidebar }]}>
            <Text style={[styles.headingText, { color: c.fgMuted }]}>{item.label}</Text>
            {item.action && <SmallIconButton label="New task" ios="plus" md="add" onPress={() => go('/')} />}
          </View>
        )
      case 'thread':
        return <ThreadRow task={item.task} active={pathname.startsWith('/tasks/') && openTaskId === item.task.id} onOpen={closeDrawer} />
      case 'skeleton':
        return <SkeletonRow width={item.width} />
      case 'empty':
        return <Note ios="bubble.left" md="chat_bubble" title="No threads yet" line="Start one with New task" />
      case 'error':
        return (
          <Note ios="exclamationmark.circle" md="error" title="Couldn't load threads" line={item.message}>
            <View style={styles.noteButton}>
              <Button label="Refresh" variant="secondary" loading={tasks.isFetching} onPress={() => void tasks.refetch()} />
            </View>
          </Note>
        )
      case 'more':
        return (
          <View style={styles.more}>
            <ActivityIndicator color={c.fgSubtle} />
          </View>
        )
      case 'archived':
        return (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: item.open }}
            onPress={() => setArchivedOpen((open) => !open)}
            style={({ pressed }) => [styles.archived, pressed && { backgroundColor: c.wash }]}
          >
            <Icon ios="archivebox" md="archive" size={15} color={c.fgSubtle} />
            <Text style={[styles.archivedText, { color: c.fgSubtle }]}>Archived</Text>
            <Text style={[styles.archivedCount, { color: c.fgFaint }]}>{item.count}</Text>
            <View style={{ flex: 1 }} />
            <Icon ios={item.open ? 'chevron.down' : 'chevron.right'} md={item.open ? 'expand_more' : 'chevron_right'} size={14} color={c.fgSubtle} />
          </Pressable>
        )
    }
  }

  return (
    <View style={[styles.root, { backgroundColor: c.sidebar, paddingTop: insets.top }]}>
      <View style={styles.brand}>
        <Image source={require('@/assets/images/logo.webp')} style={styles.logo} />
        <Text style={[styles.wordmark, { color: c.foreground }]}>Lunal</Text>
        <View style={[styles.beta, { backgroundColor: c.washStrong }]}>
          <Text style={[styles.betaText, { color: c.fgMuted }]}>Beta</Text>
        </View>
      </View>

      <View style={styles.nav}>
        <Pressable
          accessibilityRole="search"
          accessibilityLabel="Search"
          onPress={() => go('/search')}
          style={({ pressed }) => [styles.search, { backgroundColor: pressed ? c.washStrong : c.wash, borderColor: c.border }]}
        >
          <Icon ios="magnifyingglass" md="search" size={18} color={c.fgSubtle} />
          <Text style={[styles.searchText, { color: c.fgSubtle }]}>Search</Text>
        </Pressable>
        <NavRow label="New task" ios="square.and.pencil" md="edit_square" active={pathname === '/'} onPress={() => go('/')} />
        <NavRow label="Environments" ios="square.3.layers.3d" md="layers" active={pathname === '/environments'} onPress={() => go('/environments')} />
        <NavRow label="Agents" ios="cpu" md="smart_toy" active={pathname === '/agents'} onPress={() => go('/agents')} />
        <NavRow label="Sandboxes" ios="shippingbox" md="deployed_code" active={pathname === '/sandboxes'} onPress={() => go('/sandboxes')} />
      </View>

      <FlatList
        data={items}
        keyExtractor={(item) => item.key}
        renderItem={render}
        stickyHeaderIndices={sticky}
        contentContainerStyle={styles.list}
        style={styles.listBox}
        onEndReached={() => hasMore && !loadingMore && setShown((n) => n + THREADS_PAGE)}
        onEndReachedThreshold={0.5}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} tintColor={c.fgSubtle} />}
      />

      <AccountRow active={pathname === '/settings'} onPress={() => go('/settings')} bottom={insets.bottom} />
    </View>
  )
}

function NavRow({ label, ios, md, active, onPress }: { label: string; ios: Parameters<typeof Icon>[0]['ios']; md: Parameters<typeof Icon>[0]['md']; active: boolean; onPress: () => void }) {
  const c = useColors()
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={({ pressed }) => [styles.navRow, (active || pressed) && { backgroundColor: active ? c.washStrong : c.wash }]}
    >
      <Icon ios={ios} md={md} color={active ? c.foreground : c.fgSubtle} />
      <Text style={[styles.navLabel, { color: active ? c.foreground : c.fgMuted }]}>{label}</Text>
    </Pressable>
  )
}

function SmallIconButton({ label, ios, md, onPress }: { label: string; ios: Parameters<typeof Icon>[0]['ios']; md: Parameters<typeof Icon>[0]['md']; onPress: () => void }) {
  const c = useColors()
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      hitSlop={10}
      style={({ pressed }) => [styles.smallButton, pressed && { backgroundColor: c.washStrong }]}
    >
      <Icon ios={ios} md={md} size={16} color={c.fgSubtle} />
    </Pressable>
  )
}

function SkeletonRow({ width }: { width: number }) {
  const c = useColors()
  return (
    <View style={styles.skeleton} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <View style={styles.skeletonLine}>
        <View style={[styles.bar, { width: `${width}%`, height: 10, backgroundColor: c.washStrong }]} />
        <View style={[styles.bar, { width: 20, height: 8, marginLeft: 'auto', backgroundColor: c.washStrong }]} />
      </View>
      <View style={[styles.bar, { width: `${Math.round(width * 0.55)}%`, height: 8, backgroundColor: c.wash }]} />
    </View>
  )
}

/** "No threads yet" and its kin: an icon, a title and a line, centered (design.md 5.1). */
function Note({ ios, md, title, line, children }: { ios: Parameters<typeof Icon>[0]['ios']; md: Parameters<typeof Icon>[0]['md']; title: string; line: string; children?: ReactNode }) {
  const c = useColors()
  return (
    <View style={styles.note} accessibilityRole={children ? 'alert' : undefined}>
      <Icon ios={ios} md={md} size={22} color={c.fgSubtle} />
      <Text style={[styles.noteTitle, { color: c.fgMuted }]}>{title}</Text>
      <Text style={[styles.noteLine, { color: c.fgFaint }]}>{line}</Text>
      {children}
    </View>
  )
}

function AccountRow({ active, onPress, bottom }: { active: boolean; onPress: () => void; bottom: number }) {
  const c = useColors()
  const { data: me } = useGetMe()
  if (!me) return null
  const name = [me.firstName, me.lastName].filter(Boolean).join(' ') || me.email
  return (
    <View style={[styles.account, { paddingBottom: Math.max(bottom, 8), borderTopColor: c.border }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${name}, Settings`}
        onPress={onPress}
        style={({ pressed }) => [styles.accountRow, (active || pressed) && { backgroundColor: active ? c.washStrong : c.wash }]}
      >
        {me.imageUrl ? (
          <Image source={me.imageUrl} style={styles.avatar} />
        ) : (
          <View style={[styles.avatar, styles.initial, { backgroundColor: c.washStrong }]}>
            <Text style={[styles.initialText, { color: c.foreground }]}>{name.charAt(0).toUpperCase()}</Text>
          </View>
        )}
        <Text numberOfLines={1} style={[styles.accountName, { color: c.foreground }]}>
          {name}
        </Text>
        <Icon ios="gearshape" md="settings" size={18} color={c.fgSubtle} />
      </Pressable>
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  brand: { height: 52, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 18 },
  logo: { width: 26, height: 26, borderRadius: 6 },
  wordmark: { fontSize: 17, fontWeight: '600', letterSpacing: -0.3 },
  beta: { borderRadius: 999, paddingHorizontal: 6, paddingVertical: 1 },
  betaText: { fontSize: 11, fontWeight: '500' },
  nav: { paddingHorizontal: 8, gap: 2 },
  search: {
    height: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    marginHorizontal: 4,
    marginBottom: 8,
  },
  searchText: { fontSize: 15 },
  navRow: { height: ROW_HEIGHT, flexDirection: 'row', alignItems: 'center', gap: 12, borderRadius: 8, paddingHorizontal: 12 },
  navLabel: { fontSize: 15, fontWeight: '500' },
  listBox: { flex: 1, marginTop: 8 },
  list: { paddingHorizontal: 8, paddingBottom: 16 },
  heading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 12, paddingTop: 12, paddingBottom: 6 },
  headingText: { fontSize: 12.5, fontWeight: '600' },
  smallButton: { width: 28, height: 28, borderRadius: 6, alignItems: 'center', justifyContent: 'center', marginRight: -6 },
  skeleton: { paddingHorizontal: 12, paddingVertical: 10, gap: 8 },
  skeletonLine: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  bar: { borderRadius: 999 },
  note: { alignItems: 'center', gap: 6, paddingHorizontal: 16, paddingTop: 24, paddingBottom: 8 },
  noteTitle: { fontSize: 13.5, fontWeight: '500', marginTop: 2 },
  noteLine: { fontSize: 12.5, textAlign: 'center', lineHeight: 18 },
  noteButton: { marginTop: 8, minWidth: 120 },
  more: { height: 44, alignItems: 'center', justifyContent: 'center' },
  archived: { height: ROW_HEIGHT, flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 8, paddingHorizontal: 12, marginTop: 4 },
  archivedText: { fontSize: 13, fontWeight: '500' },
  archivedCount: { fontSize: 13, fontVariant: ['tabular-nums'] },
  account: { paddingHorizontal: 8, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth },
  accountRow: { height: 52, flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 8, paddingHorizontal: 8 },
  avatar: { width: 30, height: 30, borderRadius: 7 },
  initial: { alignItems: 'center', justifyContent: 'center' },
  initialText: { fontSize: 13, fontWeight: '500' },
  accountName: { flex: 1, fontSize: 15, fontWeight: '500' },
})
