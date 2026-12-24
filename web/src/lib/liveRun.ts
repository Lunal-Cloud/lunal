import { useEffect, useSyncExternalStore } from 'react'
import { foldRun, type AgentEvent, type RunState } from '@lunal/shared'
import { getAuthToken } from '@/lib/authToken'

/*
 * A chat's run as it happens. Core streams it as server-sent events: the run
 * so far, then each agent event. It's opened as soon as the reply exists,
 * while the sandbox and agent are still readied: core holds it until the run
 * starts, so nothing waits on the task's polling, which stops in a hidden tab.
 *
 * Events can come by the hundred a second while the agent writes, so they
 * queue up and are folded in once per frame: React hears about one change per
 * frame, not one per token.
 *
 * A hidden tab does no folding at all (Chrome holds its timers back): events
 * wait, and the moment the tab is seen again they're folded in one go. If the
 * connection went quiet meanwhile (a frozen or sleeping tab), it's replaced at
 * once, and core starts the new one with the whole run so far.
 *
 * Leaving the chat (another chat, task or page) doesn't drop it: the stream
 * stays connected a few minutes (LINGER_MS) and keeps folding, so coming back
 * shows the reply as it is now, with no reconnect and no loader. A run that
 * ends meanwhile still tells onEnd, which writes the finished reply into the
 * cache, so it shows complete on return.
 */

export interface LiveRun {
  /** The reply message the run fills in. */
  messageId: string
  run: RunState
}

const BASE = import.meta.env.VITE_API_URL || '/api'
const RETRY_MS = [500, 1000, 2000, 4000, 8000]
/** Core sends a heartbeat every 15 s: silent longer than this, the connection is gone. */
const SILENT_MS = 20_000
/** How long a stream nobody shows stays connected, for coming back to it. */
const LINGER_MS = 5 * 60_000

class ChatStream {
  value: LiveRun | null = null
  private listeners = new Set<() => void>()
  private queue: AgentEvent[] = []
  /** The pending fold: a frame, or a timer in a hidden tab. */
  private pending: (() => void) | null = null
  private abort: AbortController | null = null
  private users = 0
  private retries = 0
  private ended = false
  /** When anything last came down the connection (heartbeats too). */
  private heardAt = 0
  /** The wait before the next reconnect, to skip when the tab is seen again. */
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  /** Closes the stream once nobody has shown it for LINGER_MS. */
  private lingerTimer: ReturnType<typeof setTimeout> | null = null
  /** Connected or connecting (until close). */
  private openNow = false
  /** Told when the run ends, with how it ended (null if it had already ended before this connected). */
  onEnd: ((finished: LiveRun | null) => void) | null = null

  private readonly url: string

