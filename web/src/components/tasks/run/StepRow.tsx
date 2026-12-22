import { createElement, memo, useState } from 'react'
import type { FileChange, Step } from '@lunal/shared'
import { IconBot, IconChevronRight, IconClick, IconClose, IconConsole, IconFileEdit, IconFileSearch, IconFileText, IconGlobe, IconSearch, IconWrench, type IconComponent } from '@/icons'
import { cx } from '@/components/ui/cx'
import Spinner from '@/components/ui/Spinner'
import { duration } from '@/lib/time'

type WorkStep = Exclude<Step, { kind: 'reply' | 'thought' | 'todo' | 'steer' }>

const base = (path: string) => path.split('/').filter(Boolean).at(-1) ?? path

const CHANGE_VERB: Record<FileChange['op'], [string, string]> = {
  create: ['Creating', 'Created'],
  modify: ['Editing', 'Edited'],
  delete: ['Deleting', 'Deleted'],
  move: ['Moving', 'Moved'],
}

/** Lunal's own tools (the daemon's agents/lunal-tools.ts), said as what they do: [while it runs, after, on what]. Null for any other tool. */
const lunalTool = (step: Extract<WorkStep, { kind: 'tool' }>): [string, string, string] | null => {
  const input = (typeof step.input === 'object' && step.input !== null ? step.input : {}) as Record<string, unknown>
  const text = (key: string) => (input[key] === undefined ? '' : String(input[key]))
  const at = `${text('x')}, ${text('y')}`
  switch (`${step.source}.${step.name}`) {
    case 'terminal.list':
      return ['Checking your terminals', 'Checked your terminals', '']
    case 'terminal.read':
      return ['Reading your terminal', 'Read your terminal', '']
    case 'terminal.type':
      return ['Typing in your terminal', 'Typed in your terminal', text('text')]
    case 'terminal.press_key':
      return ['Pressing in your terminal', 'Pressed in your terminal', text('key')]
    case 'preview.link':
      return ['Getting a public link', 'Got a public link', `port ${text('port')}`]
    case 'desktop.start':
      return ['Starting the desktop', 'Started the desktop', '']
    case 'desktop.screenshot':
      return ['Looking at the desktop', 'Looked at the desktop', '']
    case 'desktop.open_url':
      return ['Opening on the desktop', 'Opened on the desktop', text('url')]
    case 'desktop.click':
      return ['Clicking on the desktop', 'Clicked on the desktop', at]
    case 'desktop.drag':
      return ['Dragging on the desktop', 'Dragged on the desktop', `${at} → ${text('to_x')}, ${text('to_y')}`]
    case 'desktop.scroll':
      return ['Scrolling the desktop', 'Scrolled the desktop', Number(input.notches) < 0 ? 'up' : 'down']
    case 'desktop.type':
      return ['Typing on the desktop', 'Typed on the desktop', text('text')]
    case 'desktop.press_key':
      return ['Pressing on the desktop', 'Pressed on the desktop', text('keys')]
    default:
      return null
  }
}

/** What a step did, as a verb (present while it runs, past after) and what it did it to. */
const describe = (step: WorkStep, running: boolean): { verb: string; subject: string; icon: IconComponent } => {
  const tense = (now: string, past: string) => (running ? now : past)
  switch (step.kind) {
    case 'shell':
      return { verb: tense('Running', 'Ran'), subject: step.command, icon: IconConsole }
    case 'edit': {
      const ops = new Set(step.changes.map((change) => change.op))
      const [now, past] = ops.size === 1 ? CHANGE_VERB[[...ops][0]!] : CHANGE_VERB.modify
      const names = step.changes.map((change) => base(change.path))
      return { verb: tense(now, past), subject: names.length > 2 ? `${names.slice(0, 2).join(', ')} +${names.length - 2}` : names.join(', '), icon: IconFileEdit }
    }
    case 'read':
      return { verb: tense('Reading', 'Read'), subject: step.paths.map(base).join(', '), icon: IconFileText }
    case 'find':
      return step.scope === 'web'
        ? { verb: tense('Searching the web', 'Searched the web'), subject: step.query, icon: IconGlobe }
        : { verb: tense(step.scope === 'files' ? 'Finding files' : 'Searching', step.scope === 'files' ? 'Found files' : 'Searched'), subject: step.query, icon: step.scope === 'files' ? IconFileSearch : IconSearch }
    case 'fetch':
      return { verb: tense('Fetching', 'Fetched'), subject: step.url, icon: IconGlobe }
    case 'delegate':
      return { verb: tense('Delegating', 'Delegated'), subject: step.task, icon: IconBot }
    case 'tool': {
      const desktop = step.source === 'desktop' || step.source === 'computer'
      const ours = lunalTool(step)
      if (ours) return { verb: tense(ours[0], ours[1]), subject: ours[2], icon: desktop ? IconClick : step.source === 'preview' ? IconGlobe : IconConsole }
      return { verb: step.name.replace(/_/g, ' '), subject: step.source ?? '', icon: desktop ? IconClick : IconWrench }
    }
  }
}

