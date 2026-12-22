import type { ReactNode } from 'react'
import { PageHeader } from '@/components/ui/Card'
import { cx } from '@/components/ui/cx'

/** A settings page: its title and line, then its sections. */
export function SettingsFrame({
  title,
  description,
  bar,
  children,
}: {
  title: string
  description?: ReactNode
  /** Its SaveBar, on a page whose changes are saved together. */
  bar?: ReactNode
  children: ReactNode
}) {
  return (
    // Phones: the shell's menu bar is right above, so less room on top.
    <div className={cx('mx-auto w-full max-w-3xl px-4 pt-4 md:pt-14', bar ? 'flex min-h-full flex-col pb-8' : 'pb-10 md:pb-14')}>
      <div>
        <PageHeader title={title} description={description} />
        {children}
      </div>
      {bar}
    </div>
  )
}

/** A titled group of settings: plain rows between hairlines. */
export function SettingsSection({
  title,
  description,
  id,
  className,
  action,
  children,
}: {
  title?: ReactNode
  description?: ReactNode
  id?: string
  className?: string
  /** A small button on the right of the title and description. */
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section id={id} className={cx('mt-10 first:mt-8', className)}>
      {/* As a page's header: the action goes under the text where it would squeeze it (a phone). */}
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
        <div className="min-w-48 flex-1">
          {title && <h2 className="text-sm font-medium tracking-[-0.01em]">{title}</h2>}
          {description && <p className="mt-0.5 text-[13px] leading-5 text-fg-muted">{description}</p>}
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      <div className={cx(title || description ? 'mt-3' : undefined)}>{children}</div>
    </section>
  )
}

/**
 * A setting's row: its name and what it does on the left, the control on the right.
 * The text keeps at least 12rem beside the control; a control too wide for that (a
 * phone) goes under it instead of squeezing it to a word a line.
 */
export const rowClass = 'flex flex-wrap items-center gap-x-4 gap-y-3 py-4'
/** The row's name and line, beside the control (see rowClass). */
export const rowTextClass = 'min-w-48 flex-1'

/** One setting: its name and what it does on the left, the control on the right. `top` keeps the text at the top beside a tall control. */
export function SettingRow({ title, description, top = false, children }: { title: ReactNode; description?: ReactNode; top?: boolean; children?: ReactNode }) {
  return (
    <div className={rowClass}>
      <div className={cx(rowTextClass, top && 'self-start')}>
        <h3 className="text-sm font-medium tracking-[-0.01em]">{title}</h3>
        {description && <p className="mt-0.5 text-[13px] leading-5 text-fg-muted">{description}</p>}
      </div>
      {children}
    </div>
  )
}

/** A section's card: a light surface with a hairline edge, its rows between lines. */
export const cardClass = 'rounded-xl bg-surface shadow-card'
/** Rows of a section on its card, each padded in from the card's edge. */
export const rowsClass = `${cardClass} divide-y divide-border [&>*]:px-4`
