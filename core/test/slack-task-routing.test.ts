import { describe, expect, it } from 'vitest'
import { normalizeSlackShortcut, normalizeSlackTaskEvent, parseSlackTaskInteraction } from '../src/lib/slack-task-input.js'
import { resolveSlackDefaults, selectSlackRoute } from '../src/services/slack-task-routing.js'
import { resolveSlackMenuSelection, routeMenu } from '../src/services/slack-task-modal.js'

const choices = {
  environments: [
    { id: 'personal', name: 'Personal' },
    { id: 'channel', name: 'Channel' },
  ],
  agents: [{ id: 'owned-agent', label: 'My agent', models: [{ id: 'model', label: 'Model', efforts: ['low'] }], efforts: ['low'] }],
}
const message = { user: 'U1234', channel: 'C1234', ts: '1711111111.000002', thread_ts: '1711111111.000001', text: '<@U9999> Add a test' }
const envelope = { type: 'event_callback', team_id: 'T1234', api_app_id: 'A1234' }

describe('Slack task input', () => {
  it('keeps message and thread timestamps distinct for mentions and DMs', () => {
    expect(normalizeSlackTaskEvent({ ...envelope, event: { ...message, type: 'app_mention' } })).toMatchObject({
      userId: message.user,
      sourceTs: message.ts,
      rootTs: message.thread_ts,
      source: 'mention',
    })
    expect(
      normalizeSlackTaskEvent({ ...envelope, event: { ...message, type: 'message', channel_type: 'im', channel: 'D1234' } }),
    ).toMatchObject({
      rootTs: message.thread_ts,
      isDm: true,
    })
  })

  it('ignores ordinary channel messages, bots, edits and shared channels', () => {
    for (const event of [
      { ...message, type: 'message', channel_type: 'channel' },
      { ...message, type: 'app_mention', bot_id: 'B9999' },
      { ...message, type: 'app_mention', subtype: 'message_changed' },
      { ...message, type: 'app_mention', subtype: 'message_deleted' },
    ])
      expect(normalizeSlackTaskEvent({ ...envelope, event })).toBeNull()
    expect(normalizeSlackTaskEvent({ ...envelope, is_ext_shared_channel: true, event: { ...message, type: 'app_mention' } })).toBeNull()
  })

  it('uses the shortcut actor rather than the selected message author', () => {
    const interaction = parseSlackTaskInteraction({
      type: 'message_action',
      callback_id: 'ask_lunal',
      team: { id: 'T1234' },
      user: { id: 'U5678' },
      trigger_id: 'trigger',
      channel: { id: 'C1234' },
      message,
    })
    expect(interaction?.type).toBe('message_action')
    if (interaction?.type !== 'message_action') throw Error('Expected shortcut payload')
    expect(normalizeSlackShortcut(interaction)).toMatchObject({
      userId: 'U5678',
      rootTs: message.thread_ts,
      sourceTs: message.ts,
    })
    expect(parseSlackTaskInteraction({ ...interaction, user: { id: 'U5678', team_id: 'T9999' } })).toBeNull()
  })

  it('extracts bot message text from blocks and attachments when text is empty', () => {
    const blocksInteraction = parseSlackTaskInteraction({
      type: 'message_action',
      callback_id: 'ask_lunal',
      team: { id: 'T1234' },
      user: { id: 'U5678' },
      trigger_id: 'trigger',
      channel: { id: 'C1234' },
      message: {
        ts: message.ts,
        text: '',
        bot_id: 'B1234',
        subtype: 'bot_message',
        blocks: [
          { type: 'header', text: { type: 'plain_text', text: 'Build failed & stopped' } },
          {
            type: 'section',
            text: { type: 'mrkdwn', text: 'See <https://example.test/run|logs> &amp; details' },
            fields: [{ type: 'mrkdwn', text: 'Service: api' }],
          },
        ],
        attachments: [{ title: 'Alert', text: 'Exit code 1', fallback: 'Fallback text' }],
      },
    })
    expect(blocksInteraction?.type).toBe('message_action')
    if (blocksInteraction?.type !== 'message_action') throw Error('Expected shortcut payload')
    expect(normalizeSlackShortcut(blocksInteraction)).toMatchObject({
      text: 'Build failed & stopped\nSee logs (https://example.test/run) & details\nService: api\nAlert\nExit code 1',
    })

    const unreadableInteraction = parseSlackTaskInteraction({
      type: 'message_action',
      callback_id: 'ask_lunal',
      team: { id: 'T1234' },
      user: { id: 'U5678' },
      trigger_id: 'trigger',
      channel: { id: 'C1234' },
      message: { ts: message.ts, text: '', bot_id: 'B1234', blocks: [{ type: 'divider' }] },
    })
    if (unreadableInteraction?.type !== 'message_action') throw Error('Expected shortcut payload')
    expect(normalizeSlackShortcut(unreadableInteraction)).toMatchObject({ text: '', unreadableContent: true })

    const richInteraction = parseSlackTaskInteraction({
      type: 'message_action',
      callback_id: 'ask_lunal',
      team: { id: 'T1234' },
      user: { id: 'U5678' },
      trigger_id: 'trigger',
      channel: { id: 'C1234' },
      message: {
        ts: message.ts,
        text: '',
        blocks: [
          {
            type: 'rich_text',
            elements: [
              {
                type: 'rich_text_section',
                elements: [
                  { type: 'text', text: 'Notify ' },
                  { type: 'user', user_id: 'U1234' },
                  { type: 'text', text: ' in ' },
                  { type: 'channel', channel_id: 'C1234' },
                  { type: 'text', text: ' ' },
                  { type: 'emoji', name: 'rotating_light' },
                ],
              },
            ],
          },
        ],
      },
    })
    if (richInteraction?.type !== 'message_action') throw Error('Expected shortcut payload')
    expect(normalizeSlackShortcut(richInteraction)).toMatchObject({
      text: 'Notify <@U1234> in <#C1234> :rotating_light:',
    })

    const summaryBotInteraction = parseSlackTaskInteraction({
      type: 'message_action',
      callback_id: 'ask_lunal',
      team: { id: 'T1234' },
      user: { id: 'U5678' },
      trigger_id: 'trigger',
      channel: { id: 'C1234' },
      message: {
        ts: message.ts,
        text: 'Alert triggered',
        bot_id: 'B1234',
        blocks: [{ type: 'section', text: { type: 'mrkdwn', text: 'Alert triggered' } }],
        attachments: [{ text: 'api-prod CPU at 99%' }],
      },
    })
    if (summaryBotInteraction?.type !== 'message_action') throw Error('Expected shortcut payload')
    expect(normalizeSlackShortcut(summaryBotInteraction)).toMatchObject({
      text: 'Alert triggered\napi-prod CPU at 99%',
    })

    const subtypeOnlyBot = parseSlackTaskInteraction({
      type: 'message_action',
      callback_id: 'ask_lunal',
      team: { id: 'T1234' },
      user: { id: 'U5678' },
      trigger_id: 'trigger',
      channel: { id: 'C1234' },
      message: {
        ts: message.ts,
        text: 'Deploy alert',
        subtype: 'bot_message',
        attachments: [{ text: 'Rollback triggered in prod' }],
      },
    })
    if (subtypeOnlyBot?.type !== 'message_action') throw Error('Expected shortcut payload')
    expect(normalizeSlackShortcut(subtypeOnlyBot)).toMatchObject({
      text: 'Deploy alert\nRollback triggered in prod',
    })
  })

  it('flags DMs with files alongside text so the reply warns they were skipped', () => {
    expect(
      normalizeSlackTaskEvent({
        ...envelope,
        event: { ...message, type: 'message', subtype: 'file_share', channel_type: 'im', channel: 'D1234', text: 'Check this screenshot' },
      }),
    ).toMatchObject({ isDm: true, text: 'Check this screenshot', hasAttachments: true })
  })
})

