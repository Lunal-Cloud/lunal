import type { SlackAuthorizationVersions } from '@lunal/shared'
import { Prisma } from '../generated/prisma/client.js'
import { prisma } from '../lib/prisma.js'
import { logSlackTaskFailure } from '../lib/slack-task-log.js'
import { slackApiRequest } from '../lib/slack-client.js'
import { slackTaskInput, type SlackTaskInput } from '../lib/slack-task-input.js'
import {
  authorizeSlackTaskInput,
  loadSlackTaskRouting,
  slackTaskInstallation,
  withSlackTaskToken,
  type SlackTaskChoices,
  type SlackTaskSelection,
} from './slack-task-routing.js'

const modalTtl = 15 * 60_000
const modalId = 'lunal_start_task'
type Modal = { type: 'modal'; title: object; blocks: object[]; callback_id?: string; private_metadata?: string; submit?: object }
type Scope = { teamId: string; userId: string; appId?: string }

const plain = (text: string) => ({ type: 'plain_text', text })
const info = (text: string): Modal => ({
  type: 'modal',
  title: plain('Lunal'),
  blocks: [{ type: 'section', text: plain(text.slice(0, 2900)) }],
})
const option = (label: string, index: number) => ({ text: plain(label.slice(0, 75)), value: String(index) })

export type MenuChoices = {
  followUp?: boolean
  environments: string[]
  agents: Array<{ agentCredentialId: string; model?: string }>
  defaultEffort?: { agentCredentialId: string; model?: string; effort: string }
}

export const createSlackTaskRequest = async (installationId: string, requestKey: string, input: SlackTaskInput) => {
  const now = new Date()
  // Keep expired receipts for a day so a late provider redelivery stays a no-op.
  await prisma.slackTaskRequest.deleteMany({
    where: { installationId, expiresAt: { lt: new Date(now.getTime() - 86_400_000) } },
  })
  const result = await prisma.slackTaskRequest.createManyAndReturn({
    data: { installationId, requestKey, input, expiresAt: new Date(now.getTime() + modalTtl) },
    skipDuplicates: true,
  })
  return result[0] ?? null
}

export const findSlackTaskBinding = (installationId: string, input: SlackTaskInput) =>
  prisma.slackTaskBinding.findUnique({
    where: { installationId_channelId_threadTs: { installationId, channelId: input.channelId, threadTs: input.rootTs } },
  })

export const routeMenu = (
  id: string,
  input: SlackTaskInput,
  choices: SlackTaskChoices,
  defaults: SlackTaskSelection,
  followUp: boolean,
) => {
  const environments = choices.environments.slice(0, 100)
  const environmentOptions = environments.map(({ name }, index) => option(name, index))
  const envIndex = environments.findIndex(({ id }) => id === defaults.environmentId)
  type MenuAgent = MenuChoices['agents'][number] & { label: string }
  const agentSelections = choices.agents.slice(0, 100).flatMap((agent): MenuAgent[] => {
    const configured =
      agent.id === defaults.agentCredentialId || (!defaults.agentCredentialId && choices.agents.length === 1)
        ? agent.models.find(({ id }) => id === defaults.model)
        : undefined
    const models = agent.models.slice(0, 99)
    if (configured && !models.includes(configured)) models.splice(98, 1, configured)
    return [
      { agentCredentialId: agent.id, label: agent.label },
      ...models.map((model) => ({ agentCredentialId: agent.id, model: model.id, label: model.label })),
    ]
  })
  const agentOptions = agentSelections.map(({ label }, index) => option(label, index))
  const indexesByAgent = new Map<string, typeof agentOptions>()
  agentSelections.forEach(({ agentCredentialId }, index) => {
    const options = indexesByAgent.get(agentCredentialId) ?? []
    options.push(agentOptions[index]!)
    indexesByAgent.set(agentCredentialId, options)
  })
  const configuredAgent = defaults.agentCredentialId ?? (choices.agents.length === 1 ? choices.agents[0]?.id : undefined)
  const agentIndex = agentSelections.findIndex(
    (selection: MenuAgent) => selection.agentCredentialId === configuredAgent && selection.model === defaults.model,
  )
  const agentSelect = {
    type: 'static_select',
    action_id: 'value',
    placeholder: plain('Select an agent and model'),
    option_groups: [...indexesByAgent].map(([id, options]) => ({
      label: plain((choices.agents.find((agent) => agent.id === id)?.label ?? 'Agent').slice(0, 75)),
      options,
    })),
    ...(agentIndex >= 0 && { initial_option: agentOptions[agentIndex] }),
  }
  const blocks: object[] = [
    {
      type: 'input',
      block_id: 'prompt',
      label: plain('Prompt'),
      element: {
        type: 'plain_text_input',
        action_id: 'value',
        multiline: true,
        max_length: 3000,
        ...(input.source !== 'shortcut' && input.text && { initial_value: input.text.slice(0, 3000) }),
      },
    },
    {
      type: 'input',
      block_id: 'environment',
      label: plain('Environment'),
      element: {
        type: 'static_select',
        action_id: 'value',
        options: environmentOptions,
        ...(envIndex >= 0 && { initial_option: environmentOptions[envIndex] }),
      },
    },
    { type: 'input', block_id: 'agent', label: plain('Agent and model'), element: agentSelect },
  ]

  if (followUp) {
    blocks.splice(1)
    blocks.push({ type: 'context', elements: [plain('This follows up in your existing Lunal task.')] })
  }
  if (input.source === 'shortcut') {
    const emptyText = input.unreadableContent ? '(Message content could not be read. Describe what you need in the prompt.)' : '(No text)'
    blocks.unshift({ type: 'section', text: plain(`Selected message\n${input.text.slice(0, 2800) || emptyText}`) })
  }
  blocks.push({ type: 'context', elements: [plain('Thread history and attachments will be available in a later update.')] })
  const view: Modal = {
    type: 'modal',
    title: plain('Ask Lunal'),
    submit: plain(followUp ? 'Send follow-up' : 'Start task'),
    callback_id: modalId,
    private_metadata: id,
    blocks,
  }
  const defaultAgentChoice = configuredAgent ? choices.agents.find(({ id }) => id === configuredAgent) : undefined
  const defaultModelChoice = defaultAgentChoice
    ? defaults.model
      ? defaultAgentChoice.models.find(({ id }) => id === defaults.model)
      : defaultAgentChoice.models[0]
    : undefined
  const defaultEffortSupported = Boolean(
    defaults.effort &&
    defaultAgentChoice &&
    (!defaults.model || defaultModelChoice) &&
    (defaultModelChoice?.efforts ?? defaultAgentChoice.efforts).includes(defaults.effort),
  )
  const defaultEffort =
    !followUp && defaultEffortSupported && configuredAgent && defaults.effort
      ? { agentCredentialId: configuredAgent, ...(defaults.model && { model: defaults.model }), effort: defaults.effort }
      : undefined
  return {
    view,
    choices: {
      followUp,
      environments: environments.map(({ id }) => id),
      agents: agentSelections.map(({ agentCredentialId, model }) => ({ agentCredentialId, ...(model && { model }) })),
      ...(defaultEffort && { defaultEffort }),
    },
  }
}

