import type { SlackAuthorizationVersions } from '@lunal/shared'
import { env } from '../config/env.js'
import { HttpError, conflict } from '../lib/http-error.js'
import { prisma } from '../lib/prisma.js'
import { logSlackTaskFailure } from '../lib/slack-task-log.js'
import { slackApiRequest } from '../lib/slack-client.js'
import { normalizeSlackShortcut, parseSlackTaskInteraction, slackEventPrompt, type SlackTaskInput } from '../lib/slack-task-input.js'
import { hashSlackChallengeToken } from '../lib/slack.js'
import { getRepoAccess } from './github-service.js'
import {
  createSlackTaskRequest,
  findSlackTaskBinding,
  findSlackTaskRequest,
  openSlackTaskModal,
  resolveSlackMenuSelection,
  type MenuChoices,
} from './slack-task-modal.js'
import {
  authorizeSlackTaskInput,
  loadSlackTaskRouting,
  selectSlackRoute,
  slackTaskInstallation,
  withSlackTaskToken,
  type SlackTaskConnection,
  type SlackTaskSelection,
} from './slack-task-routing.js'
import { createTask, sendMessage } from './task-service.js'

type Interaction = NonNullable<ReturnType<typeof parseSlackTaskInteraction>>
type Request = NonNullable<Awaited<ReturnType<typeof createSlackTaskRequest>>>

const privateSlackReply = async (connection: SlackTaskConnection, input: SlackTaskInput, text: string, buttonId?: string) => {
  const message = {
    channel: input.channelId,
    // Slack only shows ephemeral replies in a thread that already exists.
    ...((input.isDm || input.sourceTs !== input.rootTs) && { thread_ts: input.rootTs }),
    text,
    mrkdwn: false,
    ...(buttonId && {
      blocks: [
        { type: 'section', text: { type: 'plain_text', text } },
        {
          type: 'actions',
          elements: [
            {
              type: 'button',
              action_id: 'lunal_choose_route',
              value: buttonId,
              text: { type: 'plain_text', text: 'Choose environment and agent' },
            },
          ],
        },
      ],
    }),
  }
  // A shortcut outside the bot's own DM must never post into that DM.
  if (input.isDm && input.source === 'shortcut') {
    const authorized = await authorizeSlackTaskInput(input)
    if (!authorized.allowed) return
  }
  return withSlackTaskToken(connection, (token) =>
    input.isDm
      ? slackApiRequest('chat.postMessage', token, { body: { ...message, unfurl_links: false, unfurl_media: false } })
      : slackApiRequest('chat.postEphemeral', token, { body: { ...message, user: input.userId } }),
  )
}

const ackTask = (connection: SlackTaskConnection, input: SlackTaskInput, taskId: string) => {
  const url = new URL(`/tasks/${taskId}`, env.WEB_ORIGINS[0]).href
  const attachmentNote = input.hasAttachments ? ' Attachments were not included yet.' : ''
  const title = `Lunal task started.${attachmentNote}`
  return withSlackTaskToken(connection, (token) =>
    slackApiRequest('chat.postMessage', token, {
      body: {
        channel: input.channelId,
        thread_ts: input.rootTs,
        text: `${title} Open in Lunal: ${url}`,
        unfurl_links: false,
        unfurl_media: false,
        blocks: [
          { type: 'section', text: { type: 'plain_text', text: title } },
          {
            type: 'actions',
            elements: [{ type: 'button', action_id: 'lunal_open_task', text: { type: 'plain_text', text: 'Open in Lunal' }, url }],
          },
        ],
      },
    }),
  )
}

const claim = async (request: Request) =>
  (
    await prisma.slackTaskRequest.updateMany({
      where: { id: request.id, claimedAt: null, expiresAt: { gt: new Date() } },
      data: { claimedAt: new Date() },
    })
  ).count === 1

const taskPrompt = (input: SlackTaskInput, prompt: string) =>
  input.source === 'shortcut' && input.text ? `${prompt}\n\nSelected Slack message (quoted context):\n${input.text}` : prompt

