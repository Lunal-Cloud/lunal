import { Fragment, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { IconCheck, IconChevronDown, IconChevronRight, IconSearch } from '@/icons'
import Menu, { MenuItem, MenuLabel, MenuSeparator } from '@/components/ui/Menu'
import { cx } from '@/components/ui/cx'
import { matches, TOUCH } from '@/lib/media'

/** How tall a side list grows before it scrolls. */
const MAX_LIST_PX = 384

export interface NestedRow {
  key: string
  label: string
  /** The current choice's label, shown on the row. */
  value?: string
  /** Shown before the value. */
  valueIcon?: ReactNode
  /** A choice with a `section` starts a new group under that heading. */
  choices: {
    id: string
    label: string
    hint?: ReactNode
    icon?: ReactNode
    disabled?: boolean
    section?: string
  }[]
  selected?: string
  onPick: (id: string) => void
  /** Keeps a choice's hint beside the check when it's the selected one. */
  hintWhenSelected?: boolean
  /** Width class of the choices panel; w-48 by default. */
  width?: string
  /** Shown grayed out, its choices shut: it can't change right now. */
  disabled?: boolean
  /** A search field over the choices, for a long list. */
  searchable?: boolean
}

/** The choices whose label has the query, each with its group's heading when it's the first shown from that group. */
const filterChoices = (choices: NestedRow['choices'], query: string) => {
  const q = query.trim().toLowerCase()
  let group: string | undefined
  let lastShown: string | undefined
  let first = true
  return choices.flatMap((choice) => {
    if (choice.section) group = choice.section
    if (q && !choice.label.toLowerCase().includes(q)) return []
    const heading = first || group !== lastShown ? group : undefined
    const separated = !first && heading !== undefined
    first = false
    lastShown = group
    return [{ ...choice, heading, separated }]
  })
}

/**
 * A chip that opens a short menu of settings (Model, Effort…). Pointing at a
 * row opens its choices beside it; a click or the right arrow does too, for
 * touch and keyboards.
 */
export default function NestedMenu({
  title,
  summary,
  rows,
  icon,
}: {
  /** Tooltip and accessible name of the chip. */
  title: string
  /** What the chip shows: the current choices. */
  summary: ReactNode
  rows: NestedRow[]
  icon?: ReactNode
}) {
  const [sub, setSub] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  // Another list (or none) starts with an empty search.
  const openSub = (key: string | null) => {
    if (key !== sub) setQuery('')
    setSub(key)
  }
  return (
    <Menu
      align="start"
      className="min-w-0"
      width="w-64"
      onOpenChange={(open) => !open && openSub(null)}
      trigger={(props) => (
        <button
          type="button"
          {...props}
          title={title}
          className="group/chip flex h-7 min-w-0 items-center gap-1.5 rounded-lg px-2 text-[12.5px] font-medium text-fg-muted transition-colors hover:bg-wash hover:text-foreground aria-expanded:bg-wash aria-expanded:text-foreground [&>svg]:size-3.5 [&>svg]:shrink-0"
        >
          {icon}
          {summary}
          <IconChevronDown className="size-3! text-fg-subtle transition-transform duration-200 ease-soft group-aria-expanded/chip:rotate-180" />
        </button>
      )}
    >
      {/* Leaving the rows and their side list together closes it. */}
      <div onMouseLeave={() => openSub(null)}>
        {rows.map((row) => {
          const shown = filterChoices(row.choices, row.searchable && sub === row.key ? query : '')
          return (
            <SubRow
              key={row.key}
              label={row.label}
              value={row.value}
              valueIcon={row.valueIcon}
              width={row.width}
              valueWidth="max-w-36"
              disabled={row.disabled}
              open={sub === row.key}
              onOpen={() => openSub(row.key)}
              onClose={() => openSub(null)}
              header={
                row.searchable && (
                  <div className="flex h-[34px] items-center gap-2 border-b border-border px-2.5">
                    <IconSearch className="size-3.5 shrink-0 text-fg-subtle" />
                    <input
                      data-autofocus
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
                        event.preventDefault()
                        // Picks the first match, the way a click on its row would.
                        event.currentTarget
                          .closest('[role="group"]')
                          ?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')
                          ?.click()
                      }}
                      aria-label={`Search ${row.label.toLowerCase()}`}
                      placeholder={`Search ${row.label.toLowerCase()}…`}
                      spellCheck={false}
                      className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-fg-subtle touch:text-base"
                    />
                  </div>
                )
              }
            >
              {shown.map((choice) => (
                <Fragment key={choice.id}>
                  {choice.separated && <MenuSeparator />}
                  {choice.heading && <MenuLabel>{choice.heading}</MenuLabel>}
                  <MenuItem
                    icon={choice.icon}
                    disabled={choice.disabled}
                    onSelect={() => row.onPick(choice.id)}
                    hint={
                      choice.id !== row.selected ? (
                        choice.hint
                      ) : row.hintWhenSelected ? (
                        <span className="flex items-center gap-2">
                          {choice.hint}
                          <IconCheck className="size-3.5 text-foreground" />
                        </span>
                      ) : (
                        <IconCheck className="size-3.5 text-foreground" />
                      )
                    }
                  >
                    {choice.label}
                  </MenuItem>
                </Fragment>
              ))}
              {shown.length === 0 && <p className="px-2.5 py-2 text-[13px] text-fg-subtle">Nothing matches.</p>}
            </SubRow>
          )
        })}
      </div>
    </Menu>
  )
}

