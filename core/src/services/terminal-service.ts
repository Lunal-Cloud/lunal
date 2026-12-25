import { randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { DAEMON_TERMINAL_PATH, TerminalPacer } from '@lunal/shared'
import { WebSocketServer, type RawData, type WebSocket } from 'ws'
import { z } from 'zod'
import { clerkEnabled, env } from '../config/env.js'
import { clerk } from '../lib/clerk.js'
import { terminalTicket } from '../lib/crypto.js'
import { HttpError } from '../lib/http-error.js'
import { authorizedPartiesFor, isAllowedOrigin, isNativeAzp, isNativeSocket } from '../lib/origins.js'
import { prisma } from '../lib/prisma.js'
import { callDaemon, daemonStatus, daemonTokenVersion, followDaemon, notifyDaemon, waitForDaemon } from './daemon-gateway.js'
import { ensureDaemon } from './daemon-service.js'
import { freshenGitLogin } from './git-login.js'
import { daemonSocketUrl, getSandboxBrowserUrl, sandboxToucher, withSandboxAwake } from './sandbox-service.js'
import { liveSharedVars } from './sandbox-vars.js'
import { taskSandbox } from './task-service.js'
import { getOrProvisionUser } from './user-service.js'

/*
 * Interactive terminals: browser (xterm.js) ⇄ WebSocket ⇄ here ⇄ the
 * sandbox's daemon, which runs the shell in a PTY.
 *
 * A shell outlives the WebSocket: leaving the page, a refresh or a dropped
 * connection only detaches it, so a dev server running in it keeps running.
 * The browser names its terminal (`terminal`, a UUID it remembers), and
 * connecting with a name that's still alive reattaches: the recent output is
 * replayed first, then it goes live. Only an explicit `close`, the shell
 * exiting, its sandbox ending, or sitting detached for DETACHED_TTL_MS ends
 * one. Shells live in the sandbox's daemon, which keeps them (and their recent
 * output) through a lost link: when the daemon dials back, or core restarts,
 * a shell is picked up again and its output replayed. Only the registry here
 * is in memory.
 *
 * Browsers can't set headers on a WebSocket, so the Clerk token arrives as
 * the first message and is verified exactly like an HTTP request's.
 *
 * Client → server (text, JSON):
 *   { type: 'auth', token, terminal, cols, rows, wake?, flow?, direct? }   first message, within AUTH_TIMEOUT_MS;
 *                                                  wake: the person is active, so a sandbox Lunal saved and
 *                                                  removed may be brought back (else a reconnect leaves it be);
 *                                                  flow: it acks what it draws, so output is paced (TerminalPacer);
 *                                                  direct: it can take the shell straight from the daemon
 *   { type: 'input', data }                         keystrokes / paste
 *   { type: 'ack', bytes }                          this much more output drawn (with flow)
 *   { type: 'resize', cols, rows }
 *   { type: 'direct-off' }                          the daemon's straight link failed or dropped: back to this one
 *   { type: 'close' }                               kill the shell (closing the socket only detaches)
 * Server → client:
 *   binary frames                         terminal output
 *   { type: 'ready' } | { type: 'exit', code } | { type: 'error', message, code? }   code 'taken': another window has it now
 *   { type: 'reconnecting' }              the sandbox's link dropped; 'reset' + output + 'ready' follow when it's back
 *   { type: 'reset' }                     clear the screen: the output that follows is the shell's whole recent history
 *   { type: 'direct', url, ticket }       the shell can be had straight from the daemon (DAEMON_TERMINAL_PORT in @lunal/shared)
 *   { type: 'switched' }                  output now comes that way: none more here
 */

const PATH = /^\/api\/tasks\/([^/?]{1,64})\/terminal$/
const AUTH_TIMEOUT_MS = 10_000
const MAX_MESSAGE_BYTES = 64 * 1024
const MAX_TERMINALS_PER_USER = 10
/** A ping this often keeps proxies and tunnels from dropping an idle terminal. */
const KEEPALIVE_MS = 25_000
/** Recent output kept per shell, replayed to whoever reattaches. */
const MAX_BUFFER_BYTES = 512 * 1024
/** How long a shell nobody is attached to keeps running. */
const DETACHED_TTL_MS = 8 * 60 * 60_000

const size = { cols: z.number().int().min(10).max(500), rows: z.number().int().min(5).max(200) }
const clientMessage = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('auth'),
    token: z.string().min(1).max(8192),
    terminal: z.uuid(),
    wake: z.boolean().optional(),
    flow: z.boolean().optional(),
    direct: z.boolean().optional(),
    ...size,
  }),
  z.object({ type: z.literal('direct-off') }),
  z.object({
    type: z.literal('ack'),
    bytes: z
      .number()
      .int()
      .min(0)
      .max(1 << 30),
  }),
  z.object({ type: z.literal('input'), data: z.string().max(MAX_MESSAGE_BYTES) }),
  z.object({ type: z.literal('resize'), ...size }),
  z.object({ type: z.literal('close') }),
])

