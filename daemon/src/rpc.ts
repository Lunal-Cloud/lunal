import {
  encodeHttpData,
  encodeTerminalData,
  encodeWsMessage,
  maxPreviewMessageBytes,
  type DaemonError,
  type DaemonEvent,
  type DaemonEvents,
  type DaemonMethod,
  type DaemonMethods,
  type DaemonNotification,
  type DaemonNotifications,
} from '@lunal/shared'

type Handler<M extends DaemonMethod> = (params: DaemonMethods[M]['params']) => Promise<DaemonMethods[M]['result']>
type NotificationHandler<N extends DaemonNotification> = (params: DaemonNotifications[N]) => void

/** An error a handler throws to answer with its own code. */
export class MethodError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

/**
 * The methods core can call, by name, and the way back to core. Each module
 * registers its own handlers. Params arrive as core sent them: handlers
 * check them (see params.ts) before use.
 */
export class Rpc {
  private handlers = new Map<string, (params: unknown) => Promise<unknown>>()
  private notificationHandlers = new Map<string, (params: unknown) => void>()
  private disconnectListeners = new Set<() => void>()
  private sender: ((event: string, data: unknown) => boolean) | null = null
  /** How binary frames go out, when core takes them. */
  private binarySender: ((frame: Uint8Array<ArrayBuffer>) => boolean) | null = null
  /** How preview binary frames (`http.data`, `ws.message`) go out, when core takes them. */
  private previewBinarySender: ((frame: Uint8Array<ArrayBuffer>) => boolean) | null = null
  /** Current outbound socket backpressure in bytes. */
  private bufferedBytes: (() => number) | null = null
  /** Handler for binary `ws.send` frames sent from core to daemon. */
  private wsSendBinaryHandler: ((id: string, data: Uint8Array, binary: boolean) => void) | null = null

  on<M extends DaemonMethod>(method: M, handler: Handler<M>) {
    this.handlers.set(method, handler as (params: unknown) => Promise<unknown>)
  }

  onNotify<N extends DaemonNotification>(method: N, handler: NotificationHandler<N>) {
    this.notificationHandlers.set(method, handler as (params: unknown) => void)
  }

  /** Called when the link to core drops: core has forgotten anything in flight. */
  onDisconnect(listener: () => void) {
    this.disconnectListeners.add(listener)
  }

  /** Whether there's a link to core right now. */
  get linked() {
    return this.sender !== null
  }

  /** Whether core starts the desktop when asked (`desktop.start`): from its welcome. */
  desktopStart = false

  /** Whether core gives out links to this sandbox's ports (`preview.link`): from its welcome. */
  previewLinks = false

  /** Sends an event to core. False when there's no link to send it on. */
  emit<E extends DaemonEvent>(event: E, data: DaemonEvents[E]) {
    return this.sender?.(event, data) ?? false
  }

  /** Registers the handler for binary `ws.send` frames from core. */
  onWsBinary(handler: (id: string, data: Uint8Array, binary: boolean) => void) {
    this.wsSendBinaryHandler = handler
  }

  /** Dispatches a binary `ws.send` frame from core. */
  notifyWsBinary(id: string, data: Uint8Array, binary: boolean) {
    if (!this.previewBinarySender) return
    try {
      this.wsSendBinaryHandler?.(id, data, binary)
    } catch {
      // Dropped, like any notification.
    }
  }

  /** A shell's output: a binary frame where core takes them, else base64 in an event. */
  emitTerminalData(id: string, data: Uint8Array) {
    if (this.binarySender) return this.binarySender(encodeTerminalData(id, data))
    return this.emit('terminal.data', { id, data: Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64') })
  }

  /** An HTTP preview response body chunk: raw binary frame when core supports it, else base64 JSON. */
  emitHttpData(id: string, data: Uint8Array) {
    if (this.previewBinarySender) return this.previewBinarySender(encodeHttpData(id, data))
    return this.emit('http.data', { id, data: Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64') })
  }

  /** A preview/desktop WebSocket message: raw binary frame when core supports it, else base64 JSON. */
  emitWsMessage(id: string, data: Uint8Array, binary: boolean) {
    // An oversized frame would disconnect every preview, agent and terminal on this link.
    if (data.byteLength > maxPreviewMessageBytes(!!this.previewBinarySender)) {
      this.emit('ws.close', { id, code: 1009, reason: 'Preview message too large' })
      return false
    }
    if (this.previewBinarySender) return this.previewBinarySender(encodeWsMessage(id, data, binary))
    return this.emit('ws.message', {
      id,
      data: Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('base64'),
      binary,
    })
  }

  /** Current outbound WebSocket buffered bytes (for stream backpressure). */
  get bufferedAmount() {
    return this.bufferedBytes?.() ?? 0
  }

  /** For the connection: how events (and binary frames, if core takes them) go out, or null while disconnected. */
  attach(
    sender: ((event: string, data: unknown) => boolean) | null,
    binarySender: ((frame: Uint8Array<ArrayBuffer>) => boolean) | null = null,
    previewBinarySender: ((frame: Uint8Array<ArrayBuffer>) => boolean) | null = null,
    bufferedBytes: (() => number) | null = null,
  ) {
    this.sender = sender
    this.binarySender = sender ? binarySender : null
    this.previewBinarySender = sender ? previewBinarySender : null
    this.bufferedBytes = sender ? bufferedBytes : null
    if (!sender) for (const listener of this.disconnectListeners) listener()
  }

  /** Runs a method and returns what to answer with. Never throws. */
  async call(method: string, params: unknown): Promise<{ ok: true; result: unknown } | { ok: false; error: DaemonError }> {
    const handler = this.handlers.get(method)
    if (!handler) return { ok: false, error: { code: 'unknown_method', message: `Unknown method "${method}".` } }
    try {
      return { ok: true, result: await handler(params) }
    } catch (error) {
      if (error instanceof MethodError) return { ok: false, error: { code: error.code, message: error.message } }
      return { ok: false, error: { code: 'failed', message: error instanceof Error ? error.message : String(error) } }
    }
  }

  notify(method: string, params: unknown) {
    try {
      this.notificationHandlers.get(method)?.(params)
    } catch {
      // Nobody is waiting on a notification: a bad one is dropped.
    }
  }
}
