import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, NavLink, useLocation, useNavigate, useParams } from 'react-router-dom'
import { IconAdd, IconArchive, IconSearch, IconBot, IconChat, IconCheck, IconChevronRight, IconChevronUpDown, IconCompose, IconCrown, IconCube, IconDelete, IconError, IconLayers, IconDesktop, IconMail, IconMoon, IconMore, IconPanelLeftClose, IconPin, IconReload, IconRename, IconSettings, IconSignOut, IconSun, IconSupport, IconUnarchive, IconUnpin } from '@/icons'
import Button, { IconButton } from '@/components/ui/Button'
import { cx } from '@/components/ui/cx'
import Dialog from '@/components/ui/Dialog'
import FeedbackMenu from '@/components/layout/FeedbackMenu'
import PlanDialog from '@/components/billing/PlanDialog'
import { formatPrice, useBilling } from '@/hooks/useBilling'
import Menu, { MenuItem, MenuLabel, MenuSeparator } from '@/components/ui/Menu'
import { SubRow } from '@/components/tasks/NestedMenu'
import { FaDiscord, FaXTwitter } from 'react-icons/fa6'
import { useTheme } from 'next-themes'
import { COLOR_THEMES, setColorTheme, useColorTheme } from '@/lib/colorTheme'
import StatusIcon from '@/components/layout/StatusIcon'
import { ThreadHoverCard, ThreadMetaLine, useThreadMeta } from '@/components/layout/ThreadMeta'
import { openCommandPalette, SearchThreadsButton } from '@/components/layout/CommandPalette'
import { useAuth } from '@/hooks/useAuth'
import { useGetMe } from '@/hooks/useMe'
import { useDeleteTask, useTasks, useUpdateTask, type TaskSummary } from '@/hooks/useTasks'
import { apiErrorMessage } from '@/lib/apiError'
import { useCommands } from '@/lib/shortcuts/dispatcher'
import { useKeys, useShortcutHint } from '@/lib/shortcuts/store'
import Shortcut from '@/components/ui/Shortcut'
import { shortAge } from '@/lib/time'
import { toast } from '@/lib/toast'
import BetaTag from '@/components/shared/BetaTag'
import { ONBOARDING_STEPS, ONBOARDING_STEP_LABELS, useOnboardingSteps } from '@/hooks/useOnboarding'

/** Sidebar rows: a wash on hover, a raised white row when active. */
const rowClass = (active: boolean) =>
  cx(
    'flex h-8 items-center gap-2.5 rounded-[6px] px-2.5 text-[13.5px] font-medium transition-[background-color,box-shadow,color] duration-150 [&>svg]:size-4 [&>svg]:shrink-0',
    active
      ? 'bg-surface text-foreground shadow-card dark:bg-primary [&>svg]:text-foreground'
      : 'text-fg-muted hover:bg-wash hover:text-foreground [&>svg]:text-fg-subtle',
  )
const navClass = ({ isActive }: { isActive: boolean }) => rowClass(isActive)

