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
export const GROUP_FIRST = 5
export const GROUP_MORE = 10

/** The environments with threads, the one used last first; then the repos, the same way. */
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
  // Threads come newest first, so a group's first one says when it was last used.
  const byLatest = (a: ThreadGroup, b: ThreadGroup) => b.threads[0]!.updatedAt.localeCompare(a.threads[0]!.updatedAt)
  return [...[...groups.values()].filter((g) => g.threads.length > 0).sort(byLatest), ...[...repos.values()].sort(byLatest)]
}

/**
 * The rows a group shows: the first `limit` when open, plus running ones; none when shut.
 * The thread you're on always shows, so you can see where you are.
 */
export const visibleThreads = (group: ThreadGroup, { open, limit, activeId }: { open: boolean; limit: number; activeId?: string }) =>
  group.threads.filter((t, index) => t.id === activeId || (open && (index < limit || t.status === 'RUNNING')))
