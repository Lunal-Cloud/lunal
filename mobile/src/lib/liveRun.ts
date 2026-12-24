import { fetch } from 'expo/fetch'
import { useEffect, useSyncExternalStore } from 'react'
import { AppState, type NativeEventSubscription } from 'react-native'
import { foldRun, type AgentEvent, type RunState } from '@lunal/shared'
import { getToken } from '@/lib/api'
import { apiUrl } from '@/lib/config'

/*
 * A chat's run as it happens (web/src/lib/liveRun.ts, for a phone). Core
 * streams it as server-sent events: the run so far, then each agent event.
 * It's opened as soon as the reply exists: core holds it until the run starts.
 *
 * Events can come by the hundred a second while the agent writes, so they
 * queue up and are folded in once per frame: React hears about one change per
 * frame at most, not one per token.
 *
 * In the background nothing is folded or drawn: events wait, and coming back
 * folds them in one go. iOS usually drops the connection meanwhile; one that
 * went quiet is replaced at once, and core starts the new one with the whole
 * run so far.
 *
 * Leaving the chat doesn't drop it: the stream stays connected a few minutes
 * (LINGER_MS) and keeps folding, so coming back shows the reply as it is now.
 */

export interface LiveRun {
  /** The reply message the run fills in. */
  messageId: string
  run: RunState
}

const RETRY_MS = [500, 1000, 2000, 4000, 8000]
/** Core sends a heartbeat every 15 s: silent longer than this, the connection is gone. */
const SILENT_MS = 20_000
/** How long a stream nobody shows stays connected, for coming back to it. */
const LINGER_MS = 5 * 60_000

const inBackground = () => AppState.currentState === 'background'

class ChatStream {
  value: LiveRun | null = null
  private listeners = new Set<() => void>()
  private queue: AgentEvent[] = []
  private frame: number | null = null
  private abort: AbortController | null = null
  private users = 0
  private retries = 0
  private ended = false
  /** When anything last came down the connection (heartbeats too). */
  private heardAt = 0
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private lingerTimer: ReturnType<typeof setTimeout> | null = null
  private appState: NativeEventSubscription | null = null
  /** Connected or connecting (until close). */
  private openNow = false
  /** Told when the run ends, with how it ended (null if it had already ended before this connected). */
  private onEnd: ((finished: LiveRun | null) => void) | null = null

  constructor(
    private readonly url: string,
    private readonly messageId: string,
    private readonly forget: () => void,
  ) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  get = () => this.value

  /** Someone wants the stream: opens it if it isn't. */
  open(onEnd: (finished: LiveRun | null) => void) {
    this.onEnd = onEnd
    // The endpoint streams one reply at a time. Only linger while it's still the current reply.
    for (const other of streams.values()) {
      if (other !== this && other.url === this.url && !other.users) other.drop()
    }
    this.users++
    if (this.lingerTimer) clearTimeout(this.lingerTimer)
    this.lingerTimer = null
    if (!this.openNow || this.ended) {
      this.close()
      this.openNow = true
      this.ended = false
      this.retries = 0
      this.appState = AppState.addEventListener('change', this.onAppState)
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
      if (this.ended) return this.drop()
      this.lingerTimer = setTimeout(() => this.drop(), LINGER_MS)
    }
  }

  /** Closed and out of the map: nobody shows it. */
  private drop() {
    this.close()
    if (this.users === 0) this.forget()
  }

  private close() {
    this.openNow = false
    if (this.lingerTimer) clearTimeout(this.lingerTimer)
    this.lingerTimer = null
    this.appState?.remove()
    this.appState = null
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = null
    this.abort?.abort()
    this.abort = null
    this.cancelFrame()
    this.queue = []
    if (this.value) this.set(null)
  }

  private cancelFrame() {
    if (this.frame !== null) cancelAnimationFrame(this.frame)
    this.frame = null
  }

  private set(value: LiveRun | null) {
    this.value = value
    for (const listener of this.listeners) listener()
  }