export default function Sidebar({ onCollapse, onNavigate }: { onCollapse?: () => void; onNavigate?: () => void }) {
  // Threads load a page at a time; pinned and running ones always come back.
  const [shown, setShown] = useState(THREADS_PAGE)
  const tasks = useTasks(false, shown + 1)
  const pinned = (tasks.data ?? []).filter((t) => t.pinned)
  // Running threads sit in the list like any other (their spinner marks them), always shown, newest first.
  const running = (tasks.data ?? []).filter((t) => !t.pinned && t.status === 'RUNNING')
  const others = (tasks.data ?? []).filter((t) => !t.pinned && t.status !== 'RUNNING')
  const rest = [...running, ...others.slice(0, shown)].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
  const hasMore = others.length > shown

  // ⌘⇧[ / ⌘⇧]: the task above or below the open one, as listed here.
  const navigate = useNavigate()
  const location = useLocation()
  const step = (by: 1 | -1) => {
    const order = [...pinned, ...rest]
    if (!order.length) return
    const at = order.findIndex((task) => location.pathname === `/tasks/${task.id}`)
    const next = at === -1 ? (by === 1 ? order[0] : order.at(-1)) : order[(at + by + order.length) % order.length]
    if (next) void navigate(`/tasks/${next.id}`)
  }
  useCommands({ 'task.previous': () => step(-1), 'task.next': () => step(1) })
  const sidebarHint = useShortcutHint('sidebar.toggle')
  const newTaskKey = useKeys('task.new')[0]

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 pr-2 pl-3.5 md:mt-2">
        <Link
          to="/tasks/new"
          onClick={onNavigate}
          className="flex h-8 items-center gap-2 rounded-lg px-0.5 text-[15px] font-semibold tracking-[-0.015em]"
        >
          <img src="/logo-48.webp" srcSet="/logo-48.webp 2x, /logo-72.webp 3x" alt="" width={24} height={24} className="size-6 shrink-0 rounded-sm" />
          Lunal
          <BetaTag />
        </Link>
        <span className="flex-1" />
        {onCollapse && (
          <IconButton label="Hide sidebar" shortcut={sidebarHint} onClick={onCollapse}>
            <IconPanelLeftClose />
          </IconButton>
        )}
      </div>

      <nav className="flex flex-col gap-0.5 px-2 pt-2" onClick={onNavigate}>
        <SearchEverything />
        <NavLink to="/tasks/new" className={navClass}>
          <IconCompose /> New task
          {newTaskKey && <Shortcut keys={newTaskKey} className="ml-auto" />}
        </NavLink>
        <NavLink to="/environments" className={navClass}>
          <IconLayers /> Environments
        </NavLink>
        <NavLink to="/agents" className={navClass}>
          <IconBot /> Agents
        </NavLink>
        <NavLink to="/sandboxes" className={navClass}>
          <IconCube /> Sandboxes
        </NavLink>
      </nav>

      <div
        // Marked once scrolled, so the fade under the sticky headings shows only when there's something above.
        onScroll={(event) => (event.currentTarget.dataset.scrolled = String(event.currentTarget.scrollTop > 0))}
        className="group/list mt-2 min-h-0 flex-1 overflow-y-auto px-2 pb-4 [mask-image:linear-gradient(to_bottom,#000_calc(100%-20px),transparent)]"
        onClick={onNavigate}
      >
        {!tasks.data && tasks.errorUpdateCount > 0 ? (
          // Only with nothing to show: a refresh that fails keeps the threads already there. By the count, not
          // isError, which each retry clears: the note stays put while it tries again.
          <ThreadsError error={tasks.error} retrying={tasks.isFetching} onRetry={() => void tasks.refetch()} />
        ) : tasks.isLoading ? (
          // The heading and its buttons are there at once; only the rows wait.
          <TaskGroup label="Threads" action={<ThreadsActions />} tasks={[]} loading />
        ) : (
          <>
            {pinned.length > 0 && <TaskGroup label="Pinned" tasks={pinned} />}
            <TaskGroup
              label="Threads"
              action={<ThreadsActions />}
              tasks={rest}
              empty={{ title: 'No threads yet', hint: 'Start one with New task' }}
            />
            {hasMore && (
              <button
                type="button"
                onClick={(event) => {
                  event.stopPropagation()
                  setShown((n) => n + THREADS_PAGE)
                }}
                disabled={tasks.isPlaceholderData}
                className="-mt-3 mb-4 flex h-8 w-full items-center rounded-[6px] px-2.5 text-[13px] text-fg-subtle transition-colors hover:bg-wash hover:text-foreground disabled:opacity-60"
              >
                {tasks.isPlaceholderData ? 'Loading…' : 'Show more'}
              </button>
            )}
            <ArchivedGroup />
          </>
        )}
      </div>

      <OnboardingCard onNavigate={onNavigate} />
      <PlanButton />
      <UserRow />
    </div>
  )
}

/** Under the pages: a search field that opens the command palette (it searches everything). */
function SearchEverything() {
  const keys = useKeys('commandPalette.open')[0]
  return (
    <button
      type="button"
      onClick={(event) => {
        // Not a click on the list (which closes the phone drawer): the drawer closes as the palette opens.
        event.stopPropagation()
        openCommandPalette()
      }}
      className="mb-2 flex h-8 items-center gap-2 rounded-[6px] bg-wash px-2.5 text-[13.5px] text-fg-subtle shadow-[inset_0_0_0_var(--hairline)_var(--border)] transition-colors duration-150 hover:bg-wash-strong hover:text-fg-muted"
    >
      <IconSearch className="size-4 shrink-0" />
      <span className="flex-1 text-left">Search</span>
      {keys && <Shortcut keys={keys} />}
    </button>
  )
}