  constructor(url: string) {
    this.url = url
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  get = () => this.value

  /** Someone wants the stream: opens it if it isn't. */
  open() {
    this.users++
    if (this.lingerTimer) clearTimeout(this.lingerTimer)
    this.lingerTimer = null
    // Still connected from before (lingering): it's current already. Else (closed, or that run ended) a new connection.
    if (!this.openNow || this.ended) {
      this.close()
      this.openNow = true
      this.ended = false
      this.retries = 0
      document.addEventListener('visibilitychange', this.onVisible)
      void this.connect()
    } else if (this.retryTimer) {
      // Dropped while nobody showed it, waiting to reconnect: now.
      clearTimeout(this.retryTimer)
      this.retryTimer = null
      this.retries = 0
      void this.connect()
    }
    return () => {
      this.users--
      if (this.users > 0) return
      if (this.ended) return this.close()
      // Kept a while, for coming back.
      this.lingerTimer = setTimeout(() => this.close(), LINGER_MS)
    }
  }

  private close() {
    this.openNow = false
    if (this.lingerTimer) clearTimeout(this.lingerTimer)
    this.lingerTimer = null
    document.removeEventListener('visibilitychange', this.onVisible)
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = null
    this.abort?.abort()
    this.abort = null
    this.pending?.()
    this.pending = null
    this.queue = []
    this.set(null)
  }

  private set(value: LiveRun | null) {
    this.value = value
    for (const listener of this.listeners) listener()
  }

  private flush = () => {
    this.pending = null
    if (!this.value || !this.queue.length) return (this.queue = [])
    let run = this.value.run
    for (const event of this.queue) run = foldRun(run, event)
    this.queue = []
    this.set({ ...this.value, run })
  }

  /** Back on the tab: show everything that came meanwhile, and get a live connection now. */
  private onVisible = () => {
    if (document.hidden || !this.openNow) return
    this.pending?.()
    this.flush()
    if (this.ended) return
    const waiting = this.retryTimer !== null
    const silent = Date.now() - this.heardAt > SILENT_MS
    if (!waiting && !silent) return
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = null
    this.retries = 0
    this.abort?.abort()
    void this.connect()
  }

  private async connect() {
    const abort = new AbortController()
    this.abort = abort
    this.heardAt = Date.now()
    try {
      const token = await getAuthToken()
      const response = await fetch(`${BASE}${this.url}`, {
        signal: abort.signal,
        headers: { accept: 'text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      })
      if (!response.ok || !response.body) throw new Error(`stream ${response.status}`)
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        this.heardAt = Date.now()
        buffer += decoder.decode(value, { stream: true })
        let end: number
        while ((end = buffer.indexOf('\n\n')) !== -1) {
          this.handle(buffer.slice(0, end))
          buffer = buffer.slice(end + 2)
        }
      }
    } catch {
      // Dropped or refused: retried below.
    }
    if (abort.signal.aborted || this.ended || !this.openNow) return
    // Dropped mid-run: reconnect; the server starts over with the run so far.
    this.retryTimer = setTimeout(
      () => {
        this.retryTimer = null
        if (!abort.signal.aborted && this.openNow && !this.ended) void this.connect()
      },
      RETRY_MS[Math.min(this.retries++, RETRY_MS.length - 1)],
    )
  }

  private handle(frame: string) {
    let event = 'message'
    let data = ''
    for (const line of frame.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) data += line.slice(5).trim()
    }
    if (event === 'run') {
      this.retries = 0
      this.queue = []
      const live = JSON.parse(data) as LiveRun
      this.set(live)
    } else if (event === 'event') {
      const agentEvent = JSON.parse(data) as AgentEvent
      this.queue.push(agentEvent)
      // Hidden, or nobody showing it: nothing to draw, so they wait (onVisible or the end folds them).
      if (this.pending || document.hidden) return
      const frame = requestAnimationFrame(this.flush)
      this.pending = () => cancelAnimationFrame(frame)
    } else if (event === 'end') {
      this.ended = true
      this.pending?.()
      this.flush()
      this.onEnd?.(this.value)
      // Nobody's showing it: done with it (its reply is in the cache now).
      if (this.users === 0) this.close()
    }
  }
}

const streams = new Map<string, ChatStream>()

const streamFor = (taskId: string, chatId: string) => {
  const key = `${taskId}/${chatId}`
  let stream = streams.get(key)
  if (!stream) streams.set(key, (stream = new ChatStream(`/tasks/${taskId}/chats/${chatId}/live`)))
  return stream
}

const NONE = () => () => {}
const NOTHING = () => null

/**
 * Keeps the chat's SSE stream open while `active` without subscribing the
 * caller to every streaming frame, so container components don't re-render at 60fps.
 */
export const useOpenLiveRun = (taskId: string, chatId: string | undefined, active: boolean, onEnd: (finished: LiveRun | null) => void) => {
  const stream = chatId && active ? streamFor(taskId, chatId) : null
  useEffect(() => {
    if (!stream) return
    stream.onEnd = onEnd
    return stream.open()
  }, [stream, onEnd])
}

/**
 * Reads a chat's live run (kept open by `useOpenLiveRun` or `useLiveRun`)
 * inside a leaf component, isolating 60fps updates to that subtree.
 */
export const useLiveRunValue = (taskId: string, chatId: string | undefined, active: boolean): LiveRun | null => {
  const stream = chatId && active ? streamFor(taskId, chatId) : null
  return useSyncExternalStore(stream?.subscribe ?? NONE, stream?.get ?? NOTHING)
}

/**
 * Selects a slice of the live run: the caller only re-renders when `pick`
 * returns a different reference (e.g., `run.waiting` stays identical across token chunks).
 */
export const useLivePart = <T>(taskId: string, chatId: string | undefined, active: boolean, pick: (live: LiveRun | null) => T): T => {
  const stream = chatId && active ? streamFor(taskId, chatId) : null
  return useSyncExternalStore(stream?.subscribe ?? NONE, () => pick(stream?.value ?? null))
}

/**
 * The chat's run while `active` (the chat is running), live. `onEnd` is told
 * when it finishes (even after the chat was left), with the finished run, to
 * show it complete and fetch the saved result.
 */
export const useLiveRun = (
  taskId: string,
  chatId: string | undefined,
  active: boolean,
  onEnd: (finished: LiveRun | null) => void,
): LiveRun | null => {
  useOpenLiveRun(taskId, chatId, active, onEnd)
  return useLiveRunValue(taskId, chatId, active)
}