/**
 * A shell's output from the daemon: bytes in a binary frame, or base64 from a
 * daemon older than those. Checked by hand: it's the busiest stream there is.
 */
const outputOf = (data: unknown, id: string): Buffer | null => {
  if (typeof data !== 'object' || data === null || (data as { id?: unknown }).id !== id) return null
  const bytes = (data as { data?: unknown }).data
  if (bytes instanceof Uint8Array) return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return typeof bytes === 'string' ? Buffer.from(bytes, 'base64') : null
}

/** The shell an event from the daemon is about. */
const shellOf = (data: unknown) => (typeof data === 'object' && data !== null ? (data as { id?: unknown }).id : undefined)

// From the daemon: checked before use.
const exitEvent = z.object({ id: z.string(), code: z.number().int().nullable() })

/** A running shell, whether or not a browser is attached to it. */
interface Shell {
  /** The browser's name for it, and its id on the daemon. */
  id: string
  userId: string
  taskId: string
  sandboxId: string | null
  /** Linked to the daemon's shell, and listening to it. False while the daemon's link is down. */
  linked: boolean
  /** Ended: nothing more to do with it. */
  dead: boolean
  /** Settles once the shell is first open (or failed to be). */
  ready: Promise<void>
  /** A link being made, shared by whoever asks meanwhile. */
  linking: Promise<void> | null
  /** The size it was last given, to pick it up again at. */
  cols: number
  rows: number
  /** Recent output. */
  chunks: Buffer[]
  bytes: number
  /** The browser attached to it, if any. */
  socket: WebSocket | null
  /** Paces output to that browser, when it acks what it draws. */
  pacer: TerminalPacer | null
  /** That browser was offered the shell straight from the daemon. */
  offeredTo: WebSocket | null
  /** …and takes its output that way now: none is sent from here. */
  direct: boolean
  unfollow: (() => void) | null
  /** Typing keeps a sandbox that pauses when idle awake. */
  touch: (() => void) | null
  /** Ends it if nobody comes back. */
  expiry: ReturnType<typeof setTimeout> | null
}

const shells = new Map<string, Shell>()
/** Live shells per user (attached or not). */
const openByUser = new Map<string, number>()
/** How long a lost daemon link gets to come back by itself before the browser is told. */
const RELINK_WAIT_MS = 2 * 60_000

const send = (socket: WebSocket, message: object) => {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message))
}

/** Sends a final status message and closes. */
const fail = (socket: WebSocket, message: string, code?: 'taken') => {
  send(socket, { type: 'error', message, code })
  socket.close(1008, 'error')
}

/** Same checks as requireAuth, for a token that didn't come in a header. `native`: it may be the mobile app's, whose tokens name no origin. */
const authenticate = async (token: string, origin: string | undefined, native: boolean) => {
  if (!clerkEnabled) return null
  const state = await clerk.authenticateRequest(
    new Request('http://localhost/api/terminal', { headers: { authorization: `Bearer ${token}` } }),
    { authorizedParties: native ? [] : authorizedPartiesFor(origin), acceptsToken: 'session_token' },
  )
  const auth = state.toAuth()
  if (!auth?.isAuthenticated || !auth.userId) return null
  if (native && !isNativeAzp(auth.sessionClaims.azp, origin)) return null
  const user = await getOrProvisionUser(auth.userId)
  if (!user || user.blocked || !user.emailVerified) return null
  return user
}

const errorMessage = (error: unknown) => (error instanceof HttpError ? error.message : 'Couldn’t open a terminal in this sandbox.')

/**
 * Points a shell at its task's current sandbox when the task has moved to a
 * new one (its last was saved and replaced): the shell is picked up there,
 * where it was opened again with its output, or a new one opens. True if it moved.
 */
