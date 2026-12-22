import { useAuth } from '@clerk/expo'
import { useQuery } from '@tanstack/react-query'
import { api, isAuthRejection } from '@/lib/api'

/** Core's profile of the signed-in user (GET /api/auth/me), as on web. */
export interface MeUser {
  id: string
  email: string
  firstName: string | null
  lastName: string | null
  imageUrl: string | null
  role: 'USER' | 'ADMIN'
  createdAt: string
  onboardedAt: string | null
  heardFrom: string | null
}

export const GET_ME_QUERY_KEY = ['get-me'] as const

/** `data` is null when core refused the session (blocked or unverified account). */
export const useGetMe = () => {
  const { isLoaded, isSignedIn, userId } = useAuth()
  return useQuery({
    queryKey: [...GET_ME_QUERY_KEY, userId],
    queryFn: async () => {
      try {
        return (await api<{ data: MeUser }>('/auth/me')).data ?? null
      } catch (error) {
        if (isAuthRejection(error)) return null
        throw error
      }
    },
    enabled: isLoaded && !!isSignedIn,
    staleTime: 5 * 60 * 1000,
    retry: (failures, error) => !isAuthRejection(error) && failures < 3,
  })
}