/** Diff lines, colored. Long diffs show their start. */
function DiffText({ diff }: { diff: string }) {
  const lines = diff.split('\n')
  const shown = lines.slice(0, 400)
  return (
    <pre className="overflow-x-auto py-1.5 font-mono text-[11.5px] leading-[18px]">
      {shown.map((line, index) => (
        <div
          key={index}
          className={cx(
            'px-3 whitespace-pre',
            line.startsWith('+') && !line.startsWith('+++') && 'bg-success-soft text-success',
            line.startsWith('-') && !line.startsWith('---') && 'bg-danger-soft text-danger',
            line.startsWith('@@') && 'text-fg-faint',
          )}
        >
          {line || ' '}
        </div>
      ))}
      {lines.length > shown.length && <div className="px-3 text-fg-faint">… {lines.length - shown.length} more lines</div>}
    </pre>
  )
}

const OutputText = ({ text }: { text: string }) => (
  <pre className="max-h-72 overflow-auto px-3 py-2 font-mono text-[11.5px] leading-[18px] whitespace-pre-wrap break-words text-fg-muted">{text}</pre>
)

const json = (value: unknown) => {
  try {
    return JSON.stringify(value, null, 2).slice(0, 4000)
  } catch {
    return ''
  }
}

/** What opens under a step: its output, diff or input. Null when there's nothing more to see. */
const details = (step: WorkStep) => {
  switch (step.kind) {
    case 'shell':
      return step.output ? <OutputText text={step.output} /> : null
    case 'edit': {
      const diffs = step.changes.filter((change) => change.diff)
      if (!diffs.length && step.changes.length < 2) return null
      return (
        <div className="divide-y divide-border">
          {step.changes.map((change) => (
            <div key={`${change.op}:${change.path}`}>
              <div className="truncate px-3 py-1.5 font-mono text-[11.5px] text-fg-muted" title={change.path}>
                {change.from ? `${change.from} → ${change.path}` : change.path}
              </div>
              {change.diff && <DiffText diff={change.diff} />}
            </div>
          ))}
        </div>
      )
    }
    case 'read':
      return step.paths.length > 1 ? <OutputText text={step.paths.join('\n')} /> : null
    case 'delegate':
      return <OutputText text={[step.task, step.output].filter(Boolean).join('\n\n')} />
    case 'tool': {
      const input = step.input === undefined ? '' : json(step.input)
      const text = [input, step.output].filter((part) => part && part !== '{}').join('\n\n')
      return text ? <OutputText text={text} /> : null
    }
    default:
      return null
  }
}

/**
 * One thing the agent did: a command, an edit, a search… Rows only re-render
 * when their own step changes, so a long run stays cheap as it grows.
 */
export const StepRow = memo(function StepRow({ step, waiting }: { step: WorkStep; waiting: boolean }) {
  const [open, setOpen] = useState(false)
  const running = step.state === 'running'
  const { verb, subject, icon } = describe(step, running)
  const more = open ? details(step) : null
  const expandable = step.kind === 'shell' ? !!step.output : step.kind === 'edit' ? step.changes.some((change) => change.diff) || step.changes.length > 1 : step.kind === 'delegate' || step.kind === 'tool' || (step.kind === 'read' && step.paths.length > 1)
  const exitCode = step.kind === 'shell' ? step.exitCode : undefined

  return (
    <li className="min-w-0">
      <button
        type="button"
        disabled={!expandable}
        onClick={() => setOpen((value) => !value)}
        aria-expanded={expandable ? open : undefined}
        className="group/step flex h-8 w-full min-w-0 items-center gap-2 px-2.5 text-left transition-colors enabled:hover:bg-surface-hover"
      >
        <span className="flex size-4 shrink-0 items-center justify-center text-fg-subtle">{createElement(icon, { className: 'size-3.5' })}</span>
        <span className="shimmer shrink-0 text-[12.5px] font-medium text-fg-muted first-letter:uppercase" data-active={running || undefined} data-text={verb}>
          {verb}
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-fg-subtle" title={subject}>
          {subject}
        </span>
        {step.kind === 'find' && step.hits !== undefined && <span className="shrink-0 text-[11.5px] text-fg-faint tabular-nums">{step.hits} hits</span>}
        {exitCode !== undefined && exitCode !== 0 && <span className="shrink-0 font-mono text-[11.5px] text-danger">exit {exitCode}</span>}
        {waiting ? (
          <span className="shrink-0 text-[11.5px] font-medium text-warning">Waiting for you</span>
        ) : running ? (
          <Spinner className="size-3 shrink-0 text-fg-subtle" label="Running" />
        ) : step.state === 'refused' ? (
          <span className="shrink-0 text-[11.5px] text-fg-faint">Denied</span>
        ) : step.state === 'failed' ? (
          <IconClose className="size-3.5 shrink-0 text-danger" title={step.error || 'Failed'} />
        ) : step.endedAt && step.endedAt - step.startedAt >= 2000 ? (
          <span className="shrink-0 text-[11.5px] text-fg-faint tabular-nums">{duration(step.endedAt - step.startedAt)}</span>
        ) : null}
        {expandable && <IconChevronRight className={cx('size-3 shrink-0 text-fg-faint transition-transform duration-150', open && 'rotate-90')} />}
      </button>
      {more && <div className="border-t border-border bg-tray/60">{more}</div>}
      {step.state === 'failed' && step.error && open && <p className="px-3 py-1.5 text-[12px] text-danger">{step.error}</p>}
    </li>
  )
})

export type { WorkStep }