const moveToCurrentSandbox = async (shell: Shell, wake = false) => {
  const current = wake
    ? (await taskSandbox(shell.userId, shell.taskId, { wait: true })).id
    : (await prisma.task.findUnique({ where: { id: shell.taskId }, select: { sandboxId: true } }))?.sandboxId
  if (!current || current === shell.sandboxId) return false
  shell.unfollow?.()
  shell.unfollow = null
  shell.linked = false
  shell.sandboxId = current
  shell.touch = await sandboxToucher(shell.userId, current)
  return true
}

/** Starts the countdown to ending a shell nobody is attached to. */
const scheduleExpiry = (shell: Shell) => {
  if (shell.expiry) clearTimeout(shell.expiry)
  shell.expiry = setTimeout(() => destroyShell(shell), DETACHED_TTL_MS)
  shell.expiry.unref()
}

/** Ends a shell: closes it on the daemon (unless that's what ended it) and lets go of whoever is attached. */
const destroyShell = (shell: Shell, notice?: string) => {
  if (shell.dead) return
  shell.dead = true
  if (shell.expiry) clearTimeout(shell.expiry)
  shell.expiry = null
  shell.unfollow?.()
  shell.unfollow = null
  if (shell.linked && shell.sandboxId) void callDaemon(shell.sandboxId, 'terminal.close', { id: shell.id }).catch(() => {})
  shell.linked = false
  if (shells.get(shell.id) === shell) shells.delete(shell.id)
  const open = (openByUser.get(shell.userId) ?? 1) - 1
  if (open > 0) openByUser.set(shell.userId, open)
  else openByUser.delete(shell.userId)
  const socket = shell.socket
  shell.socket = null
  shell.pacer = null
  shell.offeredTo = null
  shell.direct = false
  if (socket && notice) fail(socket, notice)
  else socket?.close(1000, 'closed')
}

/** Replaces what's kept (and what the attached browser shows) with the daemon's own record of the shell's output. */
const replay = (shell: Shell, data: Buffer, notice = '') => {
  const note = notice ? Buffer.from(`\r\n\x1b[2m${notice}\x1b[0m\r\n`) : null
  shell.chunks = note ? [data, note] : [data]
  shell.bytes = data.length + (note?.length ?? 0)
  if (shell.socket && !shell.direct) resend(shell, shell.socket)
}

/** Clears the browser's screen and sends the shell's recent output again. */
const resend = (shell: Shell, socket: WebSocket) => {
  send(socket, { type: 'reset' })
  shell.pacer?.reset()
  for (const chunk of shell.chunks) {
    socket.send(chunk, { binary: true })
    shell.pacer?.replayed(chunk.length)
  }
}

/** Listens to the sandbox's daemon for this shell's output and its end. */
const follow = (shell: Shell) => {
  shell.unfollow?.()
  shell.unfollow = followDaemon(shell.sandboxId!, {
    onEvent: (event, data) => {
      if (event === 'terminal.data') {
        const chunk = outputOf(data, shell.id)
        if (!chunk) return
        shell.chunks.push(chunk)
        shell.bytes += chunk.length
        while (shell.bytes > MAX_BUFFER_BYTES && shell.chunks.length > 1) shell.bytes -= shell.chunks.shift()!.length
        const socket = shell.socket
        if (shell.direct || socket?.readyState !== socket?.OPEN) return
        if (shell.pacer) shell.pacer.push(chunk)
        else socket?.send(chunk, { binary: true })
      } else if (event === 'terminal.direct') {
        // The browser connected straight to the daemon; all output before this has come here. Once the browser
        // has it all, the rest comes that way.
        const socket = shell.socket
        if (shellOf(data) !== shell.id || !socket || shell.offeredTo !== socket || shell.direct) return
        shell.pacer?.drain()
        shell.direct = true
        send(socket, { type: 'switched' })
      } else if (event === 'terminal.active') {
        // Typed into straight.
        if (shellOf(data) === shell.id) shell.touch?.()
      } else if (event === 'terminal.exit') {
        const parsed = exitEvent.safeParse(data)
        if (!parsed.success || parsed.data.id !== shell.id) return
        shell.linked = false // the daemon already closed it
        if (shell.socket) send(shell.socket, { type: 'exit', code: parsed.data.code })
        destroyShell(shell)
      }
    },
    // The daemon's link dropped (a blip, core restarting, the sandbox pausing). The shell lives on in the sandbox:
    // give the daemon a while to dial back, then pick the shell up again.
    onDisconnect: () => {
      shell.unfollow = null
      shell.linked = false
      if (shell.dead) return
      if (shell.socket) send(shell.socket, { type: 'reconnecting' })
      void (async () => {
        const back = await waitForDaemon(shell.sandboxId!, RELINK_WAIT_MS)
        if (shell.dead || shell.linked) return
        if (back) return void link(shell).catch(() => {})
        // Its sandbox was replaced meanwhile: carry on in the new one.
        if (await moveToCurrentSandbox(shell).catch(() => false)) {
          try {
            await withSandboxAwake(shell.userId, shell.sandboxId!, 60_000, () => ensureDaemon(shell.userId, shell.sandboxId!))
            return void (await link(shell))
          } catch {
            // Told below.
          }
        }
        // It didn't: the browser can retry, which also wakes a paused sandbox.
        if (shell.socket) fail(shell.socket, 'Disconnected from the sandbox.')
      })()
    },
  })
}