/** The Threads heading's buttons: search threads, and a new task. */
function ThreadsActions() {
  return (
    <span className="-my-1 -mr-1.5 ml-auto flex items-center gap-0.5">
      <SearchThreadsButton />
      <NewTaskButton />
    </span>
  )
}

/** The + on the Threads heading: the new task page. (Its click goes on to the list's, which shuts the phone drawer.) */
function NewTaskButton() {
  const navigate = useNavigate()
  const hint = useShortcutHint('task.new')
  return (
    <IconButton label="New task" shortcut={hint} size="xs" onClick={() => void navigate('/tasks/new')} className="size-6! rounded-[6px]! text-fg-subtle hover:text-foreground">
      <IconAdd className="size-3.5" />
    </IconButton>
  )
}

/** Threads shown at first, and added by each Show more. */
const THREADS_PAGE = 20

/** Title widths of the placeholder rows while threads load, so they don't look like one block. */
const SKELETON_ROWS = [72, 54, 80, 62, 46, 68, 58]

/** A thread row's shape while threads load: the title with its age on the right, and the line under it. */
function TaskRowSkeleton({ width }: { width: number }) {
  return (
    <li className="flex min-h-8 flex-col gap-1.5 px-2.5 py-1.5">
      <span className="flex h-[18px] items-center gap-3">
        <span className="h-2.5 rounded-full bg-wash-strong" style={{ width: `${width}%` }} />
        <span className="ml-auto h-2 w-5 rounded-full bg-wash-strong" />
      </span>
      <span className="flex h-3.5 items-center">
        <span className="h-2 rounded-full bg-wash" style={{ width: `${Math.round(width * 0.55)}%` }} />
      </span>
    </li>
  )
}

function TaskGroup({
  label,
  action,
  tasks,
  empty,
  loading = false,
}: {
  label: string
  action?: ReactNode
  tasks: TaskSummary[]
  /** Shown, with an icon, when the group has no threads. */
  empty?: { title: string; hint?: string }
  /** Placeholder rows under the heading. */
  loading?: boolean
}) {
  return (
    <section className="mb-4">
      <h2 className="sticky top-0 z-10 flex items-center bg-sidebar px-2.5 pt-2 pb-1.5 text-[12.5px] font-semibold text-fg-muted after:pointer-events-none after:absolute after:inset-x-0 after:top-full after:h-6 after:bg-linear-to-b after:from-sidebar after:to-transparent after:opacity-0 after:transition-opacity after:duration-150 after:content-[''] group-data-[scrolled=true]/list:after:opacity-100">
        {label}
        {action}
      </h2>
      {loading ? (
        <ul aria-busy="true" aria-label="Loading threads" className="flex animate-pulse flex-col gap-0.5">
          {SKELETON_ROWS.map((width, index) => (
            <TaskRowSkeleton key={index} width={width} />
          ))}
        </ul>
      ) : tasks.length === 0 ? (
        empty && (
          <div className="flex flex-col items-center gap-2 px-4 pt-6 pb-2 text-center">
            <span className="flex text-fg-subtle">
              <IconChat className="size-5.5" />
            </span>
            <p className="text-[13px] font-medium text-fg-muted">{empty.title}</p>
            {empty.hint && <p className="-mt-1.5 text-[12.5px] text-fg-faint">{empty.hint}</p>}
          </div>
        )
      ) : (
        <ul className="flex flex-col gap-0.5">
          {tasks.map((task) => (
            <TaskRow key={task.id} task={task} />
          ))}
        </ul>
      )}
    </section>
  )
}

