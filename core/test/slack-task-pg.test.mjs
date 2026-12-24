/* Run with pnpm --filter core exec tsx test/slack-task-pg.test.mjs against local, migrated Postgres. */
import assert from 'node:assert/strict'
import { createHmac, generateKeyPairSync, randomUUID } from 'node:crypto'
import http from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'

process.env.SLACK_ENABLED = 'true'
process.env.SLACK_CLIENT_ID = '101.202'
process.env.SLACK_CLIENT_SECRET = 'slack-task-test-secret'
process.env.SLACK_SIGNING_SECRET = 'slack-task-test-signing'
process.env.BILLING_ENABLED = 'false'
process.env.GITHUB_APP_SLUG = 'fixture'
process.env.GITHUB_APP_CLIENT_ID = 'fixture-client'
process.env.GITHUB_APP_CLIENT_SECRET = 'fixture-secret'
process.env.GITHUB_APP_PRIVATE_KEY = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
}).privateKey

const { app } = await import('../src/app.js')
const { encrypt } = await import('../src/lib/crypto.js')
const { prisma } = await import('../src/lib/prisma.js')
const { encryptSlackBotCredential, SLACK_REQUIRED_BOT_SCOPES } = await import('../src/lib/slack.js')
const tag = randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase()
const installationId = randomUUID()
const teamId = `T${tag}`
const person = `U1${tag}`
const otherPerson = `U2${tag}`
const channelId = `C${tag}`
const dmId = `D${tag}`
const appId = 'A1234'
const origFetch = globalThis.fetch
const calls = []
const users = []

const server = http.createServer(app)
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}/api/webhooks/slack`

const post = async (path, payload, valid = true) => {
  const isEvent = path === 'events'
  const raw = isEvent ? JSON.stringify(payload) : new URLSearchParams({ payload: JSON.stringify(payload) }).toString()
  const ts = String(Math.floor(Date.now() / 1000))
  const signature = createHmac('sha256', process.env.SLACK_SIGNING_SECRET).update(`v0:${ts}:${raw}`).digest('hex')
  const res = await origFetch(`${base}/${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': isEvent ? 'application/json' : 'application/x-www-form-urlencoded',
      'x-slack-request-timestamp': ts,
      'x-slack-signature': valid ? `v0=${signature}` : 'v0=invalid',
    },
    body: raw,
  })
  return res.status
}

const until = async (look) => {
  for (let attempt = 0; attempt < 100; attempt++) {
    const found = await look()
    if (found) return found
    await delay(25)
  }
  assert.fail('Timed out waiting for Slack dispatch')
}

const findReply = (text, channel, thread) =>
  calls.find((call) => call.body.channel === channel && call.body.thread_ts === thread && call.body.text?.includes(text))

const event = (event) => ({ type: 'event_callback', team_id: teamId, api_app_id: appId, event })
const mention = (ts, user = person, thread_ts) =>
  event({
    type: 'app_mention',
    user,
    channel: channelId,
    ts,
    thread_ts,
    text: '<@U9999> Add a regression test',
  })

const makeUser = async (slackUserId) => {
  const user = await prisma.user.create({
    data: { clerkId: `fixture-${slackUserId}`, email: `${slackUserId}@example.test`, emailVerified: true, clerkUpdatedAt: new Date() },
  })
  users.push(user.id)
  const environment = await prisma.environment.create({
    data: { userId: user.id, name: 'My environment', repos: [{ fullName: 'example/test', baseBranch: 'main' }] },
  })
  const agent = await prisma.providerCredential.create({
    data: { userId: user.id, kind: 'AGENT', provider: 'claude-code', label: 'Test agent', secret: 'fixture', hint: 'fixture' },
  })
  const sandbox = await prisma.providerCredential.create({
    data: { userId: user.id, kind: 'SANDBOX', provider: 'beam', label: 'Test sandbox', secret: 'fixture', hint: 'fixture' },
  })
  await prisma.slackIdentityLink.create({
    data: { installationId, slackTeamId: teamId, slackUserId, userId: user.id, defaultEnvironmentId: environment.id },
  })
  return { user, agent, sandbox, environment }
}

