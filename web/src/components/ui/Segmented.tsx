import { motion, useReducedMotion } from 'framer-motion'
import { useId, type ReactNode } from 'react'
import { cx } from './cx'
import PhoneText from './PhoneText'

export interface SegmentOption<T extends string> {
  value: T
  label: string
  /** A shorter label, on a phone. */
  phoneLabel?: string
  icon?: ReactNode
  /** Hide the label below `sm`, keeping the icon. */
  compact?: boolean
  /** Show only the icon; the label becomes its tooltip. */
  iconOnly?: boolean
  /** A small marker after the label (a count, a dot). */
  extra?: ReactNode
  /** Its keyboard shortcut, shown in the tooltip. */
  shortcut?: string
}

/**
 * A gray track with a white raised pill that glides to the active option.
 * `role` picks the semantics: tabs that switch a view, or a radio group.
 */
export default function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
  role = 'radiogroup',
  size = 'md',
  variant = 'track',
  fill = false,
  className,
}: {
  value: T
  onChange: (value: T) => void
  options: SegmentOption<T>[]
  label: string
  role?: 'radiogroup' | 'tablist'
  size?: 'sm' | 'md'
  /**
   * track: options in a gray tray, the chosen one raised. plain: no tray, each
   * option its own bordered button, the chosen one on a soft wash.
   */
  variant?: 'track' | 'plain'
  /** On a phone, as wide as its row, the options sharing it evenly (easier to tap). */
  fill?: boolean
  className?: string
}) {
  const id = useId()
  const reduceMotion = useReducedMotion()
  const item = role === 'tablist' ? 'tab' : 'radio'

  return (
    <div
      role={role}
      aria-label={label}
      className={cx(
        'inline-flex shrink-0 items-center',
        variant === 'plain'
          ? cx('gap-1', size === 'sm' ? 'h-8' : 'h-9')
          : cx('rounded-[9px] bg-wash shadow-[inset_0_0_0_var(--hairline)_var(--border)]', size === 'sm' ? 'h-[30px] p-[3px]' : 'h-9 p-1'),
        fill && 'max-sm:h-9 max-sm:w-full max-sm:*:flex-1',
        className,
      )}
    >
      {options.map((option) => {
        const active = option.value === value
        /** Plain icon-only options slide their name out beside the icon on hover or focus. */
        const reveal = variant === 'plain' && option.iconOnly
        return (
          <button
            key={option.value}
            type="button"
            role={item}
            aria-selected={item === 'tab' ? active : undefined}
            aria-checked={item === 'radio' ? active : undefined}
            aria-label={option.compact || option.iconOnly ? option.label : undefined}
            title={
              (option.compact || option.iconOnly) && !reveal
                ? option.shortcut
                  ? `${option.label} (${option.shortcut})`
                  : option.label
                : option.shortcut
            }
            onClick={() => onChange(option.value)}
            className={cx(
              'relative flex h-full items-center justify-center gap-1.5 rounded-lg text-[13px] font-medium transition-colors duration-150 [&>svg]:size-3.5',
              variant === 'plain'
                ? cx(
                    // Each option its own bordered button, as tall as the row.
                    'group/option border border-border',
                    reveal ? (size === 'sm' ? 'px-2' : 'px-2.5') : 'px-2.5',
                    !active && 'hover:bg-wash focus-visible:bg-wash',
                  )
                : option.iconOnly
                  ? size === 'sm'
                    ? 'w-7'
                    : 'w-8'
                  : 'px-2.5',
              active ? 'text-foreground' : 'text-fg-muted hover:text-foreground',
            )}
          >
            {active && (
              <motion.span
                layoutId={`seg-${id}`}
                // Glide only when the choice changes, not when the row moves (a resize, say).
                layoutDependency={value}
                className={cx(
                  'absolute inset-0 rounded-lg',
                  variant === 'track'
                    ? 'bg-surface shadow-pill dark:bg-[color-mix(in_srgb,var(--foreground)_16%,transparent)] dark:shadow-[inset_0_0_0_var(--hairline)_var(--border-strong)]'
                    : 'bg-wash-strong',
                )}
                transition={reduceMotion ? { duration: 0 } : { type: 'spring', stiffness: 520, damping: 40, mass: 0.8 }}
              />
            )}
            <span className={cx('relative flex items-center [&>svg]:size-3.5', !reveal && 'gap-1.5')}>
              {option.icon}
              {reveal && (
                // A 0fr → 1fr grid column opens to the name's exact width, so the
                // slide eases all the way instead of stopping short.
                <span
                  aria-hidden
                  className={cx(
                    'grid grid-cols-[0fr] transition-[grid-template-columns,margin] duration-300 ease-soft',
                    'group-hover/option:ml-1.5 group-hover/option:grid-cols-[1fr] group-focus-visible/option:ml-1.5 group-focus-visible/option:grid-cols-[1fr]',
                  )}
                >
                  <span
                    className={cx(
                      'min-w-0 overflow-hidden whitespace-nowrap opacity-0 blur-[2px] transition-[opacity,filter,translate] duration-200 ease-soft -translate-x-1',
                      'group-hover/option:translate-x-0 group-hover/option:opacity-100 group-hover/option:blur-none group-hover/option:delay-75',
                      'group-focus-visible/option:translate-x-0 group-focus-visible/option:opacity-100 group-focus-visible/option:blur-none',
                    )}
                  >
                    {option.label}
                  </span>
                </span>
              )}
              {!option.iconOnly && (
                <span className={cx('whitespace-nowrap', option.compact && 'hidden sm:inline')}>
                  {option.phoneLabel ? <PhoneText phone={option.phoneLabel}>{option.label}</PhoneText> : option.label}
                </span>
              )}
              {option.extra}
            </span>
          </button>
        )
      })}
    </div>
  )
}