/** The threads couldn't load: why, and a refresh button, where "No threads yet" would be. */
function ThreadsError({ error, retrying, onRetry }: { error: unknown; retrying: boolean; onRetry: () => void }) {
  // A retry clears the error: the last one is shown until there's another.
  const [last, setLast] = useState(error)
  if (error && error !== last) setLast(error)
  return (
    <section className="mb-4">
      <h2 className="flex items-center px-2.5 pt-2 pb-1.5 text-[12.5px] font-semibold text-fg-muted">
        Threads
        <ThreadsActions />
      </h2>
      <div role="alert" className="flex flex-col items-center gap-2 px-4 pt-6 pb-2 text-center">
        <span className="flex text-fg-subtle">
          <IconError className="size-5.5" />
        </span>
        <p className="text-[13px] font-medium text-fg-muted">Couldn’t load threads</p>
        <p className="-mt-1.5 text-[12.5px] leading-5 text-balance text-fg-faint">
          {apiErrorMessage(last, 'Couldn’t reach the server. Check your connection.')}
        </p>
        <Button
          size="sm"
          icon={<IconReload />}
          loading={retrying}
          onClick={(event) => {
            // Not a click on the list, which closes the phone drawer.
            event.stopPropagation()
            onRetry()
          }}
          className="mt-1"
        >
          Refresh
        </Button>
      </div>
    </section>
  )
}

function TaskRow({ task }: { task: TaskSummary }) {
  const { taskId } = useParams()
  const navigate = useNavigate()
  const active = taskId === task.id
  const update = useUpdateTask(task.id)
  const remove = useDeleteTask()
  const [menuOpen, setMenuOpen] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const meta = useThreadMeta(task)
  const [hovered, setHovered] = useState<DOMRect | null>(null)
  const hoverTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(hoverTimer.current), [])
  const running = task.status === 'RUNNING'

  const change = async (input: { title?: string; archived?: boolean; pinned?: boolean }, done?: string) => {
    try {
      await update.mutateAsync(input)
      if (done) toast.success(done)
    } catch (error) {
      toast.error("Couldn't update the task", { description: apiErrorMessage(error) })
    }
  }

  const rename = (value: string) => {
    setRenaming(false)
    const title = value.trim()
    if (title && title !== task.title) void change({ title })
  }

  // Optimistic: the row goes at once, and comes back if the server refuses.
  const onDelete = async () => {
    setConfirmDelete(false)
    if (active) navigate('/tasks/new', { replace: true })
    try {
      await remove.mutateAsync(task.id)
      toast.success('Task deleted')
    } catch (error) {
      toast.error("Couldn't delete the task", { description: apiErrorMessage(error) })
    }
  }

  const itemClass = cx(
    'flex items-center gap-2 rounded-[6px] px-2.5 text-[13.5px] transition-colors duration-150',
    // Active shows in the color only: a bolder title would be wider and shift.
    active || menuOpen ? 'bg-wash-strong text-foreground' : 'text-fg-muted group-hover:bg-wash group-hover:text-foreground',
  )

  return (
    <li
      className="group relative"
      // Its details beside it, a moment after the pointer stays on it (not on touch screens, nor while its menu is open or it's renamed).
      onMouseEnter={(event) => {
        const row = event.currentTarget
        clearTimeout(hoverTimer.current)
        if (!window.matchMedia('(hover: hover)').matches) return
        hoverTimer.current = setTimeout(() => setHovered(row.getBoundingClientRect()), 450)
      }}
      onMouseLeave={() => {
        clearTimeout(hoverTimer.current)
        setHovered(null)
      }}
      onMouseDown={() => {
        clearTimeout(hoverTimer.current)
        setHovered(null)
      }}
    >
      {renaming ? (
        <div className={cx(itemClass, 'h-8')}>
          <input
            autoFocus
            defaultValue={task.title}
            aria-label="Task name"
            maxLength={200}
            onFocus={(event) => event.target.select()}
            onBlur={(event) => rename(event.target.value)}
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (event.key === 'Enter') rename(event.currentTarget.value)
              if (event.key === 'Escape') setRenaming(false)
            }}
            className="-mx-1.5 h-6 min-w-0 flex-1 rounded-[6px] bg-surface px-1.5 text-[13.5px] text-foreground shadow-control-focus outline-none focus-visible:outline-none"
          />
        </div>
      ) : (
        <Link to={`/tasks/${task.id}`} className={cx(itemClass, 'min-h-8 flex-col items-stretch gap-0 py-1.5')}>
          {/* The title (room on the right for the age); a spinner before it while it runs. */}
          <span className="flex min-w-0 items-center gap-2 pr-8 leading-[18px]">
            {running && <StatusIcon status={task.status} />}
            <span className="truncate">{task.title}</span>
          </span>
          {/* Below: where it runs on the left; its sandbox and agents at the far right. */}
          <ThreadMetaLine meta={meta} className="-mt-0.5" />
        </Link>
      )}

      {!renaming && (
        <>
          {/* The age makes way for the options button on hover. */}
          <span
            className={cx(
              // On the title's line.
              'pointer-events-none absolute top-1.5 right-2.5 flex h-[18px] items-center text-[12px] text-fg-faint tabular-nums transition-opacity duration-150',
              'group-focus-within:opacity-0 group-hover:opacity-0 touch:opacity-0',
              menuOpen && 'opacity-0',
            )}
          >
            {task.pinned ? <IconPin className="size-3.5" /> : shortAge(task.updatedAt)}
          </span>
          <Menu
            className="absolute top-1 right-1 flex"
            align="start"
            width="w-48"
            onOpenChange={setMenuOpen}
            trigger={(props) => (
              <IconButton
                label="Task options"
                size="xs"
                {...props}
                className={cx(
                  'size-6! rounded-[6px]! opacity-0 transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100 touch:opacity-100',
                  menuOpen && 'opacity-100',
                )}
              >
                <IconMore className="size-4" />
              </IconButton>
            )}
          >
            <MenuItem icon={<IconRename />} onSelect={() => setRenaming(true)}>
              Rename
            </MenuItem>
            <MenuItem icon={task.pinned ? <IconUnpin /> : <IconPin />} onSelect={() => void change({ pinned: !task.pinned })}>
              {task.pinned ? 'Unpin' : 'Pin'}
            </MenuItem>
            <MenuItem
              icon={task.archived ? <IconUnarchive /> : <IconArchive />}
              onSelect={() => void change({ archived: !task.archived }, task.archived ? 'Task restored' : 'Task archived')}
            >
              {task.archived ? 'Unarchive' : 'Archive'}
            </MenuItem>
            <MenuSeparator />
            <MenuItem icon={<IconDelete />} onSelect={() => setConfirmDelete(true)} disabled={running} danger>
              Delete
            </MenuItem>
          </Menu>
        </>
      )}

      {hovered && !menuOpen && !renaming && <ThreadHoverCard task={task} meta={meta} anchor={hovered} />}
      <Dialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        width="sm"
        title="Delete this task?"
        description={
          <>
            <span className="font-medium text-foreground">{task.title}</span> and its sandbox are deleted. Changes that weren't pushed are
            lost.
          </>
        }
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(false)}>
              Cancel
            </Button>
            <Button variant="destructive" size="sm" icon={<IconDelete />} onClick={onDelete}>
              Delete
            </Button>
          </>
        }
      />
    </li>
  )
}

