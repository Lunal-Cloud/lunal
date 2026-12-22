import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '@/lib/api'

export type TaskStatus = 'IDLE' | 'RUNNING' | 'FAILED'

/** A thread in the list (GET /api/tasks), as on web (web/src/hooks/useTasks.ts). */
export interface TaskSummary {
  id: string
  title: string
  status: TaskStatus
  repoFullName: string
  environmentId?: string | null
  agentCredentialId?: string
  agentCredentialIds?: string[]
  sandboxCredentialId?: string
  branch?: string | null
  model?: string | null
  archived: boolean
  pinned: boolean
  /** The agent is still naming the task: its title is about to change. */
  naming?: boolean
  createdAt: string
  updatedAt: string
}

export const TASKS_KEY = ['tasks'] as const
const taskKey = (id: string) => ['task', id] as const

/** Threads shown at first, and added each time the list reaches its end. */
export const THREADS_PAGE = 20
/** The most the server lists at once; older ones are found with search. */
export const THREADS_MAX = 500

/**
 * The thread list. With a limit, pinned and running threads all come back and the
 * limit counts only the rest: ask for one more than you show to know if there are more.
 */
export const useTasks = (archived = false, limit?: number) =>
  useQuery({
    queryKey: [...TASKS_KEY, archived, limit ?? 'all'],
    queryFn: async () => {
      const params = new URLSearchParams({ archived: String(archived), ...(limit ? { limit: String(limit) } : {}) })
      return (await api<{ data: TaskSummary[] }>(`/tasks?${params}`)).data
    },
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    // While a thread runs or is being named; after a failed load, until the server is back.
    refetchInterval: (query) =>
      query.state.data?.some((t) => t.status === 'RUNNING' || t.naming) ? 4000 : query.state.status === 'error' ? 10_000 : false,
  })

/** One task's summary, for its screen's header (the chat comes later). */
export const useTask = (id: string | undefined) =>
  useQuery({
    queryKey: taskKey(id ?? ''),
    queryFn: async () => (await api<{ data: TaskSummary }>(`/tasks/${id}`)).data,
    enabled: !!id,
    staleTime: 0,
  })

/** Pinned first, then newest first: where a changed thread now goes in a list. */
const placeTask = (list: TaskSummary[], task: TaskSummary) => {
  const rest = list.filter((t) => t.id !== task.id)
  const index = task.pinned ? rest.filter((t) => t.pinned).length : rest.findIndex((t) => !t.pinned && t.updatedAt < task.updatedAt)
  const at = index < 0 ? rest.length : index
  return [...rest.slice(0, at), task, ...rest.slice(at)]
}

type Lists = [readonly unknown[], TaskSummary[] | undefined][]

/** Rename, pin or archive: shown at once, put back if the server refuses. */
export const useUpdateTask = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async ({ id, ...input }: { id: string; title?: string; archived?: boolean; pinned?: boolean }) =>
      (await api<{ data: TaskSummary }>(`/tasks/${id}`, { method: 'PATCH', body: input })).data,
    onMutate: async ({ id, ...input }) => {
      await queryClient.cancelQueries({ queryKey: TASKS_KEY })
      const saved: Lists = queryClient.getQueriesData<TaskSummary[]>({ queryKey: TASKS_KEY })
      const before = saved.flatMap(([, list]) => list ?? []).find((t) => t.id === id)
      if (before) {
        const after = { ...before, ...input }
        // Each list (active, archived) holds the thread only if it belongs there now.
        for (const [key, list] of saved) {
          if (!list) continue
          queryClient.setQueryData<TaskSummary[]>(key, after.archived === (key[1] === true) ? placeTask(list, after) : list.filter((t) => t.id !== id))
        }
      }
      return saved
    },
    onError: (_error, _input, saved) => saved?.forEach(([key, list]) => queryClient.setQueryData(key, list)),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: TASKS_KEY }),
  })
}

/** Deletes a thread and its sandbox: gone at once, back if the server refuses. */
export const useDeleteTask = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      await api(`/tasks/${id}`, { method: 'DELETE', timeout: 60_000 })
    },
    onMutate: async (id) => {
      await queryClient.cancelQueries({ queryKey: TASKS_KEY })
      const saved: Lists = queryClient.getQueriesData<TaskSummary[]>({ queryKey: TASKS_KEY })
      queryClient.setQueriesData<TaskSummary[]>({ queryKey: TASKS_KEY }, (list) => list?.filter((t) => t.id !== id))
      return saved
    },
    onError: (_error, _id, saved) => saved?.forEach(([key, list]) => queryClient.setQueryData(key, list)),
    onSuccess: (_, id) => {
      queryClient.removeQueries({ queryKey: taskKey(id) })
      void queryClient.invalidateQueries({ queryKey: TASKS_KEY })
    },
  })
}
