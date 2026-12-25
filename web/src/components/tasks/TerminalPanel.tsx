import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { WebglAddon } from '@xterm/addon-webgl'
import { Terminal, type ITheme } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { useTheme } from 'next-themes'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { FLOW_ACK_BYTES } from '@lunal/shared'
import { IconAdd, IconClose } from '@/icons'
import { useOpenInBrowser } from '@/components/tasks/openInBrowser'
import Button from '@/components/ui/Button'
import Spinner from '@/components/ui/Spinner'
import api from '@/lib/api'
import { getAuthToken } from '@/lib/authToken'
import { isLocalUrl } from '@/lib/localAddress'
import { LocalEcho } from '@/lib/localEcho'
import { cleanLayout, type SavedTerminals } from '@/lib/taskLayout'
import { redrawWithFont } from '@/lib/terminalFont'
import { shortcutFor } from '@/lib/terminalKeys'

/** `elsewhere`: another window took the shell; one shows it at a time. */
type Status = { state: 'connecting' } | { state: 'ready' } | { state: 'elsewhere' }

/** Most tabs in one task. (The server allows ten running terminals per user, across tasks.) */
const MAX_TABS = 5

/** The longest wait between tries to reconnect (the shell keeps running on the server). */
const MAX_RETRY_WAIT_MS = 10_000
/** How long taking the shell straight from the daemon may take before it stays on core's path. */
const SWITCH_TIMEOUT_MS = 8_000

/**
 * Someone clicked or typed on the page this recently: a reconnect may bring
 * back a sandbox Lunal saved and removed while idle. Without it, a terminal
 * left open would wake the sandbox again every time it's put to sleep.
 */
const ACTIVE_MS = 2 * 60_000
let lastActivity = Date.now()
/** Sessions waiting to reconnect, tried again the moment someone's back. */
const onActivity = new Set<() => void>()
if (typeof window !== 'undefined') {
  for (const type of ['pointerdown', 'keydown'] as const) {
    window.addEventListener(
      type,
      () => {
        const wasAway = Date.now() - lastActivity > ACTIVE_MS
        lastActivity = Date.now()
        if (wasAway) for (const retry of [...onActivity]) retry()
      },
      { capture: true, passive: true },
    )
  }
}

/** Terminals whose tab was closed on purpose: their shells are killed, not just detached. */
const killed = new Set<string>()

type Tab = {
  id: number
  /** The shell's name on the server. It keeps running when this page is left, and the tab reattaches to it. */
  sid: string
  /** Shown as "Terminal N": the lowest number not in use. */
  number: number
  /** Bumped to restart the shell. */
  attempt: number
  status: Status
  /** What the shell says it's doing (the folder, the running command, an app's own title), like a real terminal's tab. */
  title?: string
}

const THEMES: Record<'light' | 'dark', ITheme> = {
  dark: {
    background: '#111113',
    foreground: '#e4e4e7',
    cursor: '#ededed',
    cursorAccent: '#111113',
    selectionBackground: '#3a3a40',
  },
  light: {
    background: '#ffffff',
    foreground: '#171717',
    cursor: '#171717',
    cursorAccent: '#ffffff',
    selectionBackground: '#e6e6e8',
    // Default ANSI white/bright-white vanish on a white background.
    white: '#71717a',
    brightWhite: '#52525b',
    yellow: '#a16207',
    brightYellow: '#ca8a04',
  },
}

/** Where a task's tabs were kept before they were saved with the task. */
const oldStorageKey = (taskId: string) => `terminal-tabs:${taskId}`
const readOldTabs = (taskId: string): SavedTerminals | null => {
  try {
    const saved = JSON.parse(localStorage.getItem(oldStorageKey(taskId)) ?? 'null') as unknown
    return cleanLayout({ terminals: saved })?.terminals ?? null
  } catch {
    return null
  }
}

/** The tabs this task had last time (their shells may still be running), or a fresh one. */
const loadTabs = (taskId: string, saved: SavedTerminals | null): { tabs: Tab[]; activeId: number } => {
  const last = saved ?? readOldTabs(taskId)
  if (last) {
    const tabs = last.tabs.slice(0, MAX_TABS).map((tab): Tab => ({ ...tab, attempt: 0, status: { state: 'connecting' } }))
    return { tabs, activeId: tabs.some((tab) => tab.id === last.activeId) ? last.activeId : tabs[0]!.id }
  }
  return { tabs: [{ id: 1, sid: crypto.randomUUID(), number: 1, attempt: 0, status: { state: 'connecting' } }], activeId: 1 }
}