export const findSlackTaskRequest = async (id: string, scope: Scope) => {
  const request = await prisma.slackTaskRequest.findUnique({ where: { id } })
  if (!request || request.expiresAt <= new Date() || request.claimedAt) return null
  const input = slackTaskInput.parse(request.input)
  if (input.teamId !== scope.teamId || input.userId !== scope.userId || (input.appId && scope.appId && input.appId !== scope.appId))
    return null
  return { request, input }
}

/** Open a placeholder within Slack's trigger window, then load authorized choices. */
export const openSlackTaskModal = async (
  triggerId: string,
  scope: Scope,
  loadRequest: () => Promise<{ id: string; input: SlackTaskInput; versions?: SlackAuthorizationVersions } | null>,
) => {
  const connection = await slackTaskInstallation(scope)
  if (!connection) return
  const opened = await withSlackTaskToken(connection, (token) =>
    slackApiRequest<{ view: { id: string } }>('views.open', token, {
      timeoutMs: 2300,
      body: { trigger_id: triggerId, view: info('Loading task settings…') },
    }),
  )

  let view: Modal
  let requestId = opened.view.id
  try {
    const pending = await loadRequest()
    if (!pending) {
      view = info('This request has expired or has already been submitted. Start again in Slack.')
    } else {
      requestId = pending.id
      const binding = await findSlackTaskBinding(connection.installation.id, pending.input)
      const authorization = await authorizeSlackTaskInput(pending.input, pending.versions, Boolean(binding))
      if (!authorization.allowed) {
        view = info(authorization.message)
      } else {
        const { choices, defaults } = await loadSlackTaskRouting(pending.input, authorization.lunalUserId, authorization.installation.id)
        if (binding && binding.ownerId !== authorization.lunalUserId) {
          view = info('This thread belongs to another Lunal task owner. Start your task in a new thread.')
        } else if (!binding && (!choices.environments.length || !choices.agents.length)) {
          view = info('Connect an agent and create an environment in Lunal before starting a Slack task.')
        } else {
          const menu = routeMenu(pending.id, pending.input, choices, defaults, Boolean(binding))
          const saved = await prisma.slackTaskRequest.updateMany({
            where: { id: pending.id, claimedAt: null, expiresAt: { gt: new Date() }, choices: { equals: Prisma.DbNull } },
            data: {
              versions: { ...authorization.versions },
              choices: { ...menu.choices, view: menu.view } as Prisma.InputJsonValue,
            },
          })
          if (saved.count) {
            view = menu.view
          } else {
            // Reopening a picker must use the same indexes as an earlier modal.
            const existing = await findSlackTaskRequest(pending.id, scope)
            const savedView = (existing?.request.choices as { view?: Modal } | null)?.view
            view = savedView ?? info('This request has expired or was already submitted. Start again in Slack.')
          }
        }
      }
    }
  } catch (error) {
    logSlackTaskFailure('modal choices', requestId, error)
    view = info('Lunal couldn’t load task settings. Try again from Slack.')
  }

  await withSlackTaskToken(connection, (token) => slackApiRequest('views.update', token, { body: { view_id: opened.view.id, view } }))
}

export const resolveSlackMenuSelection = (choices: MenuChoices, environment: string, agent: string): SlackTaskSelection | null => {
  if (!/^\d{1,5}$/.test(environment) || !/^\d{1,5}$/.test(agent)) return null
  const environmentId = choices.environments[Number(environment)]
  const selection = choices.agents[Number(agent)]
  if (!environmentId || !selection) return null
  const saved = choices.defaultEffort
  const keepEffort =
    saved && saved.agentCredentialId === selection.agentCredentialId && (saved.model ?? undefined) === (selection.model ?? undefined)
  return { environmentId, ...selection, ...(keepEffort && { effort: saved.effort }) }
}
