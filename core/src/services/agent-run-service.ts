import { emptyRun, finalReply, foldRun, mergeLimits, type AccessMode, type AgentEvent, type AgentEventEnvelope, type AgentCommand, type AgentLimits, type AgentModel, type PromptPart, type RequestReply, type RunState, type SteerShown } from '@lunal/shared'
import { randomUUID } from 'node:crypto'
import type { Prisma, ProviderCredential } from '../generated/prisma/client.js'
import { HttpError } from '../lib/http-error.js'
import { prisma } from '../lib/prisma.js'
import { agentSetup, getCredential, keepRefreshedLogin, requireAgent, revealCredentials } from './credential-service.js'
import { callDaemon, followDaemon, notifyDaemon, waitForDaemon } from './daemon-gateway.js'
import { callSandbox, ensureDaemon } from './daemon-service.js'
import { sandboxToucher } from './sandbox-service.js'
import { markSetup, setupKey, type SandboxSetup } from './sandbox-setup.js'
import { liveSharedVars } from './sandbox-vars.js'
import { timeEnd, timeMark } from '../lib/timing.js'

/*
 * Agent runs, from core's side. The daemon runs the agent and numbers what
 * it reports; core folds those events into the run (the same foldRun the web
 * app uses), saves it on the reply message a few times a second, and passes
 * each event on to whoever is watching the chat. If the link to the daemon
 * drops, it catches up from the last event it saw: the run doesn't stop for
 * that, nor for core restarting.
 *
 * What the user sends while a run works steers it (steerChat): the daemon
 * hands it to the agent, and it shows in the run as a step of its own.
 */

/** How often a running reply is written to the database. */
const SAVE_EVERY_MS = 1_000
/** How long to wait for a dropped daemon to come back before giving up on the run. */
const RECONNECT_FOR_MS = 3 * 60_000
const INSTALL_TIMEOUT_MS = 5 * 60_000
/**
 * How often a live run counts as use of its sandbox, events or not, so one
 * that pauses when idle doesn't pause under a quiet agent. Under the shortest
 * idle timeout (1 minute); the provider still hears about it once a minute at most.
 */
const HEARTBEAT_MS = 30_000

/** What a chat's watchers hear: `started` with the run so far, then each event, then `closed`. */
export type RunListener = (event: AgentEvent | { type: 'started'; messageId: string; state: RunState } | { type: 'closed' }) => void

interface LiveRun {
  runId: string
  userId: string
  taskId: string
  chatId: string
  messageId: string
  sandboxId: string
  /** The agent key the run uses, where known (a run picked up after a restart looks it up). */
  agentCredentialId?: string
  state: RunState
  /** The daemon's number for the last event applied. */
  seq: number
  listeners: Set<RunListener>
  startedAt: number
  saveTimer: ReturnType<typeof setTimeout> | null
  unfollow: () => void
  touch: () => void
  /** Keeps the sandbox awake for as long as the run lasts. */
  heartbeat: ReturnType<typeof setInterval>
  catchingUp: Promise<void> | null
  ended: boolean
  /** The daemon has the run (agent.start answered): steers can go to it. */
  started: boolean
  /** What the run's end does to the chat and the task. */
  onEnd: (outcome: { status: 'DONE' | 'FAILED'; content: string; error: string | null; durationMs: number }) => Promise<unknown>
}

const runs = new Map<string, LiveRun>()
const byChat = new Map<string, string>()
/**
 * Watchers of chats whose reply has no run yet (its sandbox and agent are
 * still being readied), by chat: they join the run when it starts.
 */
const awaiting = new Map<string, Set<RunListener>>()

const awaitRun = (chatId: string, listener: RunListener) => {
  let waiting = awaiting.get(chatId)
  if (!waiting) awaiting.set(chatId, (waiting = new Set()))
  waiting.add(listener)
}

const stopAwaiting = (chatId: string, listener: RunListener) => {
  const waiting = awaiting.get(chatId)
  waiting?.delete(listener)
  if (waiting && !waiting.size) awaiting.delete(chatId)
}

