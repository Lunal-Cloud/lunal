import { useCallback, useEffect, useRef, useState } from 'react'
import Dialog from '@/components/ui/Dialog'
import { fieldClass } from '@/components/ui/classes'
import { IconDesktop, IconFullScreen, IconPaste, IconPower, IconReload } from '@/icons'
import Spinner from '@/components/ui/Spinner'
import Button from '@/components/ui/Button'
import type { Task } from '@/hooks/useTasks'
import api from '@/lib/api'
import { apiErrorMessage } from '@/lib/apiError'
import { confirm } from '@/components/ui/ConfirmDialog'

type Status =
  | { state: 'idle' }
  | { state: 'starting' }
  | { state: 'connecting' | 'connected'; url: string; hosted: boolean; fallback?: string; providers?: boolean; soon?: boolean }
  | { state: 'closed'; message: string }

/** How long a stream straight from the sandbox gets to connect before going through Lunal instead. */
const DIRECT_TIMEOUT_MS = 12_000

/** How often a Windows screen shown by its provider meanwhile is looked for in our viewer, and how many times. */
const SOON_EVERY_MS = 8000
const SOON_TRIES = 75

interface Session {
  url: string
  directUrl?: string
  hosted?: boolean
  soon?: boolean
}

/** How often a Mac's screen being used is passed on. */
const ACTIVE_EVERY_MS = 60_000

/** What KasmVNC's viewer tells the page that frames it. */
type ViewerMessage = { action?: string; value?: unknown }

/**
 * The task sandbox's desktop (XFCE, a browser, files, a terminal), streamed by
 * KasmVNC through the sandbox's daemon. Its own viewer runs framed, on the
 * sandbox's preview origin, so the desktop's code never runs on ours. The
 * stream comes straight from the sandbox where it can, else through Lunal.
 * Stays mounted while hidden, so switching views keeps the connection.
 *
 * A Windows or macOS sandbox shows the machine's own screen instead: it's always
 * on, so there's nothing to stop. Windows' comes in our own viewer, which talks
 * to this page like KasmVNC's. Where that doesn't work, and on macOS, it's in
 * the provider's ("hosted"), which has its own tools and says nothing here.
 */
