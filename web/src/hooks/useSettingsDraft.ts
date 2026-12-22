import { useState } from 'react'
import { useUpdateSettings, type Settings } from '@/hooks/useSettings'
import { apiErrorMessage } from '@/lib/apiError'
import { settingsChanges, type SettingsDraft } from '@/lib/settingsDraft'
import { toast } from '@/lib/toast'

/** A settings page's changes, kept here until they're saved together or discarded. */
export const useSettingsDraft = (saved: Settings | undefined) => {
  const update = useUpdateSettings()
  const [draft, setDraft] = useState<SettingsDraft>({})
  const changes = saved ? settingsChanges(saved, draft) : null
  return {
    /** The settings as the page shows them: what's saved, with the changes over it. */
    settings: saved && { ...saved, ...draft, defaults: { ...saved.defaults, ...draft.defaults } },
    change: (next: SettingsDraft) =>
      setDraft((current) => ({ ...current, ...next, defaults: { ...current.defaults, ...next.defaults } })),
    /** For the page's SaveBar. */
    bar: {
      open: !!changes,
      saving: update.isPending,
      onDiscard: () => setDraft({}),
      onSave: () => {
        if (!changes || update.isPending) return
        update.mutate(changes, {
          // Unless something changed again meanwhile.
          onSuccess: () => {
            setDraft((current) => (current === draft ? {} : current))
            toast.success('Settings saved')
          },
          onError: (error) => toast.error("Couldn't save", { description: apiErrorMessage(error) }),
        })
      },
    },
  }
}