/**
 * Links the shell to its sandbox's daemon: opens it, or picks up the one the
 * daemon kept through a lost link or a core restart (replaying its output).
 * One at a time; whoever asks meanwhile shares it.
 */
const link = (shell: Shell): Promise<void> => {
  if (shell.linked) return Promise.resolve()
  shell.linking ??= (async () => {
    await null // so `linking` is set before anything below can finish
    const sandboxId = shell.sandboxId!
    const hadShell = shell.chunks.length > 0
    follow(shell) // before asking, so nothing is missed in between
    try {
      const picked = await callDaemon(sandboxId, 'terminal.attach', { id: shell.id, cols: shell.cols, rows: shell.rows }).catch(
        (error: unknown) => {
          // No such shell (it never existed, or the sandbox restarted), or an older daemon that can't keep them.
          if (error instanceof HttpError && (error.code === 'daemon_not_found' || error.code === 'daemon_unknown_method')) return null
          throw error
        },
      )
      if (picked) {
        shell.linked = true
        replay(shell, Buffer.from(picked.data, 'base64'))
      } else {
        const [sandbox, env] = await Promise.all([
          prisma.sandbox.findUnique({ where: { id: sandboxId }, select: { repoPath: true } }),
          liveSharedVars(sandboxId),
        ])
        await callDaemon(sandboxId, 'terminal.open', {
          id: shell.id,
          cols: shell.cols,
          rows: shell.rows,
          cwd: sandbox?.repoPath ?? undefined,
          env,
        })
        shell.linked = true
        if (hadShell) replay(shell, Buffer.alloc(0), 'The sandbox restarted. This is a new shell.')
      }
    } catch (error) {
      shell.unfollow?.()
      shell.unfollow = null
      throw error
    } finally {
      shell.linking = null
    }
    if (shell.dead) {
      // Killed while it was linking.
      void callDaemon(sandboxId, 'terminal.close', { id: shell.id }).catch(() => {})
      shell.linked = false
    } else if (shell.socket) send(shell.socket, { type: 'ready' })
  })()
  return shell.linking
}

/** Registers a shell and opens it on the sandbox's daemon in the background. */
/** The shells running in a task's sandbox, for the browser to show tabs for (ones opened for it, on another device). */
export const listTaskTerminals = async (userId: string, taskId: string) => {
  const task = await prisma.task.findFirst({ where: { id: taskId, userId }, select: { sandboxId: true } })
  if (!task) throw new HttpError(404, 'not_found', 'Task not found.')
  // Not woken for this: a sandbox that isn't connected has none to show.
  if (!task.sandboxId || !daemonStatus(task.sandboxId).connected) return []
  const list = await callDaemon(task.sandboxId, 'terminal.list', {}).catch(() => [])
  return list.map(({ id, kind }) => ({ id, kind }))
}

