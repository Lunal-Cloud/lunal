import {
  encodeSocketData,
  encodeTerminalData,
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

  /** Whether core takes sockets' messages as binary frames: from its welcome. */
  binarySockets = false

  /** Whether core starts the desktop when asked (`desktop.start`): from its welcome. */
  desktopStart = false

  /** Whether core gives out links to this sandbox's ports (`preview.link`): from its welcome. */
  previewLinks = false

  /** Sends an event to core. False when there's no link to send it on. */
  emit<E extends DaemonEvent>(event: E, data: DaemonEvents[E]) {
    return this.sender?.(event, data) ?? false
  }

  /** A shell's output: a binary frame where core takes them, else base64 in an event. */
  emitTerminalData(id: string, data: Uint8Array) {
    if (this.binarySender) return this.binarySender(encodeTerminalData(id, data))
    return this.emit('terminal.data', { id, data: Buffer.from(data).toString('base64') })
  }

  /** A message from a socket core opened (`ws.open`): a binary frame where core takes them, else base64 in an event. */
  emitSocketData(id: string, data: Uint8Array, binary: boolean) {
    if (this.binarySender && this.binarySockets) return this.binarySender(encodeSocketData(id, data, binary))
    return this.emit('ws.message', { id, data: Buffer.from(data).toString('base64'), binary })
  }

  /** For the connection: how events (and binary frames, if core takes them) go out, or null while disconnected. */
  attach(
    sender: ((event: string, data: unknown) => boolean) | null,
    binarySender: ((frame: Uint8Array<ArrayBuffer>) => boolean) | null = null,
  ) {
    this.sender = sender
    this.binarySender = sender ? binarySender : null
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
