import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'

/** An environment (GET /api/environments): its name and repos, all the app shows for now. */
export interface Environment {
  id: string
  name: string
  repos: { fullName: string; baseBranch: string | null }[]
}

export const useEnvironments = () =>
  useQuery({
    queryKey: ['environments'],
    queryFn: async () => (await api<{ data: Environment[] }>('/environments')).data,
    staleTime: 5 * 60 * 1000,
  })
