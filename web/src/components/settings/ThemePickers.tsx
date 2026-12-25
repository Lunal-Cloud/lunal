import { useTheme } from 'next-themes'
import { cx } from '@/components/ui/cx'
import { COLOR_THEMES, setColorTheme, themeById, useColorTheme, type Palette } from '@/lib/colorTheme'
import { setSidebarThreads, useSidebarThreads, type SidebarThreads } from '@/lib/sidebarThreads'

const mix = (a: string, percent: number, b: string) => `color-mix(in srgb, ${a} ${percent}%, ${b})`

/** A tiny window in a palette's colors: the sidebar, the page with two lines of text, and the task box. */
function Preview({ palette }: { palette: Palette }) {
  const line = (percent: number, width: string) => (
    <span className="block h-[3px] rounded-full" style={{ width, background: mix(palette.foreground, percent, palette.background) }} />
  )
  return (
    <span className="flex size-full" style={{ background: palette.sidebar }}>
      <span className="w-[20%] p-1.5">
        <span className="block h-1.5 w-full rounded-full" style={{ background: mix(palette.foreground, 18, palette.sidebar) }} />
      </span>
      <span
        className="my-1.5 mr-1.5 flex flex-1 flex-col gap-1 rounded-[4px] p-2"
        style={{ background: palette.background, boxShadow: `0 0 0 0.5px ${mix(palette.foreground, 14, palette.background)}` }}
      >
        <span
          className="mb-1 ml-auto block h-1.5 w-1/3 rounded-full"
          style={{ background: mix(palette.foreground, 14, palette.background) }}
        />
        {line(45, '70%')}
        {line(30, '45%')}
        <span
          className="mt-auto flex h-3 items-center justify-end rounded-[4px] px-1"
          style={{ background: palette.surface, boxShadow: `0 0 0 0.5px ${mix(palette.foreground, 18, palette.surface)}` }}
        >
          <span className="size-1.5 rounded-[2px]" style={{ background: palette.accent }} />
        </span>
      </span>
    </span>
  )
}

const tileClass = (chosen: boolean) =>
  cx(
    'relative block aspect-[3/2] w-full overflow-hidden rounded-lg transition-shadow duration-150',
    chosen
      ? 'shadow-[0_0_0_1.5px_var(--brand)]'
      : 'shadow-[0_0_0_var(--hairline)_var(--border)] hover:shadow-[0_0_0_1px_var(--border-strong)]',
  )

type Mode = 'system' | 'light' | 'dark'

/** Light, dark or the system's, each shown as a little window in the current theme. */
export function ModePicker() {
  const { theme, setTheme } = useTheme()
  const colors = themeById(useColorTheme())
  const mode = (theme as Mode | undefined) ?? 'system'
  const options: { value: Mode; label: string }[] = [
    { value: 'system', label: 'System' },
    { value: 'light', label: 'Light' },
    { value: 'dark', label: 'Dark' },
  ]
  return (
    <div role="radiogroup" aria-label="Mode" className="grid w-full grid-cols-3 gap-2.5 sm:w-[300px] sm:shrink-0">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={mode === option.value}
          onClick={() => setTheme(option.value)}
          className="group text-center"
        >
          <span className={tileClass(mode === option.value)}>
            {option.value === 'system' ? (
              <>
                <Preview palette={colors.light} />
                <span className="absolute inset-0 [clip-path:inset(0_0_0_50%)]">
                  <Preview palette={colors.dark} />
                </span>
              </>
            ) : (
              <Preview palette={option.value === 'light' ? colors.light : colors.dark} />
            )}
          </span>
          <span
            className={cx(
              'mt-1.5 block text-[12.5px] font-medium transition-colors',
              mode === option.value ? 'text-foreground' : 'text-fg-subtle group-hover:text-foreground',
            )}
          >
            {option.label}
          </span>
        </button>
      ))}
    </div>
  )
}

