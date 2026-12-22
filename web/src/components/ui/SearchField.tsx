import { IconSearch } from '@/icons'
import { cx } from './cx'

/** The search over a page's list, just above its card. Escape clears it. */
export default function SearchField({
  value,
  onChange,
  label,
  count,
  className,
}: {
  value: string
  onChange: (value: string) => void
  /** The placeholder, and its name for screen readers: "Search agents". */
  label: string
  /** How many match, on the right. */
  count?: number
  className?: string
}) {
  return (
    <label
      className={cx(
        'mb-2 flex h-9 items-center gap-2 rounded-[8px] bg-surface px-3 text-fg-subtle shadow-card focus-within:shadow-control-focus',
        className,
      )}
    >
      <IconSearch className="size-4 shrink-0" />
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => event.key === 'Escape' && onChange('')}
        placeholder={label}
        aria-label={label}
        spellCheck={false}
        autoComplete="off"
        className="min-w-0 flex-1 bg-transparent text-[13.5px] text-foreground outline-none placeholder:text-fg-faint focus-visible:outline-none"
      />
      {count !== undefined && <span className="text-[12px] tabular-nums">{count}</span>}
    </label>
  )
}

/** In the list's place when nothing matches. */
export function NoMatches({ children }: { children: string }) {
  return (
    <p role="status" className="py-6 text-center text-[13px] text-fg-muted">
      {children}
    </p>
  )
}
