import type { SlackAuthorizationVersions, SlackMessageContext } from '@lunal/shared'
import { z } from 'zod'
import { slackApiRequest, SlackError } from '../lib/slack-client.js'
import {
  extractSlackMessageText,
  redactSlackPrivateValues,
  slackFileCandidates,
  slackMessage,
  type SlackFileCandidate,
  type SlackTaskInput,
} from '../lib/slack-task-input.js'
import { authorizeSlackAction } from './slack-auth-service.js'
import { authorizeSlackTaskInput, withSlackTaskToken, type SlackTaskSelection } from './slack-task-routing.js'

export type SlackTaskAuthorization = Extract<Awaited<ReturnType<typeof authorizeSlackTaskInput>>, { allowed: true }>
export type SlackContextPreview = {
  context: SlackMessageContext
  files: SlackFileCandidate[]
  omissions: string[]
  retryAt?: number
  routeHint?: SlackTaskSelection
}

export const authorizeSlackImport = (
  input: SlackTaskInput,
  versions: SlackAuthorizationVersions,
  capability: 'context' | 'files',
  isPrivateChannel?: boolean,
) =>
  authorizeSlackAction({
    slackTeamId: input.teamId,
    slackUserId: input.userId,
    channelId: input.channelId,
    isDm: input.isDm,
    expectedVersions: versions,
    isPrivateChannel,
    requireContext: capability === 'context',
    requireFileImport: capability === 'files',
  })

export const slackImportFailure = (error: unknown, subject: string) => {
  if (error instanceof SlackError && (error.status === 429 || error.code === 'ratelimited')) {
    const seconds = Math.max(1, Math.ceil(error.retryAfterSec ?? 60))
    return { message: `${subject}: Slack is rate-limiting requests. Retry in ${seconds}s.`, retryAt: Date.now() + seconds * 1000 }
  }
  const code = error instanceof SlackError ? error.code : ''
  if (code === 'missing_scope' || code === 'not_allowed_token_type') {
    return { message: `${subject}: this Slack installation lacks permission to read it.` }
  }
  if (['thread_not_found', 'message_not_found', 'file_deleted', 'file_not_found'].includes(code)) {
    return { message: `${subject}: it was deleted or is no longer accessible.` }
  }
  return {
    message: `${subject}: Slack could not provide it.`,
    ...((!(error instanceof SlackError) || error.status >= 500) && { retryAt: Date.now() }),
  }
}

const threadPage = z.object({
  messages: z.array(z.unknown()),
  has_more: z.boolean().optional(),
  response_metadata: z.object({ next_cursor: z.string().optional() }).optional(),
})
const MAX_THREAD_CHARS = 12_000
const MAX_REPLIES = 10
const THREAD_FETCH_LIMIT = 15
const MAX_FILE_CHOICES = 50

export const slackContextVisibility = (authorization: SlackTaskAuthorization) => {
  const visibility = authorization.channel?.historyVisibility
  return visibility === undefined ? undefined : visibility === 'private'
}

