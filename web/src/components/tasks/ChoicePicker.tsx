import { Fragment, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { motion, useReducedMotion } from 'framer-motion'
import { IconCheck, IconSearch } from '@/icons'
import { useAnchoredPanel, useDismissOutside } from '@/components/tasks/anchoredPanel'

export interface PickerChoice {
  id: string
  label: string
  icon?: ReactNode
  /** Muted, at the right. */
  hint?: ReactNode
  /** A choice with a `section` starts a group under that heading. */
  section?: string
  disabled?: boolean
}

/** A "/" command of Lunal's own that opens a list over the task box, like `/model`. */
export interface CommandPicker {
  /** The command, without its slash: "agent". */
  name: string
  description: string
  /** The list's heading: "Harness". */
  title: string
  choices: PickerChoice[]
  selected?: string
  onPick: (id: string) => void
}

/** Past this many choices, a search field tops the list. */
const SEARCH_FROM = 8

/** One of Lunal's "/" pickers: a short list over the task box. Picking closes it. */
export default function ChoicePicker({ picker, anchorRef, onClose }: {
  picker: CommandPicker
  anchorRef: RefObject<HTMLFormElement | null>
  onClose: (restoreFocus: boolean) => void
}) {
  const [search, setSearch] = useState('')
  const [active, setActive] = useState<string | null>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const highlightId = useId()
  const reduceMotion = useReducedMotion()
  const searchable = picker.choices.length > SEARCH_FROM
  const query = search.trim().toLowerCase()

  // Each shown choice with its group's heading when it's the first shown from that group.
  let group: string | undefined
  let lastShown: string | undefined | null = null
  const shown = picker.choices.flatMap((choice) => {
    if (choice.section) group = choice.section
    if (query && !choice.label.toLowerCase().includes(query)) return []
    const heading = group !== lastShown ? group : undefined
    lastShown = group
    return [{ ...choice, heading }]
  })

  useAnchoredPanel(panelRef, anchorRef, 280)
  useDismissOutside(panelRef, onClose)

  // Opens on the current choice (or the search field, for a long list).
  useLayoutEffect(() => {
    const panel = panelRef.current
    if (!panel) return
    const current = listRef.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')
    const field = searchable ? panel.querySelector<HTMLInputElement>('input') : null
    ;(field ?? current ?? listRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)') ?? panel).focus({ preventScroll: true })
    current?.scrollIntoView({ block: 'nearest' })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when it opens
  }, [])

  const choose = (choice: PickerChoice) => {
    if (choice.disabled) return
    onClose(true)
    if (choice.id !== picker.selected) picker.onPick(choice.id)
  }

  const navigate = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return
    const inSearch = event.target instanceof HTMLInputElement
    if (event.key === 'Escape' || (event.key === 'Tab' && !inSearch)) {
      event.preventDefault()
      event.stopPropagation()
      onClose(true)
      return
    }
    const arrow = event.key === 'ArrowDown' || event.key === 'ArrowUp'
    const end = (event.key === 'Home' || event.key === 'End') && !inSearch
    if (!arrow && !end) return
    const rows = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])]
    if (!rows.length) return
    event.preventDefault()
    const current = rows.indexOf(document.activeElement as HTMLButtonElement)
    if (event.key === 'Home') return rows[0]?.focus()
    if (event.key === 'End') return rows.at(-1)?.focus()
    const down = event.key === 'ArrowDown'
    const next = current < 0 ? (down ? 0 : rows.length - 1) : (current + (down ? 1 : -1) + rows.length) % rows.length
    rows[next]?.focus()
  }

  return createPortal(
    <motion.div
      ref={panelRef}
      role="dialog"
      aria-labelledby={titleId}
      tabIndex={-1}
      onKeyDown={navigate}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) onClose(false)
      }}
      initial={reduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.96 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
      className="fixed z-50 flex min-h-0 flex-col rounded-[14px] bg-surface p-[5px] shadow-popover outline-none"
    >
      {searchable && (
        <label className="field field-sm mb-[5px] flex shrink-0 items-center gap-2 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-solid has-[:focus-visible]:outline-focus">
          <IconSearch className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
          <input
            className="h-full min-w-0 flex-1 bg-transparent outline-none placeholder:text-fg-subtle focus-visible:outline-none touch:text-base"
            aria-label={`Search ${picker.title.toLowerCase()}`}
            placeholder={`Search ${picker.title.toLowerCase()}…`}
            spellCheck={false}
            value={search}
            onChange={(event) => {
              setSearch(event.currentTarget.value)
              setActive(null)
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
              event.preventDefault()
              const first = shown.find((choice) => !choice.disabled)
              if (first) choose(first)
            }}
          />
        </label>
      )}
      <div ref={listRef} role="group" aria-labelledby={titleId} className="min-h-0 space-y-0.5 overflow-y-auto overscroll-contain" onMouseLeave={() => setActive(null)}>
        <h2 id={titleId} className="px-2.5 py-1 text-xs font-medium text-fg-subtle">{picker.title}</h2>
        {shown.map((choice, index) => (
          <Fragment key={choice.id}>
            {choice.heading && choice.heading !== picker.title && (
              <>
                {index > 0 && <div className="mx-1 my-1 h-px bg-border" aria-hidden />}
                <h3 className="px-2.5 pt-1 pb-0.5 text-xs font-medium text-fg-subtle">{choice.heading}</h3>
              </>
            )}
            <button
              type="button"
              aria-pressed={choice.id === picker.selected}
              disabled={choice.disabled}
              onClick={() => choose(choice)}
              onMouseEnter={() => setActive(choice.id)}
              onFocus={() => setActive(choice.id)}
              onBlur={() => setActive(null)}
              className="relative flex h-[34px] w-full select-none items-center gap-2.5 rounded-lg px-2.5 text-left text-[13.5px] font-medium text-text outline-none disabled:opacity-50 touch:h-10 [&_svg]:size-3.5"
            >
              {(active ?? picker.selected) === choice.id && !choice.disabled && (
                <motion.span
                  aria-hidden
                  layoutId={reduceMotion ? undefined : highlightId}
                  className="pointer-events-none absolute inset-0 rounded-lg bg-wash"
                  transition={{ type: 'spring', stiffness: 700, damping: 45, mass: 0.6 }}
                />
              )}
              {choice.icon && <span className="relative flex shrink-0 items-center">{choice.icon}</span>}
              <span className="relative min-w-0 flex-1 truncate" title={choice.label}>{choice.label}</span>
              {choice.hint && <span className="relative shrink-0 text-[12px] font-normal text-fg-subtle">{choice.hint}</span>}
              {choice.id === picker.selected && <IconCheck className="relative size-3.5 shrink-0 text-foreground" aria-hidden />}
            </button>
          </Fragment>
        ))}
        {!shown.length && <p className="px-2.5 py-2 text-sm text-fg-muted">{query ? 'Nothing matches.' : 'Nothing to pick here yet.'}</p>}
      </div>
    </motion.div>,
    document.body,
  )
}