export const liveRunForChat = (chatId: string) => {
  const runId = byChat.get(chatId)
  return runId ? runs.get(runId) : undefined
}

const save = (run: LiveRun) =>
  prisma.taskMessage
    .update({ where: { id: run.messageId }, data: { run: run.state as unknown as Prisma.InputJsonValue } })
    .catch(() => {})

const scheduleSave = (run: LiveRun) => {
  if (run.saveTimer) return
  run.saveTimer = setTimeout(() => {
    run.saveTimer = null
    void save(run)
  }, SAVE_EVERY_MS)
}

const finish = async (run: LiveRun) => {
  if (run.ended) return
  run.ended = true
  run.unfollow()
  clearInterval(run.heartbeat)
  if (run.saveTimer) clearTimeout(run.saveTimer)
  const state = run.state
  const failed = state.status === 'failed'
  await prisma.taskMessage
    .update({ where: { id: run.messageId }, data: { run: state as unknown as Prisma.InputJsonValue } })
    .catch(() => {})
  await run.onEnd({
    status: failed ? 'FAILED' : 'DONE',
    content: finalReply(state),
    error: failed ? (state.error ?? 'The agent couldn’t finish.') : null,
    durationMs: Date.now() - run.startedAt,
  })
  for (const listener of run.listeners) listener({ type: 'closed' })
  run.listeners.clear()
  runs.delete(run.runId)
  if (byChat.get(run.chatId) === run.runId) byChat.delete(run.chatId)
}

/** Ends the run on our side when the daemon can't tell us how it ended. */
const abandon = (run: LiveRun, error: string) => {
  if (run.ended) return
  apply(run, { type: 'run.end', runId: run.runId, at: Date.now(), result: 'failed', error })
}

const apply = (run: LiveRun, event: AgentEvent) => {
  if (run.ended) return
  if (event.type === 'run.start') timeMark(run.messageId, 'agent-started')
  else if (event.type === 'step.open' || event.type === 'step.stream' || event.type === 'run.end') timeEnd(run.messageId, `first-output(${event.type})`)
  run.state = foldRun(run.state, event)
  for (const listener of run.listeners) listener(event)
  run.touch()
  if (event.type === 'run.session') {
    void prisma.taskChat.update({ where: { id: run.chatId }, data: { agentSessionId: event.sessionId } }).catch(() => {})
  }
  if (event.type === 'limits') void saveLimits(run, event.limits)
  if (event.type === 'models') void saveModels(run, event.models)
  if (event.type === 'commands') void saveCommands(run, event.commands)
  if (event.type === 'run.end') return finish(run)
  scheduleSave(run)
}

/** Keeps the account's latest usage limits on the agent key, for Settings to show. */
/** The agent key a run uses. */
const keyOf = async (run: LiveRun) => {
  run.agentCredentialId ??= await prisma.taskChat
    .findUnique({ where: { id: run.chatId }, select: { agentCredentialId: true, task: { select: { agentCredentialId: true } } } })
    .then((chat) => chat?.agentCredentialId ?? chat?.task.agentCredentialId ?? undefined)
  return run.agentCredentialId
}

/** Keeps the agent's own model list on its key, for the model picker. */
const saveModels = async (run: LiveRun, models: AgentModel[]) => {
  try {
    const id = await keyOf(run)
    if (id) await prisma.providerCredential.update({ where: { id }, data: { models: models.slice(0, 500) as unknown as Prisma.InputJsonValue } })
  } catch {
    // A convenience, like limits.
  }
}

/** Keeps the agent's slash commands on its key, for the prompt box. */
const saveCommands = async (run: LiveRun, commands: AgentCommand[]) => {
  try {
    const id = await keyOf(run)
    if (id) await prisma.providerCredential.update({ where: { id }, data: { commands: commands.slice(0, 500) as unknown as Prisma.InputJsonValue } })
  } catch {
    // A convenience, like models.
  }
}