const createShell = (userId: string, taskId: string, id: string, cols: number, rows: number, wake: boolean): Shell => {
  const shell: Shell = {
    id,
    userId,
    taskId,
    sandboxId: null,
    linked: false,
    dead: false,
    ready: Promise.resolve(),
    linking: null,
    cols,
    rows,
    chunks: [],
    bytes: 0,
    socket: null,
    pacer: null,
    offeredTo: null,
    direct: false,
    unfollow: null,
    touch: null,
    expiry: null,
  }
  shells.set(id, shell)
  openByUser.set(userId, (openByUser.get(userId) ?? 0) + 1)
  scheduleExpiry(shell)

  shell.ready = (async () => {
    const task = await prisma.task.findFirst({ where: { id: taskId, userId }, include: { sandbox: true } })
    if (!task) throw new HttpError(404, 'not_found', 'Task not found.')
    const live = task.sandbox && task.sandbox.status !== 'TERMINATED' && task.sandbox.status !== 'ERROR' ? task.sandbox : null
    // Saved and removed while idle: brought back if the person is there, else left asleep.
    if (!live && !wake) throw new HttpError(409, 'sandbox_asleep', 'The sandbox is asleep.')
    const sandbox = live ?? (await taskSandbox(userId, taskId, { wait: true }))

    // Wakes it if paused and gets its daemon connected, before the shell opens.
    await withSandboxAwake(userId, sandbox.id, 60_000, () => ensureDaemon(userId, sandbox.id))
    shell.touch = await sandboxToucher(userId, sandbox.id)
    if (shell.dead) return
    shell.sandboxId = sandbox.id
    await link(shell)
  })()
  // Nobody may be attached to hear it: a shell that couldn't open is just gone.
  shell.ready.catch((error: unknown) => {
    if (!(error instanceof HttpError)) console.error('[terminal]', taskId, error)
    destroyShell(shell)
  })
  return shell
}