/** ws(s)://…/api/tasks/:id/terminal, from the same base the REST client uses. */
const terminalUrl = (taskId: string) => {
  const base = import.meta.env.VITE_API_URL || '/api'
  const absolute = base.startsWith('http') ? base : `${location.origin}${base}`
  return `${absolute.replace(/^http/, 'ws').replace(/\/$/, '')}/tasks/${taskId}/terminal`
}

/**
 * Terminal tabs for the task's sandbox. Each tab is its own shell, and a shell
 * keeps running on the server when you hide the panel, switch task or refresh:
 * the tabs are remembered, and coming back reattaches to them with their
 * recent output. Only killing a tab (or the shell exiting) ends one.
 */
export default function TerminalPanel({
  taskId,
  visible,
  saved,
  onTabsChange,
  quiet,
  onHide,
  onKill,
}: {
  taskId: string
  visible: boolean
  /** The tabs as last left. Read once, when the panel opens. */
  saved: SavedTerminals | null
  /** The tabs changed: to be remembered, so coming back to the task reattaches to their shells. */
  onTabsChange: (tabs: SavedTerminals) => void
  /** Opened with the page, not by a click: leaves the keyboard where it is. */
  quiet: boolean
  /** Shows a hide button when given. */
  onHide?: () => void
  /** Every tab was closed: drop the panel. */
  onKill: () => void
}) {
  const { resolvedTheme } = useTheme()
  const theme = resolvedTheme === 'light' ? 'light' : 'dark'
  const [initial] = useState(() => loadTabs(taskId, saved))
  const nextId = useRef(Math.max(...initial.tabs.map((tab) => tab.id)) + 1)
  const [tabs, setTabs] = useState<Tab[]>(initial.tabs)
  const [activeId, setActiveId] = useState(initial.activeId)
  const active = tabs.find((tab) => tab.id === activeId) ?? tabs[0]!

  const onTabsChangeRef = useRef(onTabsChange)
  onTabsChangeRef.current = onTabsChange
  useEffect(() => {
    onTabsChangeRef.current({ tabs: tabs.map(({ id, number, sid }) => ({ id, number, sid })), activeId })
    try {
      localStorage.removeItem(oldStorageKey(taskId))
    } catch {
      // Nothing to clear.
    }
  }, [taskId, tabs, activeId])

  /** Until someone clicks in the panel or opens it again, terminals that came with the page don't take the keyboard. */
  const quietRef = useRef(quiet)
  useEffect(() => {
    if (!visible) quietRef.current = false
  }, [visible])

  // Shells the sandbox has that these tabs don't (a start script's, ones opened on another device): a tab each.
  useEffect(() => {
    if (!visible) return
    let cancelled = false
    void api
      .get(`/tasks/${taskId}/terminals`)
      .then(({ data }) => {
        if (cancelled) return
        const running = (data.data as { id: string; kind: string | null }[]).filter((shell) => !killed.has(shell.id))
        setTabs((current) => {
          const missing = running.filter((shell) => !current.some((tab) => tab.sid === shell.id))
          if (!missing.length) return current
          const used = new Set(current.map((tab) => tab.number))
          const added: Tab[] = []
          for (const shell of missing.slice(0, MAX_TABS - current.length)) {
            let number = 1
            while (used.has(number)) number++
            used.add(number)
            added.push({ id: nextId.current++, sid: shell.id, number, attempt: 0, status: { state: 'connecting' } })
          }
          return [...current, ...added]
        })
      })
      .catch(() => {
        // No sandbox running: nothing to add.
      })
    return () => {
      cancelled = true
    }
  }, [taskId, visible])

  const update = (id: number, change: Partial<Tab>) =>
    setTabs((current) => current.map((tab) => (tab.id === id ? { ...tab, ...change } : tab)))

  const addTab = () => {
    if (tabs.length >= MAX_TABS) return
    const used = new Set(tabs.map((tab) => tab.number))
    let number = 1
    while (used.has(number)) number++
    const id = nextId.current++
    setTabs([...tabs, { id, sid: crypto.randomUUID(), number, attempt: 0, status: { state: 'connecting' } }])
    setActiveId(id)
  }

  const closeTab = (id: number) => {
    const index = tabs.findIndex((tab) => tab.id === id)
    const rest = tabs.filter((tab) => tab.id !== id)
    // Its session sees this when it unmounts, and kills the shell rather than leaving it running.
    killed.add(tabs[index]!.sid)
    if (!rest.length) return onKill()
    setTabs(rest)
    // Closing the tab you're on moves to its neighbour, like a browser.
    if (id === activeId) setActiveId(rest[Math.min(index, rest.length - 1)]!.id)
  }

  // The same shell if it's still running, else a new one.
  const restart = (tab: Tab) => update(tab.id, { attempt: tab.attempt + 1, status: { state: 'connecting' } })

  return (
    <div
      className="flex h-full flex-col"
      style={{ background: THEMES[theme].background }}
      onPointerDownCapture={() => (quietRef.current = false)}
    >
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border bg-background pr-2 pl-2">
        <div role="tablist" aria-label="Terminals" className="flex min-w-0 items-center gap-0.5 overflow-x-auto">
          {tabs.map((tab) => {
            const selected = tab.id === active.id
            return (
              <div
                key={tab.id}
                className={`group flex h-7 shrink-0 items-center rounded-lg text-[12.5px] transition-[background-color,box-shadow,color] duration-150 ${
                  selected ? 'bg-surface text-foreground shadow-card dark:bg-primary' : 'text-fg-muted hover:bg-wash hover:text-foreground'
                }`}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => setActiveId(tab.id)}
                  className="flex h-full items-center gap-1.5 rounded-lg pr-1 pl-2.5 font-medium"
                >
                  <span className="max-w-48 truncate" title={tab.title}>
                    {tab.title || `Terminal ${tab.number}`}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => closeTab(tab.id)}
                  title="Kill terminal"
                  aria-label={`Kill terminal ${tab.number}`}
                  className={`mr-1 flex size-5 items-center justify-center rounded-md text-fg-subtle transition-colors hover:bg-danger-soft hover:text-danger ${
                    selected ? '' : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
                  }`}
                >
                  <IconClose className="size-3" />
                </button>
              </div>
            )
          })}
        </div>
        <button
          type="button"
          onClick={addTab}
          disabled={tabs.length >= MAX_TABS}
          title={tabs.length >= MAX_TABS ? `Up to ${MAX_TABS} terminals` : 'New terminal'}
          aria-label="New terminal"
          className="btn btn-ghost btn-xs btn-icon shrink-0"
        >
          <IconAdd className="size-3.5" />
        </button>
        <span className="flex-1" />
        {onHide && (
          <button
            type="button"
            onClick={onHide}
            title="Hide (keeps the shells running)"
            aria-label="Hide terminal"
            className="btn btn-ghost btn-xs btn-icon shrink-0"
          >
            <IconClose className="size-4" />
          </button>
        )}
      </div>

      {tabs.map((tab) => (
        <div key={tab.id} className={`relative min-h-0 flex-1 ${tab.id === active.id ? '' : 'hidden'}`}>
          <TerminalSession
            taskId={taskId}
            sid={tab.sid}
            attempt={tab.attempt}
            active={visible && tab.id === active.id}
            status={tab.status}
            quietRef={quietRef}
            onStatus={(status) => update(tab.id, { status })}
            onTitle={(title) => update(tab.id, { title })}
            onRestart={() => restart(tab)}
          />
        </div>
      ))}
    </div>
  )
}