const saveLimits = async (run: LiveRun, limits: AgentLimits) => {
  try {
    const id = await keyOf(run)
    if (!id) return
    const credential = await prisma.providerCredential.findUnique({ where: { id }, select: { limits: true } })
    if (!credential) return
    const merged = mergeLimits(credential.limits as AgentLimits | null, limits)
    await prisma.providerCredential.update({ where: { id }, data: { limits: merged as unknown as Prisma.InputJsonValue } })
  } catch {
    // Limits are a convenience; a failed save is no reason to disturb the run.
  }
}

/** Applies the daemon's events in order; a gap means some were missed, so catch up. */
const receive = (run: LiveRun, envelope: AgentEventEnvelope) => {
  if (envelope.event.runId !== run.runId || envelope.seq <= run.seq) return
  if (envelope.seq > run.seq + 1) return void catchUp(run)
  run.seq = envelope.seq
  apply(run, envelope.event)
}

/** Asks the daemon for everything after the last event applied. */
const catchUp = (run: LiveRun): Promise<void> => {
  if (run.catchingUp) return run.catchingUp
  run.catchingUp = (async () => {
    try {
      const { events } = await callDaemon(run.sandboxId, 'agent.replay', { runId: run.runId, after: run.seq })
      for (const envelope of events) receive(run, envelope)
    } catch (error) {
      if (error instanceof HttpError && error.code === 'not_found') abandon(run, 'The sandbox restarted, and the run with it. Send the message again.')
    } finally {
      run.catchingUp = null
    }
  })()
  return run.catchingUp
}

/** Follows the sandbox's daemon for this run's events, and comes back after it drops. */
const follow = (run: LiveRun) => {
  run.unfollow = followDaemon(run.sandboxId, {
    onEvent: (name, data) => {
      if (name === 'agent.event') receive(run, data as AgentEventEnvelope)
      if (name === 'agent.login') void keepRefreshedLogin(run.userId, data as { id: string; content: string }).catch(() => {})
    },
    onDisconnect: () => {
      if (run.ended) return
      void (async () => {
        const deadline = Date.now() + RECONNECT_FOR_MS
        while (!run.ended && Date.now() < deadline) {
          // The daemon dials back on its own; nudge it too, in case the sandbox paused.
          if (await waitForDaemon(run.sandboxId, 10_000)) break
          await ensureDaemon(run.userId, run.sandboxId).catch(() => {})
        }
        if (run.ended) return
        if (Date.now() >= deadline) return abandon(run, 'Lost the sandbox while the agent was working.')
        follow(run)
        await catchUp(run)
      })()
    },
  })
}

const track = async (
  input: Omit<LiveRun, 'state' | 'seq' | 'listeners' | 'saveTimer' | 'unfollow' | 'touch' | 'heartbeat' | 'catchingUp' | 'ended' | 'started'> & { state?: RunState },
) => {
  const touch = await sandboxToucher(input.userId, input.sandboxId).catch(() => () => {})
  const run: LiveRun = {
    ...input,
    state: input.state ?? emptyRun(input.runId, Date.now()),
    seq: 0,
    listeners: new Set(),
    saveTimer: null,
    unfollow: () => {},
    touch,
    heartbeat: setInterval(touch, HEARTBEAT_MS).unref(),
    catchingUp: null,
    ended: false,
    started: false,
  }
  runs.set(run.runId, run)
  byChat.set(run.chatId, run.runId)
  // Whoever waited on the chat's reply to start: this is it.
  const waiting = awaiting.get(run.chatId)
  awaiting.delete(run.chatId)
  for (const listener of waiting ?? []) {
    run.listeners.add(listener)
    listener({ type: 'started', messageId: run.messageId, state: run.state })
  }
  follow(run)
  return run
}

export interface StartAgentInput {
  userId: string
  taskId: string
  chatId: string
  messageId: string
  sandboxId: string
  /** What's already done in the sandbox (its row's `setup`): an agent known installed isn't checked again. */
  setup?: SandboxSetup
  cwd: string
  agentCredentialId: string
  sessionId: string | null
  /**
   * The prompt and the pictures sent with it. May still be on its way (its
   * files being written into the sandbox): the agent is readied meanwhile.
   */
  message: Promise<{ prompt: string; images?: { mime: string; base64: string }[] }>
  model: string | null
  effort: string | null
  access: AccessMode
  setPhase: (phase: string) => Promise<unknown>
  onEnd: LiveRun['onEnd']
  /** The message was stopped before the agent started: it isn't started then. */
  cancelled?: () => boolean
}