function ArchivedGroup() {
  const [open, setOpen] = useState(false)
  const archived = useTasks(true)
  const count = archived.data?.length ?? 0
  if (count === 0) return null
  return (
    <section>
      <button
        type="button"
        onClick={(event) => {
          // Keep the mobile drawer open while expanding.
          event.stopPropagation()
          setOpen((value) => !value)
        }}
        aria-expanded={open}
        className="flex h-7 w-full items-center gap-1.5 rounded-[6px] px-2.5 text-[12px] font-medium text-fg-subtle transition-colors hover:bg-wash hover:text-foreground"
      >
        <IconArchive className="size-3.5" /> Archived
        <span className="text-fg-faint tabular-nums">{count}</span>
        <span className="flex-1" />
        <IconChevronRight className={cx('size-3.5 transition-transform duration-200 ease-soft', open && 'rotate-90')} />
      </button>
      {open && (
        <ul className="mt-0.5 flex flex-col gap-0.5">
          {archived.data!.map((task) => (
            <TaskRow key={task.id} task={task} />
          ))}
        </ul>
      )}
    </section>
  )
}

/** Without the Self-host plan: a button above the account row that opens the plan. */
/** Onboarding not finished: how far along it is, and a way back into it. Hidden while it's open. */
function OnboardingCard({ onNavigate }: { onNavigate?: () => void }) {
  const { data: me } = useGetMe()
  const location = useLocation()
  const steps = useOnboardingSteps(me)
  if (!me || me.onboardedAt || steps.loading || location.pathname === '/onboarding') return null
  return (
    <Link
      to="/onboarding"
      onClick={onNavigate}
      className="mx-2 mb-1.5 block rounded-[10px] bg-surface p-3 shadow-card transition-shadow hover:shadow-card-hover"
    >
      <span className="flex items-center justify-between gap-2">
        <span className="text-[13px] font-medium">Finish onboarding</span>
        <span className="text-[12px] text-fg-subtle tabular-nums">
          {steps.count} of {steps.total}
        </span>
      </span>
      {/* Each step, a check once it's done. */}
      <span className="mt-2.5 flex flex-col gap-2">
        {ONBOARDING_STEPS.map((id) => (
          <span key={id} className="flex items-center gap-2 text-[12.5px]">
            {steps.done[id] ? (
              <span className="grid size-4 shrink-0 place-items-center rounded-full bg-success-soft text-success">
                <IconCheck className="size-2.5" />
              </span>
            ) : (
              <span className="size-4 shrink-0 rounded-full shadow-[inset_0_0_0_1.5px_var(--border-strong)]" />
            )}
            <span className={cx('truncate', steps.done[id] ? 'text-fg-subtle' : id === steps.next ? 'font-medium' : 'text-fg-muted')}>
              {ONBOARDING_STEP_LABELS[id]}
            </span>
          </span>
        ))}
      </span>
    </Link>
  )
}

