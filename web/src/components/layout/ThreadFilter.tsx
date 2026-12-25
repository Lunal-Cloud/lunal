import { useState } from 'react'
import { LuListFilter as IconFilter } from 'react-icons/lu'
import { IconClose, IconLayers, IconSearch } from '@/icons'
import { IconButton } from '@/components/ui/Button'
import Menu, { MenuItem, MenuLabel, MenuSeparator } from '@/components/ui/Menu'
import { cx } from '@/components/ui/cx'
import { useEnvironments } from '@/hooks/useEnvironments'
import { activeFilter, setThreadFilter, useThreadFilter } from '@/lib/threadFilter'

/** With more environments than this, the menu gets a search field. */
const SEARCH_FROM = 8

/** The environments the sidebar's threads are narrowed to, without ones deleted since. */
export const useActiveThreadFilter = () => activeFilter(useThreadFilter(), useEnvironments().data)

/** In the Threads heading: picks the environments whose threads show. */
export default function ThreadFilterButton() {
  const environments = useEnvironments().data ?? []
  const picked = useActiveThreadFilter()
  const [query, setQuery] = useState('')
  // Nothing to choose between (and nothing to clear).
  if (environments.length < 2 && picked.length === 0) return null

  const q = query.trim().toLowerCase()
  const shown = environments
    .filter((e) => e.name.toLowerCase().includes(q))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }))
  const toggle = (id: string) => setThreadFilter(picked.includes(id) ? picked.filter((other) => other !== id) : [...picked, id])

  return (
    <Menu
      align="start"
      width="w-60"
      className="flex"
      onOpenChange={(open) => !open && setQuery('')}
      trigger={(props) => (
        <IconButton
          label="Filter by environment"
          size="xs"
          {...props}
          className={cx(
            'size-6! rounded-[6px]! hover:text-foreground aria-expanded:bg-wash-strong',
            picked.length > 0 ? 'bg-wash-strong text-foreground' : 'text-fg-subtle',
          )}
        >
          <IconFilter className="size-3.5" strokeWidth={1.5} />
        </IconButton>
      )}
    >
      {environments.length > SEARCH_FROM ? (
        <div className="mb-[5px] flex h-[34px] items-center gap-2 border-b border-border px-2.5 pb-[5px]">
          <IconSearch className="size-3.5 shrink-0 text-fg-subtle" />
          <input
            data-autofocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || !shown[0]) return
              event.preventDefault()
              toggle(shown[0].id)
            }}
            placeholder="Search environments…"
            aria-label="Search environments"
            spellCheck={false}
            className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-fg-subtle"
          />
        </div>
      ) : (
        <MenuLabel>Show threads from</MenuLabel>
      )}
      <div className="-mx-[5px] max-h-72 overflow-y-auto px-[5px]">
        {shown.map((environment) => (
          <MenuItem
            key={environment.id}
            icon={<IconLayers />}
            keepOpen
            checked={picked.includes(environment.id)}
            onSelect={() => toggle(environment.id)}
          >
            {environment.name}
          </MenuItem>
        ))}
        {shown.length === 0 && <p className="px-2.5 py-2 text-[13px] text-fg-subtle">Nothing matches.</p>}
      </div>
      {picked.length > 0 && (
        <>
          <MenuSeparator />
          <MenuItem icon={<IconClose />} onSelect={() => setThreadFilter([])}>
            Clear filter
          </MenuItem>
        </>
      )}
    </Menu>
  )
}

/** Under the Threads heading while it's filtered: by what, and a button to clear it. */
export function ThreadFilterRow() {
  const environments = useEnvironments().data
  const picked = useActiveThreadFilter()
  if (picked.length === 0) return null
  const names = picked.flatMap((id) => environments?.find((e) => e.id === id)?.name ?? []).join(', ')
  return (
    <div className="mb-1.5 flex h-8 items-center gap-2 rounded-[6px] bg-wash pr-1 pl-2.5 text-[12.5px] font-medium text-fg-muted">
      <IconLayers className="size-4 shrink-0 text-fg-subtle" />
      <span className="min-w-0 flex-1 truncate" title={names}>
        {names || 'Filtered'}
      </span>
      <IconButton
        label="Clear filter"
        size="xs"
        onClick={(event) => {
          // Not a click on the list, which closes the phone drawer.
          event.stopPropagation()
          setThreadFilter([])
        }}
        className="size-6! rounded-[6px]! text-fg-subtle hover:text-foreground"
      >
        <IconClose className="size-3.5" />
      </IconButton>
    </div>
  )
}
