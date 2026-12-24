import { cx } from './cx'

export type ButtonVariant = 'primary' | 'brand' | 'secondary' | 'ghost' | 'destructive' | 'danger-ghost'
export type ButtonSize = 'xs' | 'sm' | 'md' | 'lg'

/** Classes for anything that should look like a button (links included). */
export const buttonClass = ({
  variant = 'secondary',
  size = 'md',
  iconOnly = false,
  round = false,
  className,
}: { variant?: ButtonVariant; size?: ButtonSize; iconOnly?: boolean; round?: boolean; className?: string } = {}) =>
  cx('btn', `btn-${variant}`, size !== 'md' && `btn-${size}`, iconOnly && 'btn-icon', round && 'btn-round', className)

/** Classes for a text input or native select. */
export const fieldClass = (size: 'sm' | 'md' = 'md', className?: string) => cx('field', size === 'sm' && 'field-sm', className)