function PlanButton() {
  const billing = useBilling()
  const [open, setOpen] = useState(false)
  const data = billing.data
  if (!data?.enabled || data.licensed) return null
  const price = formatPrice(data.price)
  const was = data.price && data.originalPrice > data.price.amount ? formatPrice({ amount: data.originalPrice, currency: data.price.currency }) : null
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="mx-2 mb-1.5 flex h-8 items-center justify-between gap-2 rounded-[6px] bg-brand px-2.5 text-[12.5px] font-medium text-on-brand transition-[filter] hover:brightness-105"
      >
        <span className="flex items-center gap-1.5">
          <IconCrown className="size-3.5" />
          Get Self-host
        </span>
        {price && (
          <span className="tabular-nums">
            {was && <span className="mr-1.5 line-through opacity-55">{was}</span>}
            {price}
          </span>
        )}
      </button>
      <PlanDialog open={open} onClose={() => setOpen(false)} />
    </>
  )
}

const SUPPORT_EMAIL = 'therinkit@gmail.com'
const SUPPORT_X = 'https://x.com/damngruz'
const SUPPORT_DISCORD = 'https://discord.gg/3jJSy3HWX9'

const MODES = [
  { id: 'light', label: 'Light', icon: <IconSun /> },
  { id: 'dark', label: 'Dark', icon: <IconMoon /> },
  { id: 'system', label: 'System', icon: <IconDesktop /> },
]

/** A theme's dot: its background and accent, split on the diagonal. */
const ThemeSwatch = ({ theme }: { theme: (typeof COLOR_THEMES)[number] }) => (
  <span
    className="size-3.5 rounded-full shadow-[inset_0_0_0_1px_var(--border-strong)]"
    style={{ background: `linear-gradient(135deg, ${theme.dark.background} 50%, ${theme.dark.accent} 50%)` }}
  />
)