const runSlackRequest = async (
  input: SlackTaskInput,
  request: Request,
  prompt: string,
  selected?: SlackTaskSelection,
  followUpOnly = false,
) => {
  const connection = await slackTaskInstallation(input)
  if (!connection) return
  const reply = async (text: string, buttonId?: string) => {
    const current = await slackTaskInstallation(input)
    if (current?.installation.version === connection.installation.version) {
      await privateSlackReply(current, input, text, buttonId)
    }
  }
  const replySafe = (stage: string, text: string, buttonId?: string) =>
    reply(text, buttonId).catch((replyError: unknown) => logSlackTaskFailure(stage, request.id, replyError))
  try {
    const authorization = await authorizeSlackTaskInput(
      input,
      request.versions ? (request.versions as unknown as SlackAuthorizationVersions) : undefined,
    )
    if (!authorization.allowed) {
      if (!('canReply' in authorization) || authorization.canReply !== false) {
        await replySafe('denial feedback', authorization.message)
      }
      return
    }

    const { lunalUserId, installation, versions } = authorization
    const binding = await findSlackTaskBinding(installation.id, input)
    const checkCurrent = async (steering = false) => {
      const current = await authorizeSlackTaskInput(input, versions, steering)
      if (!current.allowed || current.lunalUserId !== lunalUserId) {
        throw conflict('slack_access_changed', current.allowed ? 'Slack task ownership changed.' : current.message)
      }
      return current
    }
    if (!prompt.trim()) {
      await replySafe('empty prompt feedback', 'Include a written prompt for the task. Slack attachments are not imported yet.')
      return
    }

    if (binding) {
      if (binding.ownerId !== lunalUserId) {
        await replySafe('ownership feedback', 'This thread belongs to another Lunal task owner. Start your task in a new thread.')
        return
      }
      if (selected && !followUpOnly) {
        await replySafe(
          'stale form feedback',
          'This thread became linked while the form was open. Reopen Ask Lunal or follow up with a mention.',
        )
        return
      }
      await checkCurrent(true)
      const chat = await prisma.taskChat.findFirst({
        where: { taskId: binding.taskId, id: binding.chatId, task: { userId: lunalUserId } },
        select: { id: true },
      })
      if (!chat) {
        await replySafe('missing chat feedback', 'This task or chat was removed. Send a new request to start a task in this thread.')
        return
      }
      if (await claim(request)) {
        await sendMessage(lunalUserId, binding.taskId, {
          chatId: chat.id,
          prompt: taskPrompt(input, prompt),
          access: 'confirm',
          steerId: request.id,
        })
        const notice = input.hasAttachments
          ? 'Follow-up sent to your Lunal task. Attachments were not included yet.'
          : 'Follow-up sent to your Lunal task.'
        await replySafe('follow-up acknowledgement', notice)
      }
      return
    }
    if (followUpOnly) {
      await replySafe('unlinked thread feedback', 'This thread is no longer linked. Start a new task from Slack.')
      return
    }

    const { choices, defaults } = await loadSlackTaskRouting(input, lunalUserId, installation.id)
    const override = !selected && /^env=(?:"([^"]+)"|(\S+))\s+([\s\S]+)$/.exec(prompt)
    if (override) {
      const named = choices.environments.find(({ name }) => name === (override[1] ?? override[2]))
      selected = { environmentId: named?.id ?? '' }
      prompt = override[3]!
    }
    const route = selectSlackRoute(choices, defaults, selected)
    if (route.kind !== 'ready') {
      if (route.kind === 'choose' && !request.choices) {
        const saved = await prisma.slackTaskRequest.updateMany({
          where: { id: request.id, claimedAt: null },
          data: { input: { ...input, text: prompt }, versions: { ...versions } },
        })
        if (saved.count) await replySafe('route picker feedback', route.message, request.id)
      } else {
        await replySafe('route feedback', route.message)
      }
      return
    }

    if (!(await claim(request))) return
    const taskId = `c${request.id.replaceAll('-', '').slice(0, 24)}`
    await createTask(
      lunalUserId,
      {
        id: taskId,
        prompt: taskPrompt(input, prompt),
        environmentId: route.environmentId,
        agentCredentialId: route.agentCredentialId,
        model: route.model,
        effort: route.effort,
        access: 'confirm',
      },
      undefined,
      {
        preflight: async (repos) => {
          for (const repo of repos) await getRepoAccess(lunalUserId, repo.fullName, 'pull')
          await checkCurrent()
        },
        bind: async (tx, id, chatId) => {
          // Task and binding commit together, before sandbox setup starts.
          await tx.slackTaskBinding.create({
            data: {
              installationId: installation.id,
              channelId: input.channelId,
              threadTs: input.rootTs,
              ownerId: lunalUserId,
              taskId: id,
              chatId,
            },
          })
        },
      },
    )

    try {
      const current = await checkCurrent()
      await ackTask(current, input, taskId)
    } catch (error) {
      logSlackTaskFailure('task acknowledgement', request.id, error)
      await reply('Your task was started. The thread update could not be sent. Open Lunal to follow the run.').catch(
        (replyError: unknown) => logSlackTaskFailure('task acknowledgement fallback', request.id, replyError),
      )
    }
  } catch (error) {
    if (!(error instanceof HttpError) || error.status >= 500) logSlackTaskFailure('task request', request.id, error)
    await reply(
      error instanceof HttpError && error.status < 500
        ? error.code === 'task_exists'
          ? 'This thread already has a Lunal task. Follow up there or start in a new thread.'
          : error.message
        : 'Lunal couldn’t complete this Slack request. Check Lunal for an existing task before retrying.',
    ).catch((replyError: unknown) => logSlackTaskFailure('request feedback', request.id, replyError))
  }
}