/**
 * Starts a run, waiting while the daemon still winds down one that was just
 * stopped (it answers "busy" until the agent has let go).
 */
const startWhenFree = async <T>(start: () => Promise<T>): Promise<T> => {
  const deadline = Date.now() + 20_000
  for (;;) {
    try {
      return await start()
    } catch (error) {
      if (!(error instanceof HttpError && error.code === 'daemon_busy') || Date.now() > deadline) throw error
      await new Promise((resolve) => setTimeout(resolve, 300))
    }
  }
}

/**
 * Agents that may not get their session back (no session loading, or it
 * lives where a restore can't reach): they're given the conversation as text
 * with the prompt if it doesn't load. The others always resume from their own files.
 */
const HISTORY_FALLBACK = new Set<string>(['acp', 'gemini', 'goose', 'kimi', 'kiro', 'muse'])
const HISTORY_MESSAGES = 40
const HISTORY_CHARS = 40_000

/** The chat's conversation as text, but for the messages left out (this one's), newest kept when it's long. */
export const chatHistory = async (chatId: string, leaveOut: string[]) => {
  const messages = await prisma.taskMessage.findMany({
    where: { chatId, id: { notIn: leaveOut }, content: { not: '' } },
    orderBy: { createdAt: 'desc' },
    take: HISTORY_MESSAGES,
    select: { role: true, content: true, run: true },
  })
  let text = ''
  for (const message of messages) {
    // What the user said while a reply worked (its steers) comes before that reply.
    const steers = message.role === 'AGENT' ? ((message.run as RunState | null)?.steps ?? []).flatMap((step) => (step.kind === 'steer' && step.text.trim() ? [`User: ${step.text.trim()}\n\n`] : [])) : []
    const lines = `${steers.join('')}${message.role === 'USER' ? 'User' : 'Assistant'}: ${message.content.trim()}\n\n`
    if (text.length + lines.length > HISTORY_CHARS) break
    text = lines + text
  }
  return text.trim() || undefined
}

/** Agents found installed in a sandbox ("sandboxId:kind"): asked once per sandbox, not on every message. */
const installedIn = new Set<string>()

/** Installs the key's agent in the sandbox unless it's there already. */
export const ensureAgentInstalled = async (input: {
  userId: string
  sandboxId: string
  credential: ProviderCredential
  /** What's already done in the sandbox (its row's `setup`). */
  setup?: SandboxSetup
  /** Called before a fresh install, which takes a while. */
  onInstall?: (name: string) => Promise<unknown>
}) => {
  const agent = requireAgent(input.credential.provider)
  const { runtime } = agent
  await runtime.prepare?.()
  const credentials = revealCredentials(input.credential)
  const forCredentials = (value: string | ((c: typeof credentials) => string)) => (typeof value === 'function' ? value(credentials) : value)

  const installedKey = `${input.sandboxId}:${runtime.kind}:${runtime.installed ? forCredentials(runtime.installed) : ''}`
  // Hashed: the check may carry a key.
  const noted = `agent:${setupKey(installedKey)}`
  const check = installedIn.has(installedKey) || input.setup?.[noted]
    ? { exitCode: 0 }
    : await callSandbox(input.userId, input.sandboxId, 'exec', {
        command: runtime.installed ? forCredentials(runtime.installed) : `command -v ${runtime.command} >/dev/null 2>&1`,
        timeoutMs: 15_000,
      })
  if (check.exitCode !== 0) {
    await input.onInstall?.(agent.info.name)
    const install = await callSandbox(input.userId, input.sandboxId, 'exec', { command: forCredentials(runtime.install), timeoutMs: INSTALL_TIMEOUT_MS }, { timeoutMs: INSTALL_TIMEOUT_MS + 10_000 })
    if (install.exitCode !== 0) throw new HttpError(502, 'agent_install_failed', `Couldn’t install ${agent.info.name}: ${(install.stderr || install.stdout).trim().slice(-500)}`)
  }
  if (!installedIn.has(installedKey) && !input.setup?.[noted]) void markSetup(input.sandboxId, { [noted]: true })
  installedIn.add(installedKey)
}