export default function DesktopView({
  task,
  visible,
  wasOn,
  onPower,
}: {
  task: Task
  visible: boolean
  /** It was on when the page was left: connects again, if the sandbox is still running. */
  wasOn: boolean
  onPower: (on: boolean) => void
}) {
  const frameRef = useRef<HTMLIFrameElement>(null)
  const [status, setStatus] = useState<Status>({ state: 'idle' })
  const [pasting, setPasting] = useState(false)
  const [pasteText, setPasteText] = useState('')

  const shown = status.state === 'connecting' || status.state === 'connected' ? status : null
  const url = shown?.url ?? null
  const hosted = shown?.hosted ?? false
  const os = task.sandbox?.os
  const ownScreen = os === 'windows' || os === 'macos'
  const origin = url ? new URL(url).origin : null

  const connect = (session: Session) =>
    setStatus({
      state: 'connecting',
      url: session.directUrl ?? session.url,
      hosted: !!session.hosted,
      // Straight from the sandbox: this if that doesn't connect, or drops.
      fallback: session.directUrl && session.url,
      providers: ownScreen && !session.hosted,
      soon: session.soon,
    })

  /** `video`: false to have a Windows screen in its provider's viewer. */
  const start = async (video = 'VideoDecoder' in window) => {
    setStatus({ state: 'starting' })
    try {
      // Starts the desktop the first time (a few seconds); instant after that.
      const session = (await api.post(`/tasks/${task.id}/desktop`, { video }, { timeout: 330_000 })).data.data as Session
      connect(session)
      onPower(true)
    } catch (error) {
      setStatus({ state: 'closed', message: apiErrorMessage(error, "Couldn't start the desktop.") })
    }
  }

  const reconnected = useRef(false)
  useEffect(() => {
    if (reconnected.current || !wasOn || task.sandbox?.status !== 'RUNNING') return
    reconnected.current = true
    void start()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when it opens
  }, [])

  const [stopping, setStopping] = useState(false)
  /** Shuts the desktop down, with everything open on it. A machine's own screen is only let go of: nothing to confirm. */
  const stop = async () => {
    if (
      !ownScreen &&
      !(await confirm({
        title: 'Stop the desktop?',
        description: 'Everything open on it closes. The sandbox and your work stay.',
        confirmLabel: 'Stop desktop',
        danger: true,
      }))
    )
      return
    setStopping(true)
    try {
      await api.delete(`/tasks/${task.id}/desktop`, { timeout: 60_000 })
      setStatus({ state: 'idle' })
      onPower(false)
      setPasting(false)
    } catch (error) {
      window.alert(apiErrorMessage(error, ownScreen ? "Couldn't disconnect the desktop." : "Couldn't stop the desktop."))
    } finally {
      setStopping(false)
    }
  }

  const fallback = shown?.fallback
  /** Our viewer of a Windows screen, which its provider's can stand in for. */
  const providers = shown?.providers ?? false
  const startRef = useRef(start)
  startRef.current = start
  /** Through Lunal instead, and past that in the provider's viewer. False when there's nothing left to try. */
  const fallBack = useCallback(() => {
    if (fallback) {
      setStatus({ state: 'connecting', url: fallback, hosted: false, providers })
      return true
    }
    if (!providers) return false
    void startRef.current(false)
    return true
  }, [fallback, providers])
  const connecting = status.state === 'connecting'
  useEffect(() => {
    if (!connecting || !(fallback || providers)) return
    const timer = setTimeout(fallBack, DIRECT_TIMEOUT_MS)
    return () => clearTimeout(timer)
  }, [connecting, fallback, providers, fallBack])

  // The viewer reports its connection; anything else posting here is ignored.
  useEffect(() => {
    if (!origin || hosted) return
    const onMessage = (event: MessageEvent<ViewerMessage>) => {
      if (event.origin !== origin || event.source !== frameRef.current?.contentWindow) return
      const { action, value } = event.data ?? {}
      if (action === 'connection_state') {
        if (value === 'connected') setStatus((s) => (s.state === 'connecting' ? { ...s, state: 'connected' } : s))
        // It retries on its own after a drop; show that it's working on it.
        if (value === 'reconnecting' && fallBack()) return
        if (value === 'connecting') setStatus((s) => (s.state === 'connected' ? { ...s, state: 'connecting' } : s))
      } else if (action === 'disconnectrx') {
        if (!fallBack()) setStatus({ state: 'closed', message: 'Lost the connection to the desktop.' })
      } else if (action === 'fullscreen') {
        void frameRef.current?.requestFullscreen()
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [origin, hosted, fallBack])

  // A new Windows sandbox is still downloading what our viewer needs: its provider's shows it meanwhile, and ours takes over.
  const soon = shown?.soon ?? false
  const connectRef = useRef(connect)
  connectRef.current = connect
  useEffect(() => {
    if (!soon) return
    let ended = false
    let tries = 0
    let timer: ReturnType<typeof setTimeout>
    const look = async () => {
      const session = (await api
        .post(`/tasks/${task.id}/desktop/screen`, {}, { timeout: 60_000 })
        .then(({ data }) => data.data)
        .catch(() => null)) as Session | null
      if (ended) return
      if (session) connectRef.current(session)
      else if (++tries < SOON_TRIES) timer = setTimeout(look, SOON_EVERY_MS)
      else setStatus((s) => ('soon' in s ? { ...s, soon: false } : s))
    }
    timer = setTimeout(look, SOON_EVERY_MS)
    return () => {
      ended = true
      clearTimeout(timer)
    }
  }, [soon, task.id])

  // A Mac's screen comes from its provider, so only this page can tell that someone is on it: with nothing
  // said, Lunal takes the Mac for idle, saves its work and removes it. (Windows' provider sees its use itself.)
  const watched = status.state === 'connected' && os === 'macos' && visible
  useEffect(() => {
    if (!watched) return
    const report = () => {
      if (document.visibilityState !== 'visible' || !document.hasFocus() || document.activeElement !== frameRef.current) return
      api.post(`/tasks/${task.id}/desktop/active`).catch(() => {})
    }
    const timer = setInterval(report, ACTIVE_EVERY_MS)
    return () => clearInterval(timer)
  }, [watched, task.id])

  // Back on screen: give the desktop the keyboard.
  useEffect(() => {
    if (visible && status.state === 'connected') frameRef.current?.focus()
  }, [visible, status.state])

  const paste = () => {
    if (pasteText && origin) frameRef.current?.contentWindow?.postMessage({ action: 'clipboardsnd', value: pasteText }, origin)
    setPasting(false)
    setPasteText('')
    frameRef.current?.focus()
  }

  const connected = status.state === 'connected'
  const busy = status.state === 'starting' || status.state === 'connecting'
  const tone = connected ? 'bg-success' : busy ? 'bg-warning animate-pulse' : status.state === 'closed' ? 'bg-danger' : 'bg-fg-faint'
  const label = connected
    ? `Connected, ${hosted ? 'in the provider’s viewer' : fallback ? 'straight from the sandbox' : 'through Lunal'}`
    : status.state === 'starting'
      ? 'Starting'
      : busy
        ? 'Connecting'
        : status.state === 'closed'
          ? 'Disconnected'
          : 'Off'

  return (
    <div className="flex h-full flex-col bg-background">
      <div className="flex h-11 shrink-0 items-center gap-0.5 border-b border-border bg-tray px-1.5">
        {/* Just the status dot; its state is in the tooltip. */}
        <span
          role="status"
          aria-label={`Desktop: ${label}`}
          title={`Desktop: ${label}`}
          className="ml-1.5 flex size-7 items-center justify-center"
        >
          <span className={`size-2 rounded-full ${tone}`} />
        </span>
        {connected && soon && <span className="text-[12px] text-fg-subtle">Getting a faster screen ready…</span>}
        <span className="flex-1" />
        {connected && (
          <>
            {!hosted && (
              <ToolbarButton label="Paste text into the desktop" pressed={pasting} onClick={() => setPasting((open) => !open)}>
                <IconPaste />
              </ToolbarButton>
            )}
            <ToolbarButton label="Full screen" onClick={() => void frameRef.current?.requestFullscreen()}>
              <IconFullScreen />
            </ToolbarButton>
          </>
        )}
        {status.state !== 'idle' && (
          <ToolbarButton label="Reconnect" onClick={() => void start()} disabled={busy || stopping}>
            <IconReload />
          </ToolbarButton>
        )}
        {/* Turns the desktop on and off: red while it's on, as clicking stops it. */}
        <ToolbarButton
          label={
            status.state === 'idle'
              ? task.sandbox
                ? 'Start desktop'
                : 'Send a message first to start the sandbox'
              : ownScreen
                ? 'Disconnect'
                : 'Stop desktop'
          }
          onClick={() => void (status.state === 'idle' ? start() : stop())}
          disabled={!task.sandbox || stopping || status.state === 'starting'}
        >
          <IconPower className={status.state === 'idle' ? undefined : 'text-danger'} />
        </ToolbarButton>
      </div>

      <Dialog
        open={pasting && connected}
        onClose={() => {
          setPasting(false)
          setPasteText('')
        }}
        width="md"
        title="Paste into the desktop"
        description="Puts the text on the desktop's clipboard; press Ctrl+V there to paste it."
        footer={
          <>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setPasting(false)
                setPasteText('')
              }}
            >
              Cancel
            </Button>
            <Button variant="primary" size="sm" onClick={paste} disabled={!pasteText}>
              Send
            </Button>
          </>
        }
      >
        <textarea
          autoFocus
          value={pasteText}
          onChange={(event) => setPasteText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
              event.preventDefault()
              paste()
            }
          }}
          rows={6}
          placeholder="Text for the desktop's clipboard"
          aria-label="Text to paste"
          className={fieldClass('md', 'h-auto min-h-32 resize-y py-2.5 font-mono text-[12.5px] leading-5')}
        />
        <p className="mt-2 px-0.5 text-[12px] text-fg-subtle">⌘Enter to send</p>
      </Dialog>

      <div className={`relative min-h-0 flex-1 ${connected ? 'bg-black' : ''}`}>
        {url && (
          <iframe
            ref={frameRef}
            key={url}
            src={url}
            title="Desktop"
            // The provider's viewer doesn't report its connection; it shows that itself.
            onLoad={() => hosted && setStatus((s) => (s.state === 'connecting' ? { ...s, state: 'connected' } : s))}
            // Clipboard: copy and paste sync with the desktop where the browser allows it.
            allow="clipboard-read; clipboard-write; fullscreen; keyboard-map"
            // An even size: the desktop takes it, and its video can't show an odd one's last row or column.
            style={{ width: 'round(down, 100%, 2px)', height: 'round(down, 100%, 2px)' }}
            className={`absolute inset-0 size-full border-0 ${connected ? '' : 'invisible'}`}
          />
        )}
        {!connected && (
          <div className="absolute inset-0 flex items-center justify-center p-6">
            <div className="flex flex-col items-center gap-3 text-center">
              {busy ? (
                <>
                  <Spinner className="size-5 text-fg-subtle" />
                  <p className="text-[13px] text-fg-muted">{status.state === 'starting' ? 'Starting the desktop…' : 'Connecting…'}</p>
                </>
              ) : (
                <>
                  <IconDesktop className="size-14 text-fg-faint opacity-70 [&_[stroke-width]]:[stroke-width:1]" />
                  <div className="flex flex-col gap-1">
                    <p className="text-[15px] font-medium text-fg-muted">
                      {status.state === 'closed' ? 'Desktop disconnected' : 'Desktop is off'}
                    </p>
                    <p className="text-[13px] text-fg-subtle">
                      {status.state === 'closed'
                        ? status.message
                        : ownScreen
                          ? `Your ${os === 'windows' ? 'Windows' : 'Mac'} sandbox’s screen`
                          : 'A Linux desktop for apps the agent opens'}
                    </p>
                  </div>
                  <Button
                    variant="primary"
                    size="sm"
                    icon={status.state === 'closed' ? <IconReload /> : <IconPower />}
                    onClick={() => void start()}
                    disabled={!task.sandbox}
                    aria-label={status.state === 'closed' ? 'Reconnect' : 'Start desktop'}
                    title={
                      task.sandbox
                        ? status.state === 'closed'
                          ? 'Reconnect'
                          : 'Start desktop'
                        : 'Send a message first to start the sandbox'
                    }
                    className="mt-2 size-11 rounded-[10px] px-0 [&_svg]:size-5"
                  />
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

const TOOLBAR_BUTTON =
  'flex size-8 shrink-0 items-center justify-center rounded-full text-fg-muted transition-colors hover:bg-wash-strong hover:text-foreground disabled:text-fg-faint disabled:hover:bg-transparent aria-pressed:bg-wash-strong aria-pressed:text-foreground [&_svg]:size-[18px]'

function ToolbarButton({
  label,
  onClick,
  disabled,
  pressed,
  children,
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  pressed?: boolean
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={pressed}
      aria-label={label}
      title={label}
      className={TOOLBAR_BUTTON}
    >
      {children}
    </button>
  )
}