  private flush = () => {
    this.frame = null
    if (!this.value || !this.queue.length) return (this.queue = [])
    let run = this.value.run
    for (const event of this.queue) run = foldRun(run, event)
    this.queue = []
    this.set({ ...this.value, run })
  }

  /** Back in the app: show everything that came meanwhile, and get a live connection now. */
  private onAppState = () => {
    if (AppState.currentState !== 'active' || !this.openNow) return
    this.cancelFrame()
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
    // A phone's connection can die without saying so (a tunnel, Wi-Fi to cellular): no heartbeat, a new one.
    const watch = setInterval(() => {
      if (!inBackground() && Date.now() - this.heardAt > SILENT_MS) abort.abort()
    }, 5000)
    let replaced = false
    try {
      const token = await getToken()
      const response = await fetch(`${apiUrl}${this.url}`, {
        signal: abort.signal,
        headers: { accept: 'text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      })
      if (!response.ok || !response.body) throw new Error(`stream ${response.status}`)
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      for (;;) {
        const { value, done } = await reader.read()
        if (done || this.abort !== abort) break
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
    } finally {
      clearInterval(watch)
      // Another connection took over, or the stream was closed.
      replaced = this.abort !== abort
    }
    if (replaced || this.ended || !this.openNow) return
    // Dropped mid-run: reconnect; the server starts over with the run so far.
    this.retryTimer = setTimeout(
      () => {
        this.retryTimer = null
        if (this.abort === abort && this.openNow && !this.ended) void this.connect()
      },
      RETRY_MS[Math.min(this.retries++, RETRY_MS.length - 1)],
    )
  }

  private handle(text: string) {
    let event = 'message'
    let data = ''
    for (const line of text.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) data += line.slice(5).trim()
    }
    if (event === 'run') {
      this.retries = 0
      this.queue = []
      const live = JSON.parse(data) as LiveRun
      this.set(live.messageId === this.messageId ? live : null)
    } else if (event === 'event') {
      this.queue.push(JSON.parse(data) as AgentEvent)
      // In the background: nothing to draw, so they wait (onAppState or the end folds them).
      if (this.frame !== null || inBackground()) return
      this.frame = requestAnimationFrame(this.flush)
    } else if (event === 'end') {
      this.ended = true
      this.cancelFrame()
      this.flush()
      this.onEnd?.(this.value)
      if (this.users === 0) this.drop()
    }
  }
}

const streams = new Map<string, ChatStream>()

// A chat can start its next reply before the previous connection closes.
const streamFor = (taskId: string, chatId: string, messageId: string) => {
  const key = [taskId, chatId, messageId].join('/')
  let stream = streams.get(key)
  if (!stream) streams.set(key, (stream = new ChatStream(`/tasks/${taskId}/chats/${chatId}/live`, messageId, () => streams.delete(key))))
  return stream
}

const NONE = () => () => {}
const NOTHING = () => null

/**
 * The selected reply's run while the chat is active. `onEnd` is told
 * when it finishes (even after the chat was left), with the finished run, to
 * show it complete and fetch the saved result.
 */
export const useLiveRun = (
  taskId: string,
  chatId: string | undefined,
  messageId: string | undefined,
  onEnd: (finished: LiveRun | null) => void,
): LiveRun | null => {
  const stream = chatId && messageId ? streamFor(taskId, chatId, messageId) : null
  useEffect(() => {
    if (!stream) return
    return stream.open(onEnd)
  }, [stream, onEnd])
  return useSyncExternalStore(stream?.subscribe ?? NONE, stream?.get ?? NOTHING, NOTHING)
}

/**
 * One part of the chat's live run, for a screen that needs only that: it's drawn
 * again when the part changes, not on every word. `pick` gives something that
 * stays the same while the part does. The run itself is kept open by useLiveRun.
 */
export const useLivePart = <T>(
  taskId: string,
  chatId: string | undefined,
  messageId: string | undefined,
  pick: (live: LiveRun | null) => T,
): T => {
  const stream = chatId && messageId ? streamFor(taskId, chatId, messageId) : null
  return useSyncExternalStore(
    stream?.subscribe ?? NONE,
    () => pick(stream?.value ?? null),
    () => pick(null),
  )
}