export const dispatchSlackTaskEvent = async (input: SlackTaskInput) => {
  const connection = await slackTaskInstallation(input)
  if (!connection) return
  const prompt = slackEventPrompt(input.text, connection.installation.botUserId)
  const request = await createSlackTaskRequest(connection.installation.id, `message:${input.channelId}:${input.sourceTs}`, input)
  if (request) await runSlackRequest(input, request, prompt)
}

const readSubmission = async (interaction: Extract<Interaction, { type: 'view_submission' }>) => {
  const found = await findSlackTaskRequest(interaction.view.private_metadata, {
    teamId: interaction.team.id,
    userId: interaction.user.id,
    appId: interaction.api_app_id,
  })
  if (!found || !found.request.versions || !found.request.choices) {
    return { error: 'This request expired or was already submitted. Start again in Slack.' } as const
  }
  const fields = interaction.view.state.values
  const prompt = fields.prompt?.value?.value?.trim()
  const choices = found.request.choices as unknown as MenuChoices
  const selection = resolveSlackMenuSelection(
    choices,
    fields.environment?.value?.selected_option?.value ?? '',
    fields.agent?.value?.selected_option?.value ?? '',
  )
  if (!prompt || prompt.length > 3000 || (!selection && !choices.followUp)) {
    return { error: 'Enter a prompt and select the required task settings.' } as const
  }
  return { found, prompt, selection, followUp: choices.followUp }
}

export const slackTaskSubmissionError = async (interaction: Extract<Interaction, { type: 'view_submission' }>) =>
  (await readSubmission(interaction)).error

export const dispatchSlackTaskInteraction = async (interaction: Interaction) => {
  const scope = { teamId: interaction.team.id, userId: interaction.user.id, appId: interaction.api_app_id }
  if (interaction.type === 'message_action') {
    const input = normalizeSlackShortcut(interaction)
    if (!input) return
    await openSlackTaskModal(interaction.trigger_id, scope, async () => {
      const connection = await slackTaskInstallation(scope)
      if (!connection) return null
      const pending = await createSlackTaskRequest(
        connection.installation.id,
        `shortcut:${hashSlackChallengeToken(interaction.trigger_id)}`,
        input,
      )
      return pending && { id: pending.id, input }
    })
    return
  }
  if (interaction.type === 'block_actions') {
    await openSlackTaskModal(interaction.trigger_id, scope, async () => {
      const found = await findSlackTaskRequest(interaction.actions[0].value, scope)
      return (
        found && {
          id: found.request.id,
          input: found.input,
          versions: found.request.versions as unknown as SlackAuthorizationVersions,
        }
      )
    })
    return
  }

  const submission = await readSubmission(interaction)
  if (submission.found) {
    const { found, prompt, selection, followUp } = submission
    await runSlackRequest(found.input, found.request, prompt, selection ?? undefined, followUp)
  }
}
