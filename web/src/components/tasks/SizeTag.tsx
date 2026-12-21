/** Each machine size's short name, smallest first. */
const SIZE_NAMES: Record<string, string> = { xsmall: 'XS', small: 'S', medium: 'M', large: 'L', xlarge: 'XL' }

/** A size's short name (S, M, XL…) before its CPU and memory in the size menus, in a fixed width so the specs line up. */
export default function SizeTag({ size }: { size: string }) {
  const name = SIZE_NAMES[size]
  if (!name) return null
  return <span className="w-5 shrink-0 text-[11px] font-semibold tracking-wide text-fg-subtle">{name}</span>
}