export function UserRow() {
  const { data: user } = useGetMe()
  const { logout } = useAuth()
  const navigate = useNavigate()
  const { theme: mode, setTheme: setMode } = useTheme()
  const colorTheme = useColorTheme()
  const [sub, setSub] = useState<string | null>(null)
  const [appearanceSub, setAppearanceSub] = useState<'mode' | 'theme' | null>(null)
  if (!user) return null
  const currentMode = MODES.find((m) => m.id === (mode ?? 'system')) ?? MODES[2]!
  const currentTheme = COLOR_THEMES.find((t) => t.id === colorTheme) ?? COLOR_THEMES[0]!
  const name = [user.firstName, user.lastName].filter(Boolean).join(' ') || user.email

  return (
    <div className="flex items-center gap-1 p-2">
      <Menu
        side="top"
        align="start"
        width="w-60"
        className="min-w-0 flex-1"
        onOpenChange={(open) => {
          if (open) return
          setSub(null)
          setAppearanceSub(null)
        }}
        trigger={(props) => (
          <button
            type="button"
            {...props}
            className="flex h-10 w-full items-center gap-2.5 rounded-[6px] px-1.5 text-left transition-colors hover:bg-wash aria-expanded:bg-wash"
          >
            {user.imageUrl ? (
              <img src={user.imageUrl} alt="" className="size-7 shrink-0 rounded-[6px] shadow-control" />
            ) : (
              <span className="flex size-7 shrink-0 items-center justify-center rounded-[6px] bg-muted text-[12px] font-medium">
                {name[0]?.toUpperCase()}
              </span>
            )}
            <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium">{name}</span>
            <IconChevronUpDown className="size-3.5 shrink-0 text-fg-subtle" />
          </button>
        )}
      >
        <MenuLabel>
          <span className="block truncate">{user.email}</span>
        </MenuLabel>
        <MenuItem icon={<IconSettings />} onSelect={() => navigate('/settings')}>
          Settings
        </MenuItem>
        <div onMouseLeave={() => setSub(null)}>
          <SubRow
            label="Appearance"
            icon={<IconSun />}
            scrolls={false}
            open={sub === 'appearance'}
            onOpen={() => setSub('appearance')}
            onClose={() => {
              setSub(null)
              setAppearanceSub(null)
            }}
          >
            <div onMouseLeave={() => setAppearanceSub(null)}>
              <SubRow
                label="Mode"
                icon={currentMode.icon}
                value={currentMode.label}
                width="w-40"
                open={appearanceSub === 'mode'}
                onOpen={() => setAppearanceSub('mode')}
                onClose={() => setAppearanceSub(null)}
              >
                {MODES.map((m) => (
                  <MenuItem
                    key={m.id}
                    icon={m.icon}
                    keepOpen
                    onSelect={() => setMode(m.id)}
                    hint={currentMode.id === m.id && <IconCheck className="size-3.5 text-foreground" />}
                  >
                    {m.label}
                  </MenuItem>
                ))}
              </SubRow>
              <SubRow
                label="Theme"
                icon={<ThemeSwatch theme={currentTheme} />}
                value={currentTheme.name}
                open={appearanceSub === 'theme'}
                onOpen={() => setAppearanceSub('theme')}
                onClose={() => setAppearanceSub(null)}
              >
                {COLOR_THEMES.map((t) => (
                  <MenuItem
                    key={t.id}
                    keepOpen
                    icon={<ThemeSwatch theme={t} />}
                    onSelect={() => setColorTheme(t.id)}
                    hint={colorTheme === t.id && <IconCheck className="size-3.5 text-foreground" />}
                  >
                    {t.name}
                  </MenuItem>
                ))}
              </SubRow>
            </div>
          </SubRow>
          <SubRow
            label="Support"
            icon={<IconSupport />}
            open={sub === 'support'}
            onOpen={() => setSub('support')}
            onClose={() => setSub(null)}
          >
            <MenuItem icon={<IconMail />} onSelect={() => (window.location.href = `mailto:${SUPPORT_EMAIL}`)}>
              {SUPPORT_EMAIL}
            </MenuItem>
            <MenuItem icon={<FaXTwitter className="size-3.5" />} onSelect={() => window.open(SUPPORT_X, '_blank', 'noopener')}>
              @damngruz
            </MenuItem>
            <MenuItem icon={<FaDiscord className="size-3.5" />} onSelect={() => window.open(SUPPORT_DISCORD, '_blank', 'noopener')}>
              Discord
            </MenuItem>
          </SubRow>
        </div>
        <MenuSeparator />
        <MenuItem icon={<IconSignOut />} onSelect={logout} danger>
          Sign out
        </MenuItem>
      </Menu>
      <FeedbackMenu />
    </div>
  )
}