/** Starts the agent on the prompt in the chat's sandbox. Its run then carries on by itself. */
export const startAgentRun = async (input: StartAgentInput) => {
  // Failing here is handled where it's awaited, below.
  input.message.catch(() => {})
  const credential = await getCredential(input.userId, input.agentCredentialId, 'AGENT')
  timeMark(input.messageId, 'key')
  const agent = requireAgent(credential.provider)
  const { runtime } = agent
  await ensureAgentInstalled({
    userId: input.userId,
    sandboxId: input.sandboxId,
    credential,
    setup: input.setup,
    onInstall: (name) => input.setPhase(`Installing ${name}`),
  })
  timeMark(input.messageId, 'installed')

  // A follow-up goes to the agent already running in the chat: no "Starting" for that.
  const phased = input.setPhase(input.sessionId ? 'Thinking' : `Starting ${agent.info.name}`)
  phased.catch(() => {})
  const runId = input.messageId
  const startedAt = Date.now()
  // Tracked first, so no event can come before we listen.
  const run = await track({
    runId,
    userId: input.userId,
    taskId: input.taskId,
    chatId: input.chatId,
    messageId: input.messageId,
    sandboxId: input.sandboxId,
    agentCredentialId: input.agentCredentialId,
    startedAt,
    onEnd: input.onEnd,
  })
  timeMark(input.messageId, 'tracked')
  try {
    const [history, message, shared] = await Promise.all([
      input.sessionId && HISTORY_FALLBACK.has(runtime.kind) ? chatHistory(input.chatId, [input.messageId]) : undefined,
      input.message,
      liveSharedVars(input.sandboxId),
      phased,
    ])
    timeMark(input.messageId, 'files')
    if (input.cancelled?.()) throw new HttpError(409, 'stopped', 'Stopped.')
    const setup = agentSetup(credential)
    await startWhenFree(() => callSandbox(input.userId, input.sandboxId, 'agent.start', {
      chatId: input.chatId,
      runId,
      agent: runtime.kind,
      cwd: input.cwd,
      ...setup,
      // Shared variables changed since the sandbox was made; the agent's own settings win.
      env: { ...shared, ...setup.env },
      sessionId: input.sessionId ?? undefined,
      history,
      prompt: {
        parts: [{ kind: 'text', text: message.prompt }, ...(message.images ?? []).map((image) => ({ kind: 'image' as const, ...image }))],
        model: input.model ?? undefined,
        effort: input.effort ?? undefined,
        access: input.access,
      },
    }))
    timeMark(input.messageId, 'sent')
  } catch (error) {
    run.ended = true
    run.unfollow()
    clearInterval(run.heartbeat)
    if (run.saveTimer) clearTimeout(run.saveTimer)
    runs.delete(runId)
    if (byChat.get(input.chatId) === runId) byChat.delete(input.chatId)
    // Its watchers wait on: the reply may yet start another way, else its end tells them (closeAwaiting).
    for (const listener of run.listeners) awaitRun(input.chatId, listener)
    run.listeners.clear()
    throw error
  }
  // Stopped while it was starting: the agent stops too, now that it has a run to stop.
  if (run.ended) {
    held.delete(input.messageId)
    notifyDaemon(input.sandboxId, 'agent.input', { chatId: input.chatId, input: { type: 'stop', runId } })
    return
  }
  run.started = true
  await prisma.taskMessage.update({ where: { id: input.messageId }, data: { phase: null, run: run.state as unknown as Prisma.InputJsonValue } })
  // Events that came before the start call returned are already in; anything missed is caught up.
  void catchUp(run)
  // What the user sent while the agent was readied goes to it now, in order.
  void (async () => {
    const waiting = held.get(input.messageId) ?? []
    held.delete(input.messageId)
    for (const steer of waiting) {
      await deliver(run, steer).catch((error: unknown) => console.warn('[agent] held steer', run.runId, error instanceof Error ? error.message : error))
    }
  })()
}