export const collectSlackContext = async (input: SlackTaskInput, authorization: SlackTaskAuthorization): Promise<SlackContextPreview> => {
  const context: SlackMessageContext = { channelId: input.channelId, threadTs: input.rootTs, messages: [] }
  const preview: SlackContextPreview = { context, files: [], omissions: [] }
  const files = new Map((input.files ?? []).map((file) => [file.id, file]))
  const messages = new Map<string, string>()
  if (input.source === 'shortcut') {
    messages.set(input.sourceTs, input.text)
    if (input.unreadableContent) preview.omissions.push('The selected Slack message could not be read.')
  }
  if (input.hasAttachments && !files.size) preview.omissions.push('Slack did not provide selectable files on the initiating message.')

  // A standalone entry already supplies the initiating text. A shortcut can be on
  // a root with replies even when its payload does not carry a thread timestamp.
  if (input.source === 'shortcut' || input.rootTs !== input.sourceTs) {
    const allowed = await authorizeSlackImport(input, authorization.versions, 'context', slackContextVisibility(authorization))
    if (!allowed.allowed) {
      preview.omissions.push(allowed.message)
    } else {
      try {
        const result = await withSlackTaskToken(authorization, (token) =>
          slackApiRequest('conversations.replies', token, {
            timeoutMs: 3500,
            params: {
              channel: input.channelId,
              ts: input.rootTs,
              latest: input.source === 'shortcut' ? undefined : input.sourceTs,
              inclusive: 'true',
              limit: String(THREAD_FETCH_LIMIT),
            },
          }),
        )
        const page = threadPage.parse(result)
        const withinPage = page.has_more || Boolean(page.response_metadata?.next_cursor)
        const thread = new Map<string, z.infer<typeof slackMessage>>()
        for (const raw of page.messages.slice(0, THREAD_FETCH_LIMIT)) {
          const parsed = slackMessage.safeParse(raw)
          if (!parsed.success) continue
          const item = parsed.data
          if (
            ((item.ts === input.rootTs && !item.thread_ts) || item.thread_ts === input.rootTs) &&
            (input.source === 'shortcut' || item.ts <= input.sourceTs) &&
            item.subtype !== 'message_deleted' &&
            item.subtype !== 'tombstone'
          ) {
            thread.set(item.ts, item)
          }
        }
        if (!thread.has(input.rootTs)) preview.omissions.push('The thread’s root message was deleted or is unavailable.')
        if (!withinPage && !thread.has(input.sourceTs)) {
          preview.omissions.push('The initiating Slack message is no longer available in the thread.')
          if (input.source === 'shortcut') messages.delete(input.sourceTs)
          files.clear()
        }
        const recent = [...thread.values()]
          .filter(({ ts }) => ts !== input.rootTs && ts !== input.sourceTs)
          .sort((left, right) => right.ts.localeCompare(left.ts))
        const candidates = [thread.get(input.rootTs), thread.get(input.sourceTs), ...recent.slice(0, MAX_REPLIES)]
        if (withinPage || recent.length > MAX_REPLIES) preview.omissions.push('Some replies were outside Lunal’s thread import limit.')
        for (const message of candidates) {
          if (!message) continue
          if (message.ts !== input.sourceTs || input.source === 'shortcut') {
            const extracted = extractSlackMessageText(message)
            if (extracted.unreadableContent) preview.omissions.push('A Slack message could not be read.')
            if (extracted.text) messages.set(message.ts, extracted.text)
          }
          for (const file of slackFileCandidates(message.files)) files.set(file.id, file)
        }
      } catch (error) {
        const failure = slackImportFailure(error, 'Thread history')
        preview.omissions.push(failure.message)
        preview.retryAt = failure.retryAt
        if (error instanceof SlackError && ['thread_not_found', 'message_not_found'].includes(error.code)) {
          messages.delete(input.sourceTs)
          files.clear()
        }
      }
    }
  }

  const prioritized = new Set([input.rootTs, input.sourceTs, ...messages.keys()])
  let remaining = MAX_THREAD_CHARS
  for (const ts of prioritized) {
    const text = redactSlackPrivateValues(messages.get(ts) ?? '')
    if (text.length > remaining) preview.omissions.push('Some messages were shortened or omitted to fit the context limit.')
    if (text && remaining) context.messages.push({ ts, text: text.slice(0, remaining) })
    remaining -= Math.min(text.length, remaining)
  }
  context.messages.sort((left, right) => left.ts.localeCompare(right.ts))
  if (files.size > MAX_FILE_CHOICES) preview.omissions.push('Some files were outside the file picker limit.')
  if (files.size) {
    const allowed = await authorizeSlackImport(input, authorization.versions, 'files')
    if (allowed.allowed) {
      preview.files = [...files.values()].slice(0, MAX_FILE_CHOICES).map((file) => ({ ...file, name: redactSlackPrivateValues(file.name) }))
    } else {
      preview.omissions.push(allowed.message)
    }
  }
  preview.omissions = [...new Set(preview.omissions)]
  return preview
}

/** Resolve the actual workspace URL from Slack and fall back to the verified conversation. */
export const slackThreadPermalink = async (input: SlackTaskInput, authorization: SlackTaskAuthorization) => {
  try {
    const result = await withSlackTaskToken(authorization, (token) =>
      slackApiRequest<{ channel: string; permalink: string }>('chat.getPermalink', token, {
        timeoutMs: 2000,
        params: { channel: input.channelId, message_ts: input.rootTs },
      }),
    )
    const url = new URL(result.permalink)
    if (
      result.channel === input.channelId &&
      url.protocol === 'https:' &&
      url.hostname.endsWith('.slack.com') &&
      !url.username &&
      !url.password &&
      !url.port &&
      url.pathname === `/archives/${input.channelId}/p${input.rootTs.replace('.', '')}`
    ) {
      return { threadUrl: `${url.origin}${url.pathname}` }
    }
  } catch {
    // A permalink can be unavailable even when the conversation is still accessible.
  }
  return { conversationUrl: `https://slack.com/app_redirect?team=${input.teamId}&channel=${input.channelId}` }
}