const handleConnection = (socket: WebSocket, taskId: string, origin: string | undefined, native: boolean) => {
  /** The shell this browser is attached to. */
  let attached: Shell | null = null
  let starting = false

  const authTimer = setTimeout(() => fail(socket, 'Authentication timed out.'), AUTH_TIMEOUT_MS)
  // Idle connections get dropped by proxies and tunnels; a ping now and then keeps this one open.
  const keepalive = setInterval(() => {
    if (socket.readyState === socket.OPEN) socket.ping()
  }, KEEPALIVE_MS)
  keepalive.unref()

  /** Offers this browser the shell straight from the daemon, where the sandbox's provider has a URL for its port. */
  const offerDirect = async (shell: Shell) => {
    const sandboxId = shell.sandboxId
    const daemon = sandboxId ? daemonStatus(sandboxId) : null
    if (!sandboxId || !daemon?.connected || !daemon.terminalPort) return
    const base = await getSandboxBrowserUrl(shell.userId, sandboxId, daemon.terminalPort).catch(() => null)
    // The daemon that will check the ticket: it may have changed while the URL was fetched.
    const version = daemonTokenVersion(sandboxId)
    if (!base || version === undefined || shell.dead || shell.socket !== socket || shell.sandboxId !== sandboxId) return
    shell.offeredTo = socket
    send(socket, { type: 'direct', url: daemonSocketUrl(base, DAEMON_TERMINAL_PATH), ticket: terminalTicket(sandboxId, version, shell.id) })
  }

  /** Hands the shell to this browser: replays what it has missed, then goes live. */
  const attach = async (shell: Shell, cols: number, rows: number, wake: boolean, flow: boolean, direct: boolean) => {
    try {
      await shell.ready
      // Its sandbox may have paused or its link dropped since: wake it and pick the shell up again.
      if (!shell.linked && !shell.dead) {
        await moveToCurrentSandbox(shell, wake)
        await withSandboxAwake(shell.userId, shell.sandboxId!, 60_000, () => ensureDaemon(shell.userId, shell.sandboxId!))
        await link(shell)
      }
      // A push from this terminal logs in with the git helper's token: freshened here if it's getting
      // old, on opening and on coming back to it, maybe hours later.
      if (shell.sandboxId && !shell.dead) await freshenGitLogin(shell.userId, shell.sandboxId)
    } catch (error) {
      return fail(socket, errorMessage(error))
    }
    if (shell.dead) return fail(socket, 'The terminal ended. Open a new one.')
    if (socket.readyState !== socket.OPEN) {
      // This browser left while it started: the shell stays for the next visit.
      if (!shell.socket) scheduleExpiry(shell)
      return
    }
    // One browser at a time: the newest wins.
    const previous = shell.socket
    shell.socket = socket
    attached = shell
    if (shell.expiry) clearTimeout(shell.expiry)
    shell.expiry = null
    if (previous && previous !== socket) fail(previous, 'This terminal was opened in another window.', 'taken')

    shell.offeredTo = null
    shell.direct = false
    shell.pacer = flow
      ? new TerminalPacer({
          send: (chunk) => socket.readyState === socket.OPEN && socket.send(chunk, { binary: true }),
          resync: () => socket.readyState === socket.OPEN && resend(shell, socket),
        })
      : null
    for (const chunk of shell.chunks) {
      socket.send(chunk, { binary: true })
      shell.pacer?.replayed(chunk.length)
    }
    shell.cols = cols
    shell.rows = rows
    notifyDaemon(shell.sandboxId!, 'terminal.resize', { id: shell.id, cols, rows })
    shell.touch?.()
    send(socket, { type: 'ready' })
    if (direct) void offerDirect(shell)
  }

  const start = async (token: string, terminal: string, cols: number, rows: number, wake: boolean, flow: boolean, direct: boolean) => {
    starting = true
    const user = await authenticate(token, origin, native).catch(() => null)
    clearTimeout(authTimer)
    if (!user) return fail(socket, 'Sign in again to use the terminal.')

    // No await between looking and registering, so two connections naming the same terminal share one shell.
    let shell = shells.get(terminal)
    if (shell) {
      if (shell.userId !== user.id || shell.taskId !== taskId) return fail(socket, 'Terminal not found.')
    } else {
      if ((openByUser.get(user.id) ?? 0) >= MAX_TERMINALS_PER_USER)
        return fail(socket, `You can have up to ${MAX_TERMINALS_PER_USER} terminals running. Kill one to open another.`)
      shell = createShell(user.id, taskId, terminal, cols, rows, wake)
    }
    await attach(shell, cols, rows, wake, flow, direct)
  }

  socket.on('message', (raw: RawData, isBinary) => {
    if (isBinary) return
    let parsed
    try {
      parsed = clientMessage.safeParse(JSON.parse(raw.toString()))
    } catch {
      return
    }
    if (!parsed.success) return
    const message = parsed.data

    if (message.type === 'auth') {
      if (!starting) {
        const { token, terminal, cols, rows, wake, flow, direct } = message
        void start(token, terminal, cols, rows, wake ?? false, flow ?? false, direct ?? false)
      }
      return
    }
    const shell = attached
    if (!shell || shell.socket !== socket) return
    if (message.type === 'close') return destroyShell(shell)
    if (message.type === 'ack') return shell.pacer?.ack(message.bytes)
    if (message.type === 'direct-off') {
      // Never switched (a late switch is ignored), or switched and dropped: from here again, screen and all.
      shell.offeredTo = null
      if (!shell.direct) return
      shell.direct = false
      return resend(shell, socket)
    }
    if (message.type === 'resize') {
      shell.cols = message.cols
      shell.rows = message.rows
    }
    if (!shell.linked || !shell.sandboxId) return
    if (message.type === 'input') {
      notifyDaemon(shell.sandboxId, 'terminal.input', { id: shell.id, data: message.data })
      shell.touch?.()
    } else if (message.type === 'resize')
      notifyDaemon(shell.sandboxId, 'terminal.resize', { id: shell.id, cols: message.cols, rows: message.rows })
  })

  socket.on('close', () => {
    clearTimeout(authTimer)
    clearInterval(keepalive)
    // Only detaches: the shell keeps running for the next visit.
    const shell = attached
    if (shell && shell.socket === socket) {
      shell.socket = null
      shell.pacer = null
      shell.offeredTo = null
      shell.direct = false
      if (!shell.dead) scheduleExpiry(shell)
    }
  })
  socket.on('error', () => socket.terminate())
}

/**
 * Terminal WebSockets. `handleUpgrade` takes the HTTP upgrades for terminal
 * paths and returns false for anything else, so other WebSocket routes can
 * share the server.
 */
export const createTerminalServer = () => {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES })

  const handleUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const match = PATH.exec(req.url?.split('?')[0] ?? '')
    if (!match) return false
    // Cross-site WebSocket hijacking: only our own web origins and the mobile app may connect.
    const origin = req.headers.origin
    const native = isNativeSocket(origin, req.headers.host, req.headers['x-forwarded-host'])
    if (!isAllowedOrigin(origin) && !native) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n')
      socket.destroy()
      return true
    }
    wss.handleUpgrade(req, socket, head, (ws) => handleConnection(ws, match[1]!, origin, native))
    return true
  }

  return { wss, handleUpgrade }
}