/** More from the user for a run, the agent's way: what it typed, and its files' parts once the sandbox is known. */
export interface Steer {
  steerId: string
  shown: SteerShown
  parts: (sandboxId: string) => Promise<PromptPart[]>
}

/** Steers sent while their reply was still being readied, by reply: they go when its run starts. */
const held = new Map<string, Steer[]>()

/** Hands a steer to the run's agent. False when the run is over or ending there. */
const deliver = async (run: LiveRun, steer: Steer) => {
  if (run.ended) return false
  const parts = await steer.parts(run.sandboxId)
  try {
    const { taken } = await callSandbox(run.userId, run.sandboxId, 'agent.steer', {
      chatId: run.chatId,
      input: { type: 'steer', runId: run.runId, steerId: steer.steerId, parts, shown: steer.shown },
    })
    return taken
  } catch (error) {
    if (error instanceof HttpError && error.code === 'daemon_unknown_method') {
      throw new HttpError(409, 'chat_running', 'This sandbox runs an older Lunal that can’t take messages while the agent works. Wait for it to finish.')
    }
    throw error
  }
}

/**
 * Gives the chat's running reply more from the user. "taken" once the agent
 * has it; "held" while the reply's agent is still being readied (it goes
 * when the run starts); "ended" when that reply has no run to take it any
 * more: the caller starts a new one with it.
 */
export const steerChat = async (chatId: string, messageId: string, steer: Steer): Promise<'taken' | 'held' | 'ended'> => {
  const run = liveRunForChat(chatId)
  if (run?.messageId === messageId) {
    if (run.ended) return 'ended'
    if (run.started) return (await deliver(run, steer)) ? 'taken' : 'ended'
  }
  held.set(messageId, [...(held.get(messageId) ?? []), steer])
  // A reply that ended meanwhile wrote so before it let go of what it held: then this one isn't held either.
  const reply = await prisma.taskMessage.findUnique({ where: { id: messageId }, select: { status: true } })
  if (reply?.status === 'RUNNING') return 'held'
  const rest = (held.get(messageId) ?? []).filter((item) => item !== steer)
  if (rest.length) held.set(messageId, rest)
  else held.delete(messageId)
  return 'ended'
}

/** The reply ended before its run started (its setup failed, or it was stopped): what was held for it goes. */
export const dropHeldSteers = (messageId: string) => held.delete(messageId)

const TITLE_TIMEOUT_MS = 2 * 60_000
const TITLE_LENGTH = 80

