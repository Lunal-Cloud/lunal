import { AnimatePresence, motion } from 'framer-motion'
import { useEffect } from 'react'
import Button from '@/components/ui/Button'

/**
 * "Unsaved changes", Discard and Save, floating over the page's bottom edge
 * while there's something to save. Goes last in a page that's a flex column at
 * least as tall as the screen. Its room is always kept, so at the end of the
 * page it covers nothing.
 */
export default function SaveBar({
  open,
  saving,
  disabled,
  onSave,
  onDiscard,
}: {
  open: boolean
  saving: boolean
  /** Changed, but can't be saved as it is. */
  disabled?: boolean
  onSave: () => void
  onDiscard?: () => void
}) {
  // Browsers ask before closing the tab with unsaved changes.
  useEffect(() => {
    if (!open) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [open])

  return (
    <div className="pointer-events-none sticky bottom-4 z-30 mt-auto flex h-18 shrink-0 items-end justify-center">
      <AnimatePresence>
        {open && (
          <motion.div
            role="region"
            aria-label="Unsaved changes"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 12, transition: { duration: 0.12 } }}
            transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
            className="pointer-events-auto flex w-full items-center gap-6 rounded-[14px] border border-border-strong bg-surface p-1.5 pl-4 shadow-popover sm:w-96"
          >
            <span className="flex min-w-0 flex-1 items-center gap-2.5 text-[13px] font-medium">
              <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-brand ring-3 ring-brand/20" />
              <span className="truncate">Unsaved changes</span>
            </span>
            <div className="flex shrink-0 items-center gap-1">
              <Button variant="ghost" size="sm" onClick={onDiscard} disabled={saving}>
                Discard
              </Button>
              <Button variant="brand" size="sm" loading={saving} onClick={onSave} disabled={disabled}>
                Save changes
              </Button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