/** A row with its choices in a panel to the right, open while pointed at. Usable in any Menu as a submenu. */
export function SubRow({
  label,
  icon,
  value,
  valueIcon,
  width = 'w-48',
  valueWidth = 'max-w-28',
  dense = false,
  scrolls = true,
  disabled = false,
  open,
  onOpen,
  onClose,
  header,
  children,
}: {
  /** Above the list, staying put while it scrolls (a search field). */
  header?: ReactNode
  /** Matches a dense Menu. */
  dense?: boolean
  /** A long list scrolls. Off for a short one holding SubRows of its own, whose panels would be clipped. */
  scrolls?: boolean
  /** Grayed out, and its choices never open. */
  disabled?: boolean
  label: string
  /** Before the label, like a MenuItem's. */
  icon?: ReactNode
  value?: string
  valueIcon?: ReactNode
  width?: string
  /** Max width class of the value, truncated past it. */
  valueWidth?: string
  open: boolean
  onOpen: () => void
  onClose: () => void
  children: ReactNode
}) {
  const rowRef = useRef<HTMLDivElement>(null)
  const sideRef = useRef<HTMLDivElement>(null)
  const headerRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  // Fades at the top and bottom while there's more to scroll to that way.
  const [more, setMore] = useState({ above: false, below: false })
  const measureMore = () => {
    const list = listRef.current
    if (!list) return
    const above = list.scrollTop > 1
    const below = list.scrollTop + list.clientHeight < list.scrollHeight - 1
    setMore((current) => (current.above === above && current.below === below ? current : { above, below }))
  }
  // Kept on the screen, measured and placed before paint: beside the row, moved
  // up just enough to fit, and to the menu's left when there's no room on the
  // right. A long list scrolls past MAX_LIST_PX, its slim scrollbar in a lane of its own.
  useLayoutEffect(() => {
    const side = sideRef.current
    const list = listRef.current
    const row = rowRef.current
    if (!open || !side || !list || !row) return
    const margin = 8
    const rowRect = row.getBoundingClientRect()
    const rowTop = rowRect.top
    const headerHeight = headerRef.current?.offsetHeight ?? 0
    const listHeight = scrolls
      ? Math.min(list.scrollHeight, MAX_LIST_PX - headerHeight, window.innerHeight - margin * 2 - headerHeight)
      : list.scrollHeight
    if (scrolls) list.style.maxHeight = `${listHeight}px`
    const height = listHeight + headerHeight
    const top = Math.max(margin, Math.min(rowTop + (dense ? -4 : -5), window.innerHeight - margin - height))
    side.style.top = `${top - rowTop}px`
    measureMore()
    const rect = side.getBoundingClientRect()
    if (rect.right > window.innerWidth - margin) {
      Object.assign(side.style, {
        left: 'auto',
        right: '100%',
        paddingLeft: '0',
        paddingRight: '0.5rem',
      })
      // No room on either side (a phone): over the menu instead, just under its row, kept on the screen.
      if (side.getBoundingClientRect().left < margin) {
        Object.assign(side.style, { right: 'auto', paddingRight: '0' })
        const left = Math.max(margin, Math.min(rowRect.left, window.innerWidth - margin - side.offsetWidth))
        const below = Math.max(margin, Math.min(rowRect.bottom + 2, window.innerHeight - margin - height))
        Object.assign(side.style, { left: `${left - rowRect.left}px`, top: `${below - rowTop}px` })
      }
    }
  }, [open, dense, scrolls])

  // A filtered list changes height: its fades follow.
  useLayoutEffect(() => {
    if (open) measureMore()
  })

  const focusFirst = () =>
    // After the side list renders. Its search field first, but not on a touch screen, where it would open the keyboard.
    requestAnimationFrame(() =>
      (
        (!matches(TOUCH) && sideRef.current?.querySelector<HTMLElement>('[data-autofocus]')) ||
        sideRef.current?.querySelector<HTMLElement>('[role="menuitem"]')
      )?.focus(),
    )

  const onRowKey = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowRight') return
    event.preventDefault()
    onOpen()
    focusFirst()
  }

  const onSideKey = (event: KeyboardEvent) => {
    const items = [...(sideRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])]
    const index = items.indexOf(document.activeElement as HTMLElement)
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      // Up and down stay in this list.
      event.preventDefault()
      event.stopPropagation()
      items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
    } else if (event.key === 'ArrowLeft' && !(event.target instanceof HTMLInputElement && event.target.value)) {
      event.preventDefault()
      event.stopPropagation()
      onClose()
      rowRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
    }
  }

  return (
    <div ref={rowRef} className="relative" onMouseEnter={disabled ? onClose : onOpen}>
      <div onKeyDown={disabled ? undefined : onRowKey}>
        <MenuItem
          keepOpen
          disabled={disabled}
          icon={icon}
          onSelect={() => {
            onOpen()
            focusFirst()
          }}
          hint={
            <span className={cx('flex items-center gap-1.5', open && 'text-foreground')}>
              {valueIcon}
              <span className={cx(valueWidth, 'truncate')}>{value}</span>
              <IconChevronRight className="size-3.5" />
            </span>
          }
        >
          {label}
        </MenuItem>
      </div>
      <AnimatePresence>
        {open && !disabled && (
          <motion.div
            ref={sideRef}
            role="group"
            aria-label={label}
            onKeyDown={onSideKey}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.1 } }}
            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
            // The left padding bridges the gap, so the pointer can cross to it without closing it.
            className={cx('absolute left-full z-10', dense ? 'top-[-4px] pl-1' : 'top-[-5px] pl-2')}
          >
            <div
              className={cx(
                width,
                'relative max-w-[calc(100vw-16px)] bg-surface shadow-popover',
                scrolls && 'overflow-hidden',
                dense ? 'rounded-[6px]' : 'rounded-[11px]',
              )}
            >
              {header && <div ref={headerRef}>{header}</div>}
              {/* The fades sit over the list alone, under the header. */}
              <div className="relative">
                <div
                  ref={listRef}
                  onScroll={measureMore}
                  className={cx(scrolls && 'overflow-y-auto overscroll-contain [scrollbar-gutter:stable]', dense ? 'p-1' : 'p-[5px]')}
                >
                  {children}
                </div>
                <div
                  aria-hidden
                  className={cx(
                    'pointer-events-none absolute top-0 right-3 left-0 h-7 bg-linear-to-b from-surface to-transparent transition-opacity duration-150',
                    more.above ? 'opacity-100' : 'opacity-0',
                  )}
                />
                <div
                  aria-hidden
                  className={cx(
                    'pointer-events-none absolute right-3 bottom-0 left-0 h-7 bg-linear-to-t from-surface to-transparent transition-opacity duration-150',
                    more.below ? 'opacity-100' : 'opacity-0',
                  )}
                />
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
