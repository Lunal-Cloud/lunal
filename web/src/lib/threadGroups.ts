import type { Environment } from '@/hooks/useEnvironments'
import type { TaskSummary } from '@/hooks/useTasks'

/*
 * The sidebar's threads, grouped by the environment they run in. Threads
 * without one (it was deleted, or they're older than environments) go under
 * their repo.
 */

export interface ThreadGroup {
  /** Stable across loads: what the sidebar remembers as open or shut. */
  key: string
  name: string
  /** Null for a repo's group. */
  environmentId: string | null
  /** Newest first. */
  threads: TaskSummary[]
}

/** Threads an open group shows at first, and how many each Show more adds. */
export const GROUP_FIRST = 3
export const GROUP_MORE = 10

const byName = (a: ThreadGroup, b: ThreadGroup) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true })

/** Every environment by name (so rows keep their place), even with no threads; then the repos. */
export const groupThreads = (threads: TaskSummary[], environments: Pick<Environment, 'id' | 'name'>[]): ThreadGroup[] => {
  const groups = new Map<string, ThreadGroup>(
    environments.map((e) => [e.id, { key: `environment:${e.id}`, name: e.name, environmentId: e.id, threads: [] }]),
  )
  const repos = new Map<string, ThreadGroup>()
  for (const thread of [...threads].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
    let group = groups.get(thread.environmentId ?? '')
    if (!group) {
      const name = thread.repoFullName || 'No environment'
      group = repos.get(name) ?? { key: `repo:${name}`, name, environmentId: null, threads: [] }
      repos.set(name, group)
    }
    group.threads.push(thread)
  }
  return [...[...groups.values()].sort(byName), ...[...repos.values()].sort(byName)]
}

/**
 * The rows a group shows: the first `limit` when open, plus running ones; none when shut.
 * The thread you're on always shows, so you can see where you are.
 */
export const visibleThreads = (group: ThreadGroup, { open, limit, activeId }: { open: boolean; limit: number; activeId?: string }) =>
  group.threads.filter((t, index) => t.id === activeId || (open && (index < limit || t.status === 'RUNNING')))