/** One shell in the task's sandbox: xterm.js ⇄ WebSocket ⇄ provider PTY. */
function TerminalSession({
  taskId,
  sid,
  attempt,
  active,
  status,
  quietRef,
  onStatus,
  onTitle,
  onRestart,
}: {
  taskId: string
  /** The shell's name on the server: it's reattached to if still running, else a new one starts. */
  sid: string
  /** Bumped to reconnect. */
  attempt: number
  /** On screen: fit and take focus. */
  active: boolean
  status: Status
  /** True while it mustn't take the keyboard. */
  quietRef: RefObject<boolean>
  onStatus: (status: Status) => void
  /** The shell set its title (OSC 0/2). */
  onTitle: (title: string) => void
  onRestart: () => void
}) {
  const containerRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const { resolvedTheme } = useTheme()
  const theme = resolvedTheme === 'light' ? 'light' : 'dark'
  // Read from socket callbacks, which outlive any one render.
  const onStatusRef = useRef(onStatus)
  onStatusRef.current = onStatus
  const onTitleRef = useRef(onTitle)
  onTitleRef.current = onTitle
  const activeRef = useRef(active)
  activeRef.current = active
  const openInBrowser = useOpenInBrowser()
  const openInBrowserRef = useRef(openInBrowser)
  openInBrowserRef.current = openInBrowser
  const onRestartRef = useRef(onRestart)
  onRestartRef.current = onRestart
  /** Reconnects since the last time the shell was ready. */
  const retries = useRef(0)
  /** The next try, while one is waiting: opening the tab tries at once. */
  const retryRef = useRef<{ timer: ReturnType<typeof setTimeout> } | null>(null)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const term = new Terminal({
      cursorBlink: true,
      fontFamily: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      fontSize: 13,
      lineHeight: 1.25,
      scrollback: 5000,
      theme: THEMES[theme],
      allowProposedApi: false,
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    // Links are clickable. A local one (a dev server's http://localhost:4321) is a server in the
    // sandbox, so it opens in the in-app browser; anything else opens in a new tab.
    term.loadAddon(
      new WebLinksAddon((event, uri) => {
        event.preventDefault()
        const open = openInBrowserRef.current
        if (open && isLocalUrl(uri)) open(uri)
        else window.open(uri, '_blank', 'noopener,noreferrer')
      }),
    )
    term.open(container)
    term.attachCustomKeyEventHandler((event) => {
      const data = shortcutFor(event)
      if (data === null) return true
      event.preventDefault() // Cmd+← is also the browser's Back
      term.input(data) // through onData, like any other keystroke
      return false
    })
    fit.fit()
    termRef.current = term
    fitRef.current = fit
    const echo = new LocalEcho(term)
    const title = term.onTitleChange((value) => onTitleRef.current(value.trim()))

    const socket = new WebSocket(terminalUrl(taskId))
    socket.binaryType = 'arraybuffer'
    let closedByUs = false
    /** Another window opened this shell: dialing back in would take it from there, and back, forever. */
    let taken = false
    let retryTimer: ReturnType<typeof setTimeout> | undefined
    /** This session's waiting retry, as registered for "someone's back". */
    let retryNow: (() => void) | null = null

    const sendJson = (message: object) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
    }

    /*
     * The shell straight from the sandbox's daemon, where core offers it (DAEMON_TERMINAL_PORT in
     * @lunal/shared): keystrokes and output skip the trip through core. Core's stream is drawn up to its
     * 'switched', then the daemon's; keystrokes typed meanwhile wait, so they reach the shell in order.
     * If it fails or drops, everything goes through core again.
     */
    let direct: WebSocket | null = null
    let mode: 'core' | 'switching' | 'direct' = 'core'
    /** The daemon's output (or its resets) before core said 'switched'. */
    let early: (Uint8Array | 'reset')[] = []
    /** Keystrokes typed while switching. */
    let held: string[] = []
    let switchTimer: ReturnType<typeof setTimeout> | undefined
    /** Core's link to the sandbox is down (it said 'reconnecting'); a straight link may still be up. */
    let coreDown = false

    const sendDirect = (message: object) => {
      if (direct?.readyState === WebSocket.OPEN) direct.send(JSON.stringify(message))
    }
    /** Output drawn and not yet acked, per path: acks go back the way it came. */
    const acker = (sendAck: (message: object) => void) => {
      let drawn = 0
      return {
        drawn: (bytes: number) => {
          drawn += bytes
          if (drawn < FLOW_ACK_BYTES) return
          sendAck({ type: 'ack', bytes: drawn })
          drawn = 0
        },
        reset: () => (drawn = 0),
      }
    }
    const coreAcks = acker(sendJson)
    const directAcks = acker(sendDirect)
    const draw = (bytes: Uint8Array, acks: ReturnType<typeof acker>) => echo.output(bytes, () => acks.drawn(bytes.length))
    /** The output that follows is the shell's whole recent output. */
    const startOver = (acks: ReturnType<typeof acker>) => {
      acks.reset()
      echo.reset()
      term.reset()
    }

    /** Back to core's path: it sends the screen again if it had stopped. */
    const leaveDirect = () => {
      clearTimeout(switchTimer)
      const ws = direct
      direct = null
      ws?.close()
      const was = mode
      mode = 'core'
      early = []
      directAcks.reset()
      if (was === 'core' || socket.readyState !== WebSocket.OPEN) return
      sendJson({ type: 'direct-off' })
      for (const data of held) sendJson({ type: 'input', data })
      held = []
      if (coreDown) {
        echo.enabled = false
        onStatusRef.current({ state: 'connecting' })
      }
    }

    const takeDirect = (url: string, ticket: string) => {
      let ws: WebSocket
      try {
        ws = new WebSocket(url)
      } catch {
        return
      }
      ws.binaryType = 'arraybuffer'
      direct = ws
      mode = 'switching'
      switchTimer = setTimeout(leaveDirect, SWITCH_TIMEOUT_MS)
      ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', ticket, flow: true }))
      ws.onmessage = (event) => {
        if (direct !== ws) return
        if (event.data instanceof ArrayBuffer) {
          const bytes = new Uint8Array(event.data)
          if (mode === 'direct') draw(bytes, directAcks)
          else early.push(bytes)
          return
        }
        try {
          // A flood skipped ahead.
          if ((JSON.parse(event.data as string) as { type: string }).type !== 'reset') return
          if (mode === 'direct') startOver(directAcks)
          else early.push('reset')
        } catch {
          // Ignore anything we don't understand.
        }
      }
      ws.onclose = () => {
        if (direct === ws) leaveDirect()
      }
    }

    /** Core has sent all its output: the daemon's follows straight. */
    const switched = () => {
      if (mode !== 'switching') return
      clearTimeout(switchTimer)
      mode = 'direct'
      for (const item of early) {
        if (item === 'reset') startOver(directAcks)
        else draw(item, directAcks)
      }
      early = []
      // Closing as it switched: they go through core instead, once it's closed.
      if (direct?.readyState !== WebSocket.OPEN) return
      for (const data of held) sendDirect({ type: 'input', data })
      held = []
    }

    socket.onopen = async () => {
      const token = await getAuthToken()
      // flow: output is acked as it's drawn, so a flood can't bury keystrokes (see TerminalPacer).
      // direct: the shell may come straight from the daemon.
      sendJson({
        type: 'auth',
        token: token ?? '',
        terminal: sid,
        cols: term.cols,
        rows: term.rows,
        wake: Date.now() - lastActivity < ACTIVE_MS,
        flow: true,
        direct: true,
      })
    }
    socket.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) {
        if (mode !== 'direct') draw(new Uint8Array(event.data), coreAcks)
        return
      }
      try {
        const message = JSON.parse(event.data as string) as {
          type: string
          message?: string
          code?: number | string | null
          url?: string
          ticket?: string
        }
        if (message.type === 'reset') {
          // The sandbox's link dropped and came back, or a flood skipped ahead: what follows is the shell's
          // whole recent output.
          if (mode !== 'direct') startOver(coreAcks)
        } else if (message.type === 'direct') {
          if (mode === 'core' && !direct && message.url && message.ticket) takeDirect(message.url, message.ticket)
        } else if (message.type === 'switched') {
          switched()
        } else if (message.type === 'reconnecting') {
          coreDown = true
          // Taken straight, the shell may well still be there.
          if (mode === 'direct') return
          echo.enabled = false
          onStatusRef.current({ state: 'connecting' })
        } else if (message.type === 'ready') {
          coreDown = false
          retries.current = 0
          echo.enabled = true
          onStatusRef.current({ state: 'ready' })
          // A tab opened in the background mustn't take the keyboard.
          if (activeRef.current && !quietRef.current) term.focus()
        } else if (message.type === 'exit') {
          // The shell ended (exit typed): a new one, straight away.
          echo.enabled = false
          retries.current = 0
          onStatusRef.current({ state: 'connecting' })
        } else if (message.type === 'error') {
          // Tried again when the socket closes, which follows.
          echo.enabled = false
          taken = message.code === 'taken'
          onStatusRef.current({ state: taken ? 'elsewhere' : 'connecting' })
        }
      } catch {
        // Ignore anything we don't understand.
      }
    }
    socket.onclose = () => {
      clearTimeout(switchTimer)
      direct?.close()
      direct = null
      mode = 'core'
      echo.enabled = false
      echo.reset()
      if (closedByUs || taken) return
      // The shell outlives the connection: dial back in quietly, sooner when the tab is on screen.
      onStatusRef.current({ state: 'connecting' })
      const wait = retries.current === 0 ? 0 : Math.min(500 * 2 ** retries.current, MAX_RETRY_WAIT_MS)
      retries.current++
      const retry = () => {
        clearTimeout(retryTimer)
        onActivity.delete(retry)
        retryNow = null
        retryRef.current = null
        onRestartRef.current()
      }
      retryNow = retry
      retryTimer = setTimeout(retry, wait)
      retryRef.current = { timer: retryTimer }
      onActivity.add(retry)
    }

    const input = term.onData((data) => {
      echo.input(data)
      if (mode === 'switching' || (mode === 'direct' && direct?.readyState !== WebSocket.OPEN)) held.push(data)
      else if (mode === 'direct') sendDirect({ type: 'input', data })
      else sendJson({ type: 'input', data })
    })

    // Keep the PTY's size in step with the panel.
    let resizeTimer: ReturnType<typeof setTimeout> | undefined
    const observer = new ResizeObserver(() => {
      clearTimeout(resizeTimer)
      resizeTimer = setTimeout(() => {
        if (!container.offsetParent) return // hidden
        // Take predictions off screen first: a reflow would leave them in the wrong cells.
        echo.reset(() => {
          fit.fit()
          sendJson({ type: 'resize', cols: term.cols, rows: term.rows })
        })
      }, 80)
    })
    observer.observe(container)

    return () => {
      closedByUs = true
      clearTimeout(retryTimer)
      retryRef.current = null
      if (retryNow) onActivity.delete(retryNow)
      // Closing the socket only detaches the shell; a killed tab says so first.
      if (killed.delete(sid)) sendJson({ type: 'close' })
      clearTimeout(resizeTimer)
      observer.disconnect()
      input.dispose()
      title.dispose()
      echo.dispose()
      clearTimeout(switchTimer)
      const ws = direct
      direct = null
      ws?.close()
      socket.close()
      term.dispose()
      termRef.current = null
      fitRef.current = null
    }
    // Theme changes are applied below without reconnecting.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskId, sid, attempt])

  useEffect(() => {
    if (termRef.current) termRef.current.options.theme = THEMES[theme]
  }, [theme])

  // Drawn on the GPU, as VS Code does: heavy output and full-screen apps stay smooth. Only while it's
  // on screen: a hidden terminal gives back its canvas and letters. Without WebGL, or if the GPU
  // drops it, xterm's own renderer takes over.
  useEffect(() => {
    const term = termRef.current
    if (!active || !term) return
    let stopRedraw = () => {}
    let addon: WebglAddon | null = null
    const drop = () => {
      stopRedraw()
      addon?.dispose()
      addon = null
    }
    try {
      addon = new WebglAddon()
      addon.onContextLoss(drop)
      term.loadAddon(addon)
      // The web font may arrive after the terminal opened: its letters are drawn again once it's in.
      stopRedraw = redrawWithFont(addon, () => document.fonts.load('13px "JetBrains Mono"'))
    } catch {
      // No WebGL2 here.
    }
    return drop
  }, [active, taskId, sid, attempt])

  // Shown again: refit (the size may have changed while hidden) and focus.
  useEffect(() => {
    if (!active) return
    // Waiting to reconnect: try now.
    if (retryRef.current) {
      clearTimeout(retryRef.current.timer)
      retryRef.current = null
      onRestartRef.current()
    }
    const frame = requestAnimationFrame(() => {
      fitRef.current?.fit()
      if (!quietRef.current) termRef.current?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [active, quietRef])

  return (
    <>
      <div ref={containerRef} className="absolute inset-0 py-2 pl-3" />
      {status.state === 'elsewhere' && (
        <div
          className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-background/80 px-6 text-center"
          role="status"
        >
          <p className="text-[13px] text-fg-muted">This terminal is open in another window</p>
          <Button size="sm" onClick={onRestart}>
            Use it here
          </Button>
        </div>
      )}
      {status.state === 'connecting' && (
        <div
          className="pointer-events-none absolute inset-0 flex items-center justify-center"
          role="status"
          aria-label="Connecting to the sandbox"
        >
          <Spinner className="text-fg-subtle" />
        </div>
      )}
    </>
  )
}