describe('Slack task routing', () => {
  it('prefers explicit selections and otherwise uses the provided default', () => {
    expect(selectSlackRoute(choices, { environmentId: 'channel' }, { environmentId: 'personal' })).toMatchObject({
      kind: 'ready',
      environmentId: 'personal',
      agentCredentialId: 'owned-agent',
      model: 'model',
    })
    expect(selectSlackRoute(choices, { environmentId: 'channel' })).toMatchObject({ kind: 'ready', environmentId: 'channel' })
  })

  it('drops inaccessible saved defaults without mixing presets or losing the personal environment', () => {
    const workspace = { defaultAgentCredentialId: 'owned-agent', defaultModel: 'model', defaultEffort: 'low' }
    const channel = {
      defaultEnvironmentId: 'private-env',
      defaultAgentCredentialId: 'private-agent',
      defaultModel: 'other',
      defaultEffort: 'high',
    }
    expect(resolveSlackDefaults(choices, channel, workspace, 'personal')).toEqual({
      environmentId: 'personal',
      agentCredentialId: 'owned-agent',
      model: 'model',
      effort: 'low',
    })
    expect(
      resolveSlackDefaults(
        choices,
        { ...channel, defaultAgentCredentialId: 'owned-agent', defaultModel: null, defaultEffort: null },
        workspace,
        'personal',
      ),
    ).toEqual({
      environmentId: 'personal',
      agentCredentialId: 'owned-agent',
      model: undefined,
      effort: undefined,
    })
  })

  it('keeps a usable workspace agent when a channel overrides only model or effort', () => {
    const workspace = { defaultAgentCredentialId: 'owned-agent', defaultModel: 'model', defaultEffort: 'low' }
    const modelChoices = {
      ...choices,
      agents: [
        {
          ...choices.agents[0]!,
          models: [
            { id: 'model', label: 'Model', efforts: ['low', 'max'] },
            { id: 'channel-model', label: 'Channel model', efforts: ['low'] },
            { id: 'no-effort-model', label: 'No effort', efforts: [] },
          ],
        },
      ],
    }
    expect(
      resolveSlackDefaults(
        modelChoices,
        {
          defaultEnvironmentId: null,
          defaultAgentCredentialId: null,
          defaultModel: 'channel-model',
          defaultEffort: null,
        },
        workspace,
        'personal',
      ),
    ).toEqual({
      environmentId: 'personal',
      agentCredentialId: 'owned-agent',
      model: 'channel-model',
      effort: 'low',
    })
    expect(
      resolveSlackDefaults(
        modelChoices,
        {
          defaultEnvironmentId: null,
          defaultAgentCredentialId: null,
          defaultModel: 'no-effort-model',
          defaultEffort: null,
        },
        { ...workspace, defaultEffort: 'max' },
        'personal',
      ),
    ).toEqual({
      environmentId: 'personal',
      agentCredentialId: 'owned-agent',
      model: 'no-effort-model',
      effort: undefined,
    })
    expect(
      resolveSlackDefaults(
        choices,
        {
          defaultEnvironmentId: null,
          defaultAgentCredentialId: null,
          defaultModel: 'channel-model',
          defaultEffort: null,
        },
        workspace,
        'personal',
      ),
    ).toEqual({
      environmentId: 'personal',
      agentCredentialId: 'owned-agent',
      model: 'channel-model',
      effort: undefined,
    })
    expect(
      resolveSlackDefaults(
        choices,
        {
          defaultEnvironmentId: null,
          defaultAgentCredentialId: null,
          defaultModel: null,
          defaultEffort: 'high',
        },
        { ...workspace, defaultAgentCredentialId: 'private-agent' },
        'personal',
      ),
    ).toEqual({
      environmentId: 'personal',
      agentCredentialId: undefined,
      model: undefined,
      effort: 'high',
    })
  })

  it('starts a task through the submitted form even when the saved effort is incompatible with the model', () => {
    const modelChoices = {
      environments: [{ id: 'personal', name: 'Personal' }],
      agents: [
        {
          id: 'owned-agent',
          label: 'My agent',
          efforts: ['max'],
          models: [
            { id: 'full-model', label: 'Full', efforts: ['max'] },
            { id: 'no-effort-model', label: 'No effort', efforts: [] },
          ],
        },
      ],
    }
    const workspace = { defaultAgentCredentialId: 'owned-agent', defaultModel: 'full-model', defaultEffort: 'max' }

    // Case 1: channel overrides only the model; incompatible workspace effort is dropped before routing.
    const inherited = resolveSlackDefaults(
      modelChoices,
      {
        defaultEnvironmentId: 'personal',
        defaultAgentCredentialId: null,
        defaultModel: 'no-effort-model',
        defaultEffort: null,
      },
      workspace,
      'personal',
    )
    expect(selectSlackRoute(modelChoices, inherited)).toEqual({
      kind: 'ready',
      environmentId: 'personal',
      agentCredentialId: 'owned-agent',
      model: 'no-effort-model',
      effort: undefined,
    })

    // Case 2: explicit incompatible channel effort opens the picker, and submitting it starts with the model default.
    const incompatible = resolveSlackDefaults(
      modelChoices,
      {
        defaultEnvironmentId: 'personal',
        defaultAgentCredentialId: null,
        defaultModel: 'no-effort-model',
        defaultEffort: 'max',
      },
      workspace,
      'personal',
    )
    expect(selectSlackRoute(modelChoices, incompatible).kind).toBe('choose')

    const { choices: menu } = routeMenu(
      'req-1',
      {
        teamId: 'T1234',
        channelId: 'C1234',
        userId: 'U1234',
        sourceTs: message.ts,
        rootTs: message.ts,
        source: 'mention',
        text: 'Fix bug',
        isDm: false,
      },
      modelChoices,
      incompatible,
      false,
    )
    expect(menu.defaultEffort).toBeUndefined()

    const noEffortIndex = menu.agents.findIndex((agent) => agent.model === 'no-effort-model')
    const submitted = resolveSlackMenuSelection(menu, '0', String(noEffortIndex))
    expect(selectSlackRoute(modelChoices, incompatible, submitted ?? undefined)).toEqual({
      kind: 'ready',
      environmentId: 'personal',
      agentCredentialId: 'owned-agent',
      model: 'no-effort-model',
      effort: undefined,
    })
    // Even if a stale form carried the unsupported effort, explicit selection drops it.
    expect(
      selectSlackRoute(modelChoices, incompatible, {
        environmentId: 'personal',
        agentCredentialId: 'owned-agent',
        model: 'no-effort-model',
        effort: 'max',
      }),
    ).toEqual({
      kind: 'ready',
      environmentId: 'personal',
      agentCredentialId: 'owned-agent',
      model: 'no-effort-model',
      effort: undefined,
    })
  })

  it('asks before using inaccessible, missing, incompatible or ambiguous defaults', () => {
    for (const defaults of [
      { environmentId: 'other-users-environment' },
      { environmentId: 'channel', agentCredentialId: 'other-users-key' },
      { environmentId: 'channel', model: 'other-model' },
      { environmentId: 'channel', effort: 'high' },
      {},
    ])
      expect(selectSlackRoute(choices, defaults).kind).toBe('choose')
    expect(
      selectSlackRoute({ ...choices, agents: [...choices.agents, { ...choices.agents[0]!, id: 'second' }] }, { environmentId: 'personal' })
        .kind,
    ).toBe('choose')
    expect(selectSlackRoute({ ...choices, agents: [] }, { environmentId: 'personal' }).kind).toBe('blocked')
  })

  it('preserves saved effort on modal submissions when default agent and model are unchanged', () => {
    const menu = {
      environments: ['personal'],
      agents: [
        { agentCredentialId: 'owned-agent', model: 'model' },
        { agentCredentialId: 'other-agent', model: 'other' },
      ],
      defaultEffort: { agentCredentialId: 'owned-agent', model: 'model', effort: 'low' },
    }
    const kept = resolveSlackMenuSelection(menu, '0', '0')
    expect(kept).toEqual({ environmentId: 'personal', agentCredentialId: 'owned-agent', model: 'model', effort: 'low' })
    expect(
      selectSlackRoute(
        choices,
        { environmentId: 'personal', agentCredentialId: 'owned-agent', model: 'model', effort: 'low' },
        kept ?? undefined,
      ),
    ).toMatchObject({ kind: 'ready', effort: 'low' })

    const changed = resolveSlackMenuSelection(menu, '0', '1')
    expect(changed).toEqual({ environmentId: 'personal', agentCredentialId: 'other-agent', model: 'other' })
    expect(
      selectSlackRoute(
        choices,
        { environmentId: 'personal', agentCredentialId: 'owned-agent', model: 'model', effort: 'low' },
        {
          environmentId: 'personal',
          agentCredentialId: 'owned-agent',
          model: 'model',
        },
      ),
    ).toMatchObject({ kind: 'ready', effort: 'low' })
  })
})
