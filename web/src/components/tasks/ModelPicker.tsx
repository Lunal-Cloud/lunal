import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { motion, useReducedMotion } from 'framer-motion'
import { IconCheck, IconSearch } from '@/icons'
import { effortLabel } from '@/components/tasks/options'
import { effortChoices, type AgentInfo } from '@/hooks/useProviders'
import { useAnchoredPanel, useDismissOutside } from '@/components/tasks/anchoredPanel'

export interface ModelPickerOptions {
  agent?: AgentInfo
  model: string
  effort: string
  modelsListed: boolean
  /** The account's models are being found right now: they'll fill in shortly. */
  modelsDiscovering?: boolean
  onSelect: (selection: { model?: string; effort?: string }) => void
}

/**
 * `/model`: the models, with the effort levels beside them when the agent has
 * any. `/effort`: only the effort levels, closing on a pick.
 */
export default function ModelPicker({ options, mode, anchorRef, onClose }: {
  options: ModelPickerOptions
  mode: 'model' | 'effort'
  anchorRef: RefObject<HTMLFormElement | null>
  onClose: (restoreFocus: boolean) => void
}) {
  const [search, setSearch] = useState('')
  const [active, setActive] = useState<string | null>(null)
  const [focusedModel, setFocusedModel] = useState<string | null>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const modelListRef = useRef<HTMLDivElement>(null)
  const effortListRef = useRef<HTMLDivElement>(null)
  const selectedRef = useRef<HTMLButtonElement>(null)
  const focusEffort = useRef(false)
  const titleId = useId()
  const effortTitleId = useId()
  const highlightId = useId()
  const reduceMotion = useReducedMotion()
  const { agent, model, effort, modelsListed, modelsDiscovering, onSelect } = options
  const models = agent?.models ?? []
  const selected = (models.find((choice) => choice.id === model) ?? models[0])?.id
  const { efforts, defaultEffort, modelDefault } = effortChoices(agent, selected ?? '')
  const selectedEffort = efforts.includes(effort) ? effort : defaultEffort
  const showModels = mode === 'model'
  const showEfforts = mode === 'effort' || efforts.length > 0
  const twoColumns = showModels && showEfforts
  const searchable = showModels && models.length > 8
  const query = search.trim().toLowerCase()
  const shown = models.filter((choice) => choice.label.toLowerCase().includes(query) || choice.id.toLowerCase().includes(query))
  const tabStop = shown.find((choice) => choice.id === (focusedModel ?? selected)) ?? shown[0]

  // Sized to its lists, not the task box: a wide one left the models' column mostly empty.
  useAnchoredPanel(panelRef, anchorRef, twoColumns ? 400 : 280)

  useLayoutEffect(() => {
    if (focusEffort.current) {
      focusEffort.current = false
      effortListRef.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus()
      return
    }
    const panel = panelRef.current
    if (!panel || (panel.contains(document.activeElement) && document.activeElement !== panel)) return
    const current = showModels
      ? selectedRef.current
      : effortListRef.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')
    ;(current ?? panel).focus({ preventScroll: true })
    current?.scrollIntoView({ block: 'nearest' })
  }, [selected])

  const chooseModel = (id: string) => {
    // Without effort levels beside it, a pick is all there is to do.
    if (!showEfforts) {
      if (id !== selected) onSelect({ model: id })
      onClose(true)
      return
    }
    if (id === selected) {
      effortListRef.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus()
      return
    }
    focusEffort.current = true
    onSelect({ model: id })
  }
  const chooseEffort = (level: string) => {
    onSelect({ effort: level })
    if (!showModels) onClose(true)
  }

  useDismissOutside(panelRef, onClose)

  const navigate = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return
    const inSearch = event.target instanceof HTMLInputElement
    const target = event.target as HTMLElement
    const inModels = modelListRef.current?.contains(target)
    const inEfforts = effortListRef.current?.contains(target)
    const tabStops = [...event.currentTarget.querySelectorAll<HTMLElement>('input, button:not([tabindex="-1"]):not(:disabled)')]
    const tabOut = event.key === 'Tab' && target === (event.shiftKey ? tabStops[0] : tabStops.at(-1))
    if (event.key === 'Escape' || tabOut) {
      event.preventDefault()
      event.stopPropagation()
      onClose(true)
      return
    }
    if ((inModels && event.key === 'ArrowRight') || (inEfforts && event.key === 'ArrowLeft')) {
      const group = inModels ? effortListRef.current : modelListRef.current
      const row = group?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]') ?? group?.querySelector('button')
      if (row) {
        event.preventDefault()
        row.focus()
      }
      return
    }
    const arrow = event.key === 'ArrowDown' || event.key === 'ArrowUp'
    const end = event.key === 'Home' || event.key === 'End'
    if (!arrow && !(end && (inModels || inEfforts))) return
    const group = inEfforts ? effortListRef.current : inModels || inSearch ? modelListRef.current : null
    const rows = [...(group?.querySelectorAll<HTMLButtonElement>('button') ?? [])]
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
      className="@container fixed z-50 flex min-h-0 flex-col rounded-[14px] bg-surface p-[5px] shadow-popover outline-none"
    >
      <h2 id={titleId} className="sr-only">{twoColumns ? 'Model and effort' : showModels ? 'Model' : 'Effort'}</h2>
      {searchable && (
        <label className="field field-sm mb-[5px] flex shrink-0 items-center gap-2 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-solid has-[:focus-visible]:outline-focus">
          <IconSearch className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
          <input
            className="h-full min-w-0 flex-1 bg-transparent outline-none placeholder:text-fg-subtle focus-visible:outline-none touch:text-base"
            aria-label="Search models"
            placeholder="Search models…"
            spellCheck={false}
            value={search}
            onChange={(event) => {
              setSearch(event.currentTarget.value)
              setActive(null)
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing && shown[0]) {
                chooseModel(shown[0].id)
              }
            }}
          />
        </label>
      )}
      <div className={`-mx-[5px] -mb-[5px] min-h-0 ${searchable ? '' : '-mt-[5px]'} overflow-y-auto overscroll-contain ${twoColumns ? '@min-[380px]:grid @min-[380px]:grid-cols-[minmax(0,1fr)_160px] @min-[380px]:overflow-hidden' : ''}`}>
        {showModels && (
        <div ref={modelListRef} role="group" aria-label="Models" className="max-h-52 min-h-0 space-y-0.5 overflow-y-auto overscroll-contain p-[5px] @min-[380px]:max-h-none" onMouseLeave={() => setActive(null)}>
          <h3 className="px-2.5 py-1 text-xs font-medium text-fg-subtle">Model</h3>
          {shown.map((choice) => (
            <button
              key={choice.id}
              ref={choice.id === selected ? selectedRef : undefined}
              type="button"
              tabIndex={choice.id === tabStop?.id ? 0 : -1}
              aria-pressed={choice.id === selected}
              onClick={() => chooseModel(choice.id)}
              onMouseEnter={() => setActive(choice.id)}
              onFocus={() => {
                setActive(choice.id)
                setFocusedModel(choice.id)
              }}
              onBlur={() => setActive(null)}
              className="relative flex h-[34px] w-full select-none items-center gap-2.5 rounded-lg px-2.5 text-left text-[13.5px] font-medium text-text outline-none touch:h-10"
            >
              {(active ?? selected) === choice.id && (
                <motion.span
                  aria-hidden
                  layoutId={reduceMotion ? undefined : highlightId}
                  className="pointer-events-none absolute inset-0 rounded-lg bg-wash"
                  transition={{ type: 'spring', stiffness: 700, damping: 45, mass: 0.6 }}
                />
              )}
              <span className="relative min-w-0 flex-1 truncate" title={choice.label}>{choice.label}</span>
              {choice.id === selected && <IconCheck className="relative size-3.5 shrink-0 text-foreground" aria-hidden />}
            </button>
          ))}
          {!shown.length && (
            <p className="px-2.5 py-2 text-sm text-fg-muted">
              {query
                ? 'No matching models.'
                : !agent
                  ? 'Connect an agent to choose a model.'
                  : modelsDiscovering
                    ? 'Finding the models this account can use…'
                    : !modelsListed
                      ? 'Models will appear when available for this account.'
                      : 'No models available.'}
            </p>
          )}
          {!modelsListed && !query && shown.length > 0 && (
            <p className="flex h-[34px] select-none items-center px-2.5 text-[13px] text-fg-faint touch:h-10">
              {modelsDiscovering ? 'Finding more for this account…' : 'More after its first task'}
            </p>
          )}
        </div>
        )}
        {showEfforts && (
        <div ref={effortListRef} role="group" aria-labelledby={effortTitleId} className={`min-h-0 space-y-0.5 overflow-y-auto p-[5px] ${twoColumns ? 'border-t border-border @min-[380px]:border-t-0 @min-[380px]:border-l' : ''}`}>
          <h3 id={effortTitleId} className="px-2.5 py-1 text-xs font-medium text-fg-subtle">Effort</h3>
          {efforts.map((level) => (
            <button
              key={level}
              type="button"
              aria-pressed={level === selectedEffort}
              onClick={() => chooseEffort(level)}
              className="flex h-[34px] w-full select-none items-center justify-between gap-1.5 rounded-lg px-2.5 text-left text-[13.5px] font-medium text-text outline-none hover:bg-wash focus-visible:bg-wash aria-pressed:bg-wash touch:h-10"
            >
              <span>{effortLabel(level)}{level === modelDefault && <span className="ml-1 text-fg-subtle">(Default)</span>}</span>
              {level === selectedEffort && <IconCheck className="size-3.5 shrink-0 text-foreground" aria-hidden />}
            </button>
          ))}
          {!efforts.length && <p className="px-2.5 py-2 text-sm text-fg-muted">This model has no effort levels.</p>}
        </div>
        )}
      </div>
    </motion.div>,
    document.body,
  )
}
