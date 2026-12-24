import { randomUUID } from 'node:crypto'
import express, { Router, type Request } from 'express'
import { slackEnabled } from '../config/env.js'
import { verifySlackRequestSignature } from '../lib/slack-signature.js'
import { logSlackTaskFailure } from '../lib/slack-task-log.js'
import { normalizeSlackTaskEvent, parseSlackTaskInteraction } from '../lib/slack-task-input.js'
import { dispatchSlackTaskEvent, dispatchSlackTaskInteraction, slackTaskSubmissionError } from '../services/slack-task-service.js'
import { createSlackLinkChallenge } from '../services/slack-link-service.js'
import { processSlackLifecycleEvent, type SlackEventCallbackPayload } from '../services/slack-revocation-service.js'

export const slackWebhooksRouter = Router()

const verified = (req: Request) =>
  Buffer.isBuffer(req.body) &&
  verifySlackRequestSignature({
    rawBody: req.body,
    timestamp: req.header('x-slack-request-timestamp'),
    signature: req.header('x-slack-signature'),
  })

import { slackClarificationAcknowledgement, submitSlackClarification } from '../services/slack-clarifications.js'

const dispatch = (requestId: string, work: Promise<unknown>) => {
  void work.catch((error: unknown) => logSlackTaskFailure('webhook dispatch', requestId, error))
}

const ephemeral = (text: string) => ({
  response_type: 'ephemeral' as const,
  text,
})

/**
 * Slack ingress router. Signature verification requires exact raw bytes, so
 * this router parses its own bodies and MUST be mounted before express.json().
 */
slackWebhooksRouter.post('/commands', express.raw({ type: 'application/x-www-form-urlencoded', limit: '100kb' }), async (req, res) => {
  if (!slackEnabled) {
    res.status(503).json(ephemeral('Lunal Slack integration is not enabled on this server.'))
    return
  }

  if (!verified(req)) {
    res.status(401).json({ error: { code: 'invalid_signature', message: 'Slack request verification failed.' } })
    return
  }

  const params = new URLSearchParams(req.body.toString('utf8'))
  const command = (params.get('command') ?? '').trim().toLowerCase()
  const subcommand = (params.get('text') ?? '').trim().toLowerCase()
  const slackTeamId = (params.get('team_id') ?? '').trim()
  const slackUserId = (params.get('user_id') ?? '').trim()
  const slackUsername = (params.get('user_name') ?? '').trim() || null

  if (!slackTeamId || !slackUserId) {
    res.status(400).json(ephemeral('Missing Slack workspace or user identifier.'))
    return
  }

  if (command !== '/lunal') {
    res.json(ephemeral('Unsupported command. Try `/lunal link`.'))
    return
  }

  if (subcommand === 'link') {
    const result = await createSlackLinkChallenge({
      slackTeamId,
      slackUserId,
      slackUsername,
    })

    if (!result.ok) {
      if (result.reason === 'reconnect_required') {
        res.json(ephemeral('This workspace connection needs to be reauthorized by a Lunal integration admin before linking accounts.'))
        return
      }
      res.json(ephemeral('This Slack workspace is not connected to Lunal. Ask a workspace admin to install and connect it.'))
      return
    }

    res.json(
      ephemeral(
        `Open this single-use link (valid for 10 minutes) to connect your Slack account to Lunal:\n${result.linkUrl}\nDo not share this link with anyone.`,
      ),
    )
    return
  }

  res.json(ephemeral('Available command: `/lunal link` — connect your Slack account to your Lunal account.'))
})

slackWebhooksRouter.post('/events', express.raw({ type: 'application/json', limit: '256kb' }), async (req, res) => {
  if (!slackEnabled) {
    res.status(503).json({ error: { code: 'slack_disabled', message: 'Slack integration is not enabled.' } })
    return
  }

  if (!verified(req)) {
    res.status(401).json({ error: { code: 'invalid_signature', message: 'Slack request verification failed.' } })
    return
  }

  let payload: unknown
  try {
    payload = JSON.parse(req.body.toString('utf8'))
  } catch {
    res.status(400).json({ error: { code: 'invalid_json', message: 'Malformed JSON body.' } })
    return
  }

  if (!payload || typeof payload !== 'object') {
    res.status(400).json({ error: { code: 'invalid_body', message: 'Invalid Slack event payload.' } })
    return
  }

  const type = (payload as { type?: unknown }).type
  if (type === 'url_verification') {
    const challenge = (payload as { challenge?: unknown }).challenge
    if (typeof challenge !== 'string') {
      res.status(400).json({ error: { code: 'invalid_body', message: 'Missing verification challenge.' } })
      return
    }
    res.json({ challenge })
    return
  }

  const taskInput = normalizeSlackTaskEvent(payload)
  if (taskInput) {
    res.status(200).end()
    dispatch(`${taskInput.channelId}:${taskInput.sourceTs}`, dispatchSlackTaskEvent(taskInput))
    return
  }

  if (type === 'event_callback') {
    const result = await processSlackLifecycleEvent(payload as SlackEventCallbackPayload)
    res.json({ ok: true, ...result })
    return
  }

  res.json({ ok: true, handled: false, ignored: 'unsupported_type' })
})

slackWebhooksRouter.post('/interactions', express.raw({ type: 'application/x-www-form-urlencoded', limit: '1mb' }), async (req, res) => {
  if (!slackEnabled) {
    res.sendStatus(503)
    return
  }
  if (!verified(req)) {
    res.sendStatus(401)
    return
  }

  let interaction
  try {
    const form = new URLSearchParams(req.body.toString('utf8'))
    interaction = parseSlackTaskInteraction(JSON.parse(form.get('payload') ?? 'null'))
  } catch {
    res.sendStatus(400)
    return
  }
  if (!interaction) {
    res.status(200).end()
    return
  }
  if (interaction.type === 'view_submission' && interaction.view.callback_id === 'lunal_answer_question') {
    const acknowledgement = slackClarificationAcknowledgement(interaction.view)
    res.json(acknowledgement)
    if (acknowledgement.response_action === 'update') {
      dispatch(
        interaction.view.private_metadata,
        submitSlackClarification(interaction.view, {
          teamId: interaction.team.id,
          userId: interaction.user.id,
          appId: interaction.api_app_id,
        }),
      )
    }
    return
  }
  if (interaction.type === 'view_submission') {
    const error = await slackTaskSubmissionError(interaction)
    if (error) {
      res.json({ response_action: 'errors', errors: { prompt: error } })
      return
    }
  }

  res.status(200).end()
  const requestId =
    interaction.type === 'view_submission'
      ? interaction.view.private_metadata
      : interaction.type === 'block_actions'
        ? interaction.actions[0].value
        : randomUUID()
  dispatch(requestId, dispatchSlackTaskInteraction(interaction))
})