try {
  await prisma.slackInstallation.create({
    data: {
      id: installationId,
      slackTeamId: teamId,
      appId,
      botUserId: 'U9999',
      dmEnabled: true,
      grantedScopes: [...SLACK_REQUIRED_BOT_SCOPES],
      secret: encryptSlackBotCredential(installationId, teamId, {
        botToken: 'fixture-token',
        teamId,
        scope: SLACK_REQUIRED_BOT_SCOPES.join(' '),
        tokenType: 'bot',
      }),
      channelRules: { create: { slackChannelId: channelId, enabled: true, allowSteering: true } },
    },
  })
  const owner = await makeUser(person)
  const neighbor = await makeUser(otherPerson)
  let channelError

  globalThis.fetch = async (url, options) => {
    const endpoint = new URL(String(url))
    if (endpoint.hostname === 'api.github.com') {
      if (endpoint.pathname === '/repos/example/test/installation') return Response.json({ id: 1 })
      if (endpoint.pathname === '/app/installations/1/access_tokens') return Response.json({ token: 'fixture-installation' })
      assert.equal(endpoint.pathname, '/repos/example/test')
      return Response.json({ owner: { login: 'example' }, name: 'test', full_name: 'example/test', default_branch: 'main' })
    }
    assert.equal(endpoint.hostname, 'slack.com', 'test must never reach a sandbox provider')
    const name = endpoint.pathname.split('/').at(-1)
    const body = options?.body ? JSON.parse(options.body) : {}
    calls.push({ name, body })
    if (name === 'conversations.info') {
      if (channelError) return Response.json({ ok: false, error: channelError })
      return Response.json({ ok: true, channel: { id: endpoint.searchParams.get('channel'), is_member: true } })
    }
    if (name === 'views.open') return Response.json({ ok: true, view: { id: `V${calls.length}` } })
    return Response.json({ ok: true })
  }

  const mentionTs = '1771111111.000001'
  assert.equal(await post('events', mention(mentionTs), false), 401)
  assert.deepEqual(await Promise.all([post('events', mention(mentionTs)), post('events', mention(mentionTs))]), [200, 200])
  await until(() => findReply('Connect GitHub first', channelId))
  assert.equal(await prisma.slackTaskRequest.count({ where: { installationId, requestKey: `message:${channelId}:${mentionTs}` } }), 1)
  assert.equal(await prisma.slackTaskBinding.count({ where: { installationId } }), 0)
  assert.equal(await prisma.sandbox.count({ where: { userId: owner.user.id } }), 0)

  const dmTs = '1771111111.000002'
  assert.equal(
    await post('events', event({ type: 'message', channel_type: 'im', channel: dmId, user: person, ts: dmTs, text: 'Run a test' })),
    200,
  )
  assert.equal((await until(() => findReply('Connect GitHub first', dmId, dmTs))).name, 'chat.postMessage')

  const shortcutTs = '1771111111.000003'
  const rootTs = '1771111111.000004'
  const shortcut = {
    type: 'message_action',
    callback_id: 'ask_lunal',
    team: { id: teamId },
    api_app_id: appId,
    channel: { id: channelId },
    user: { id: person },
    trigger_id: 'test-trigger',
    message: { ts: shortcutTs, thread_ts: rootTs, text: 'A selected bot report &amp; alert', bot_id: 'B1234', subtype: 'bot_message' },
  }
  assert.equal(await post('interactions', shortcut, false), 401)
  assert.equal(await post('interactions', shortcut), 200)
  const modal = (await until(() => calls.find(({ name, body }) => name === 'views.update' && body.view.submit))).body.view
  assert.match(JSON.stringify(modal), /A selected bot report & alert/)
  assert.equal(await prisma.task.count({ where: { userId: owner.user.id } }), 0)
  const submit = {
    type: 'view_submission',
    team: { id: teamId },
    api_app_id: appId,
    user: { id: person },
    view: {
      callback_id: modal.callback_id,
      private_metadata: modal.private_metadata,
      state: {
        values: {
          prompt: { value: { value: 'Add a regression test' } },
          environment: { value: { selected_option: { value: '0' } } },
          agent: { value: { selected_option: { value: '0' } } },
        },
      },
    },
  }
  assert.equal(await post('interactions', submit), 200)
  await until(() => findReply('Connect GitHub first', channelId, rootTs))
  assert.equal(await post('interactions', submit), 200)
  assert.equal(calls.filter(({ body }) => body.thread_ts === rootTs && body.text?.includes('Connect GitHub first')).length, 1)

  const chooserTs = '1771111111.000007'
  await prisma.slackIdentityLink.update({
    where: { slackTeamId_slackUserId: { slackTeamId: teamId, slackUserId: person } },
    data: { defaultEnvironmentId: null },
  })
  assert.equal(await post('events', mention(chooserTs)), 200)
  const picker = await until(() => findReply('Choose an environment', channelId))
  const pendingId = picker.body.blocks.find(({ type }) => type === 'actions').elements[0].value
  assert.equal(
    await post('interactions', {
      type: 'block_actions',
      team: { id: teamId },
      user: { id: person },
      api_app_id: appId,
      trigger_id: 'picker-trigger',
      actions: [{ action_id: 'lunal_choose_route', value: pendingId }],
    }),
    200,
  )
  await until(() => calls.find(({ name, body }) => name === 'views.update' && body.view.private_metadata === pendingId))
  await prisma.slackInstallation.update({ where: { id: installationId }, data: { policyVersion: { increment: 1 } } })
  assert.equal(await post('interactions', { ...submit, view: { ...submit.view, private_metadata: pendingId } }), 200)
  await until(() => findReply('workspace policy changed', channelId))
  assert.equal(await prisma.task.count({ where: { userId: owner.user.id } }), 0)

  // Existing bound chat. Archive the fixture to prevent any agent or sandbox calls.
  const task = await prisma.task.create({
    data: {
      userId: owner.user.id,
      repoFullName: 'example/test',
      title: 'Test binding',
      archivedAt: new Date(),
      sandboxCredentialId: owner.sandbox.id,
      agentCredentialId: owner.agent.id,
      chats: { create: { number: 0 } },
    },
    include: { chats: true },
  })
  const data = { installationId, channelId, threadTs: rootTs, ownerId: owner.user.id, taskId: task.id, chatId: task.chats[0].id }
  const bindings = await Promise.all([
    prisma.slackTaskBinding.createMany({ data, skipDuplicates: true }),
    prisma.slackTaskBinding.createMany({ data, skipDuplicates: true }),
  ])
  assert.equal(
    bindings.reduce((sum, result) => sum + result.count, 0),
    1,
  )
  assert.equal(await post('events', mention('1771111111.000005', otherPerson, rootTs)), 200)
  await until(() => findReply('another Lunal task owner', channelId, rootTs))
  assert.equal(await post('events', mention('1771111111.000006', person, rootTs)), 200)
  await until(() => findReply('Unarchive this task', channelId, rootTs))
  assert.equal(await prisma.taskMessage.count({ where: { taskId: task.id } }), 0)

  // Deleting the chat frees its Slack thread. The other user's different
  // thread can start with their personal environment and credential.
  await prisma.taskChat.delete({ where: { id: task.chats[0].id } })
  assert.equal(await prisma.slackTaskBinding.count({ where: { installationId, threadTs: rootTs } }), 0)
  const otherTask = await prisma.task.create({
    data: {
      userId: owner.user.id,
      repoFullName: 'example/test',
      title: 'Mismatch check',
      archivedAt: new Date(),
      sandboxCredentialId: owner.sandbox.id,
      agentCredentialId: owner.agent.id,
      chats: { create: { number: 0 } },
    },
    include: { chats: true },
  })
  await assert.rejects(
    prisma.slackTaskBinding.create({
      data: {
        installationId,
        channelId,
        threadTs: '1771111111.009999',
        ownerId: owner.user.id,
        taskId: task.id,
        chatId: otherTask.chats[0].id,
      },
    }),
    (error) => error?.code === 'P2003',
  )
  await prisma.task.delete({ where: { id: otherTask.id } })
  const override = await prisma.environment.create({
    data: { userId: owner.user.id, name: 'R&D', repos: [{ fullName: 'example/test', baseBranch: 'main' }] },
  })
  const personal = owner.environment
  await prisma.slackIdentityLink.update({
    where: { slackTeamId_slackUserId: { slackTeamId: teamId, slackUserId: person } },
    data: { defaultEnvironmentId: personal.id },
  })
  await prisma.slackChannelRule.update({
    where: { installationId_slackChannelId: { installationId, slackChannelId: channelId } },
    data: { defaultEnvironmentId: personal.id, defaultAgentCredentialId: owner.agent.id },
  })
  await prisma.slackInstallation.update({
    where: { id: installationId },
    data: { defaultAgentCredentialId: owner.agent.id, defaultModel: 'admin-only-model' },
  })
  const fixtureId = Number.parseInt(tag.slice(0, 6), 16)
  for (const [index, fixture] of [owner, neighbor].entries()) {
    await prisma.gitHubConnection.create({
      data: {
        userId: fixture.user.id,
        githubUserId: fixtureId * 2 + index,
        login: `fixture-${index}`,
        secret: encrypt(JSON.stringify({ accessToken: 'fixture-github' }), `github-connection:${fixture.user.id}`),
      },
    })
  }
  const ownerTs = '1771111111.000008'
  const neighborTs = '1771111111.000009'
  const ownerStart = mention(ownerTs, person, rootTs)
  ownerStart.event.text = '<@U9999> env="R&amp;D" Check a &amp;&amp; b with <https://example.test|docs>'
  assert.deepEqual(
    await Promise.all([post('events', ownerStart), post('events', ownerStart), post('events', mention(neighborTs, otherPerson))]),
    [200, 200, 200],
  )
  await until(() => findReply('Lunal task started', channelId, rootTs))
  await until(() => findReply('Lunal task started', channelId, neighborTs))
  const readTask = (threadTs) =>
    prisma.slackTaskBinding.findUnique({
      where: { installationId_channelId_threadTs: { installationId, channelId, threadTs } },
      include: { task: { include: { messages: true } }, chat: true },
    })
  const own = await readTask(rootTs)
  const theirs = await readTask(neighborTs)
  assert.equal(own.task.environmentId, override.id)
  assert.equal(own.task.agentCredentialId, owner.agent.id)
  assert.equal(own.chat.taskId, own.taskId)
  assert.match(own.task.messages.find(({ role }) => role === 'USER').content, /Check a && b with docs \(https:\/\/example.test\)/)
  assert.equal(theirs.task.environmentId, neighbor.environment.id)
  assert.equal(theirs.task.agentCredentialId, neighbor.agent.id)
  assert.notEqual(theirs.task.model, 'admin-only-model')
  assert.equal(await prisma.task.count({ where: { userId: owner.user.id } }), 2)
  assert.equal(await prisma.task.count({ where: { userId: neighbor.user.id } }), 1)
  // The fixture sandbox credential cannot provision. The committed task and
  // binding are nevertheless real, and no provider receives a call.
  await until(async () => (await readTask(rootTs))?.task.status === 'FAILED')
  await until(async () => (await readTask(neighborTs))?.task.status === 'FAILED')
  await prisma.task.delete({ where: { id: theirs.taskId } })
  assert.equal(await readTask(neighborTs), null)

  const fileTs = '1771111111.000010'
  assert.equal(
    await post(
      'events',
      event({ type: 'message', subtype: 'file_share', channel_type: 'im', channel: dmId, user: person, ts: fileTs, text: '' }),
    ),
    200,
  )
  await until(() => findReply('Slack attachments are not imported yet', dmId, fileTs))

  const missingTs = '1771111111.000011'
  const callsBeforeMissing = calls.length
  const tasksBeforeMissing = await prisma.task.count({ where: { userId: owner.user.id } })
  channelError = 'channel_not_found'
  assert.equal(await post('events', mention(missingTs)), 200)
  await until(() => calls.slice(callsBeforeMissing).some(({ name }) => name === 'conversations.info'))
  await delay(50)
  assert.equal(
    calls.slice(callsBeforeMissing).some(({ name }) => name === 'chat.postEphemeral' || name === 'chat.postMessage'),
    false,
  )
  assert.equal(await prisma.task.count({ where: { userId: owner.user.id } }), tasksBeforeMissing)
  channelError = 'token_revoked'
  assert.equal(await post('events', mention('1771111111.000012')), 200)
  await until(
    async () => (await prisma.slackInstallation.findUniqueOrThrow({ where: { id: installationId } })).status === 'RECONNECT_REQUIRED',
  )

  console.log('PASS: signed Slack ingress, task and chat bindings, default routing, decoded overrides, preflight denial, and revocation')
} finally {
  globalThis.fetch = origFetch
  await new Promise((resolve) => server.close(resolve))
  await prisma.slackInstallation.deleteMany({ where: { id: installationId } })
  await prisma.user.deleteMany({ where: { id: { in: users } } })
  await prisma.$disconnect()
}