/** The app's sidebar in miniature, in the current theme: threads in one list, or under their environments. */
function SidebarPreview({ threads }: { threads: SidebarThreads }) {
  const bar = (width: string, strength: string) => (
    <span className={cx('block h-[3px] rounded-full bg-foreground', strength)} style={{ width }} />
  )
  // The sandbox's and the agent's logos.
  const logos = (
    <span className="ml-auto flex shrink-0 gap-[3px]">
      <span className="size-1 rounded-[1px] bg-foreground/30" />
      <span className="size-1 rounded-full bg-brand" />
    </span>
  )
  return (
    <span className="flex size-full bg-sidebar">
      <span className="flex w-[66%] flex-col px-2.5 pt-2.5">
        {threads === 'list' ? (
          // Two lines each: the title, then where it runs and its logos.
          <span className="flex flex-col gap-[9px]">
            {['72%', '48%', '64%', '56%'].map((width) => (
              <span key={width} className="flex flex-col gap-1">
                {bar(width, 'opacity-50')}
                <span className="flex items-center">
                  {bar('30%', 'opacity-20')}
                  {logos}
                </span>
              </span>
            ))}
          </span>
        ) : (
          <span className="flex flex-col gap-2.5">
            {[
              ['58%', '40%', '66%'],
              ['50%', '62%'],
            ].map((group, index) => (
              <span key={index} className="flex flex-col gap-[7px]">
                <span className="flex items-center gap-1">
                  <span className="size-1.5 shrink-0 rounded-[2px] bg-foreground/45" />
                  {bar(index ? '34%' : '42%', 'opacity-60')}
                </span>
                {group.map((width) => (
                  <span key={width} className="flex items-center pl-2.5">
                    {bar(width, 'opacity-25')}
                  </span>
                ))}
              </span>
            ))}
          </span>
        )}
      </span>
      {/* The page beside it, running off the tile. */}
      <span className="my-1.5 flex-1 rounded-l-[4px] bg-background shadow-[0_0_0_var(--hairline)_var(--border)]" />
    </span>
  )
}

/** How the sidebar lists threads, each way shown as a little sidebar. */
export function SidebarThreadsPicker() {
  const chosen = useSidebarThreads()
  const options: { value: SidebarThreads; label: string }[] = [
    { value: 'list', label: 'List' },
    { value: 'environments', label: 'By environment' },
  ]
  return (
    <div role="radiogroup" aria-label="Threads" className="grid w-full grid-cols-2 gap-2.5 sm:w-[300px] sm:shrink-0">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={chosen === option.value}
          onClick={() => setSidebarThreads(option.value)}
          className="group text-center"
        >
          <span className={tileClass(chosen === option.value)}>
            <SidebarPreview threads={option.value} />
          </span>
          <span
            className={cx(
              'mt-1.5 block text-[12.5px] font-medium transition-colors',
              chosen === option.value ? 'text-foreground' : 'text-fg-subtle group-hover:text-foreground',
            )}
          >
            {option.label}
          </span>
        </button>
      ))}
    </div>
  )
}

/** Every color theme, each in the mode you're in. */
export function ThemeGallery() {
  const chosen = useColorTheme()
  const { resolvedTheme } = useTheme()
  const dark = resolvedTheme === 'dark'
  return (
    <div role="radiogroup" aria-label="Theme" className="grid grid-cols-2 gap-x-3 gap-y-4 sm:grid-cols-4 md:grid-cols-5">
      {COLOR_THEMES.map((theme) => (
        <button
          key={theme.id}
          type="button"
          role="radio"
          aria-checked={chosen === theme.id}
          onClick={() => setColorTheme(theme.id)}
          className="group text-center"
        >
          <span className={tileClass(chosen === theme.id)}>
            <Preview palette={dark ? theme.dark : theme.light} />
          </span>
          <span
            className={cx(
              'mt-1.5 block text-[12.5px] font-medium transition-colors',
              chosen === theme.id ? 'text-foreground' : 'text-fg-subtle group-hover:text-foreground',
            )}
          >
            {theme.name}
            {theme.darkOnly && !dark && <span className="font-normal text-fg-faint"> · dark only</span>}
          </span>
        </button>
      ))}
    </div>
  )
}