/** The first line of the agent's answer, without markdown, quotes or a closing period. */
const cleanTitle = (reply: string) => {
  const line = reply
    .split('\n')
    .map((part) => part.trim())
    .find(Boolean)
  if (!line) return null
  const title = line
    .replace(/^#+\s*/, '')
    .replace(/^title:\s*/i, '')
    .replace(/[*_`]/g, '')
    .replace(/^["'“‘]+|["'”’]+$/g, '')
    .replace(/[.。]+$/, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!title) return null
  return title.length > TITLE_LENGTH ? `${title.slice(0, TITLE_LENGTH - 1)}…` : title
}

/**
 * Asks the task's agent, in a throwaway session of its own beside the real
 * run, for a short title for the task. Null when it can't say.
 */
export const titleFromAgent = async (input: {
  userId: string
  sandboxId: string
  cwd: string
  agentCredentialId: string
  prompt: string
  model: string | null
}): Promise<string | null> => {
  const credential = await getCredential(input.userId, input.agentCredentialId, 'AGENT')
  const { runtime } = requireAgent(credential.provider)
  await runtime.prepare?.()
  const runId = `title-${randomUUID()}`
  const chatId = runId
  let state = emptyRun(runId, Date.now())
  let unfollow = () => {}
  const ended = new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, TITLE_TIMEOUT_MS)
    unfollow = followDaemon(input.sandboxId, {
      onEvent: (name, data) => {
        if (name === 'agent.login') void keepRefreshedLogin(input.userId, data as { id: string; content: string }).catch(() => {})
        const envelope = data as AgentEventEnvelope
        if (name !== 'agent.event' || envelope.event.runId !== runId) return
        state = foldRun(state, envelope.event)
        if (envelope.event.type === 'run.end') {
          clearTimeout(timer)
          resolve()
        }
      },
      onDisconnect: () => {
        clearTimeout(timer)
        resolve()
      },
    })
  })
  try {
    await callSandbox(input.userId, input.sandboxId, 'agent.start', {
      chatId,
      runId,
      agent: runtime.kind,
      cwd: input.cwd,
      ...agentSetup(credential),
      prompt: {
        parts: [
          {
            kind: 'text',
            text: `Give this coding task a short title: 3 to 6 words, like a heading. Reply with the title only, nothing else. Don't use any tools.\n\nThe task:\n${input.prompt.slice(0, 4000)}`,
          },
        ],
        model: runtime.titleModel ?? input.model ?? undefined,
        access: 'plan',
      },
    })
    await ended
    const title = state.status === 'failed' ? null : cleanTitle(finalReply(state))
    if (!title) console.warn('[task] naming: no title', { status: state.status, error: state.error, reply: finalReply(state).slice(0, 120), steps: state.steps.length })
    return title
  } finally {
    unfollow()
    void callSandbox(input.userId, input.sandboxId, 'agent.close', { chatId }).catch(() => {})
  }
}

/** Picks up a run core lost track of (it restarted): the daemon still has its events. */
export const resumeAgentRun = async (input: {
  userId: string
  taskId: string
  chatId: string
  messageId: string
  sandboxId: string
  startedAt: number
  onEnd: LiveRun['onEnd']
}) => {
  const run = await track({ ...input, runId: input.messageId })
  run.started = true
  if (!(await waitForDaemon(input.sandboxId, 60_000))) await ensureDaemon(input.userId, input.sandboxId).catch(() => {})
  await catchUp(run)
}

/** Stops the chat's run. False when there's none. */
export const stopAgentRun = async (chatId: string) => {
  const run = liveRunForChat(chatId)
  if (!run) return false
  notifyDaemon(run.sandboxId, 'agent.input', { chatId, input: { type: 'stop', runId: run.runId } })
  // Ended here at once, not when the agent gets round to it: what it sends while it winds down is dropped.
  await apply(run, { type: 'run.end', runId: run.runId, at: Date.now(), result: 'stopped' })
  return true
}

/** Answers a request the agent made in the chat's run. */
export const replyToAgent = (chatId: string, requestId: string, reply: RequestReply) => {
  const run = liveRunForChat(chatId)
  if (!run || !run.state.waiting.some((request) => request.id === requestId)) return false
  return notifyDaemon(run.sandboxId, 'agent.input', { chatId, input: { type: 'reply', runId: run.runId, requestId, reply } })
}

/**
 * Watches the chat's run: `started` with the run so far, then each event,
 * then `closed`. A reply still being readied has no run yet: `started` comes
 * when it starts, or `closed` if the reply ends first. Gives back how to stop.
 */
export const watchChat = (chatId: string, listener: RunListener) => {
  const run = liveRunForChat(chatId)
  if (run) {
    run.listeners.add(listener)
    listener({ type: 'started', messageId: run.messageId, state: run.state })
  } else awaitRun(chatId, listener)
  return () => {
    liveRunForChat(chatId)?.listeners.delete(listener)
    stopAwaiting(chatId, listener)
  }
}

/** The chat's reply ended before it had a run (its setup failed, or it was stopped): whoever waited on one hears it's over. */
export const closeAwaiting = (chatId: string) => {
  const waiting = awaiting.get(chatId)
  awaiting.delete(chatId)
  for (const listener of waiting ?? []) listener({ type: 'closed' })
}
