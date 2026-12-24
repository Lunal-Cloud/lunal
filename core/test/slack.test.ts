import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  decryptSlackBotCredential,
  encryptSlackBotCredential,
  hashSlackChallengeToken,
  missingRequiredSlackScopes,
  normalizeSlackScopes,
  SLACK_OPTIONAL_BOT_SCOPES,
  SLACK_REQUIRED_BOT_SCOPES,
  slackCapabilitiesFromScopes,
  toSlackChannelRuleView,
  toSlackIdentityLinkView,
  toSlackInstallationView,
} from '../src/lib/slack.js'
import type { SlackChannelRule, SlackIdentityLink, SlackInstallation } from '../src/generated/prisma/client.js'
import { redactSecrets } from '../src/lib/redact-logs.js'

const savedEnv = { ...process.env }

const restoreEnv = () => {
  for (const key of Object.keys(process.env)) {
    if (!(key in savedEnv)) delete process.env[key]
  }
  Object.assign(process.env, savedEnv)
}

const loadSlackEnv = async (overrides: Record<string, string | undefined>) => {
  vi.resetModules()
  restoreEnv()
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  const envMod = await import('../src/config/env.js')
  const slackMod = await import('../src/lib/slack.js')
  return { envMod, slackMod }
}

afterEach(() => {
  restoreEnv()
  vi.restoreAllMocks()
  vi.resetModules()
})

describe('Slack environment configuration', () => {
  it('defaults off and stays inactive when unconfigured', async () => {
    const { envMod } = await loadSlackEnv({
      SLACK_ENABLED: undefined,
      SLACK_CLIENT_ID: undefined,
      SLACK_CLIENT_SECRET: undefined,
      SLACK_SIGNING_SECRET: undefined,
      SLACK_REDIRECT_URL: undefined,
    })
    expect(envMod.env.SLACK_ENABLED).toBe(false)
    expect(envMod.slackConfigured).toBe(false)
    expect(envMod.slackEnabled).toBe(false)
  })

  it('stays disabled with a warning when enabled without credentials', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { envMod, slackMod } = await loadSlackEnv({
      SLACK_ENABLED: 'true',
      SLACK_CLIENT_ID: undefined,
      SLACK_CLIENT_SECRET: undefined,
      SLACK_SIGNING_SECRET: undefined,
    })
    expect(envMod.slackConfigured).toBe(false)
    expect(envMod.slackEnabled).toBe(false)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('SLACK_ENABLED is true'))
    expect(() => slackMod.getSlackConfig()).toThrow('Slack integration is not enabled')
  })

  it('stays inactive when credentials are present but feature flag is off', async () => {
    const { envMod, slackMod } = await loadSlackEnv({
      SLACK_ENABLED: 'false',
      SLACK_CLIENT_ID: '123.456',
      SLACK_CLIENT_SECRET: 'secret-value',
      SLACK_SIGNING_SECRET: 'signing-value',
    })
    expect(envMod.slackConfigured).toBe(true)
    expect(envMod.slackEnabled).toBe(false)
    expect(() => slackMod.getSlackConfig()).toThrow('Slack integration is not enabled')
  })

  it('returns the default and custom redirect URLs when enabled and configured', async () => {
    const first = await loadSlackEnv({
      SLACK_ENABLED: 'true',
      SLACK_CLIENT_ID: '123.456',
      SLACK_CLIENT_SECRET: 'secret-value',
      SLACK_SIGNING_SECRET: 'signing-value',
      SLACK_REDIRECT_URL: undefined,
    })
    expect(first.envMod.slackEnabled).toBe(true)
    expect(first.slackMod.getSlackConfig()).toEqual({
      clientId: '123.456',
      clientSecret: 'secret-value',
      signingSecret: 'signing-value',
      redirectUrl: 'http://localhost:3000/slack/callback',
    })

    const second = await loadSlackEnv({
      SLACK_ENABLED: '1',
      SLACK_CLIENT_ID: '123.456',
      SLACK_CLIENT_SECRET: 'secret-value',
      SLACK_SIGNING_SECRET: 'signing-value',
      SLACK_REDIRECT_URL: 'https://app.lunal.test/slack/callback',
    })
    expect(second.slackMod.getSlackConfig().redirectUrl).toBe('https://app.lunal.test/slack/callback')
  })

  it('rejects partial Slack credentials', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const exit = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit:${code}`)
    })
    await expect(
      loadSlackEnv({
        SLACK_CLIENT_ID: '123.456',
        SLACK_CLIENT_SECRET: undefined,
        SLACK_SIGNING_SECRET: undefined,
      }),
    ).rejects.toThrow('exit:1')
    expect(exit).toHaveBeenCalledWith(1)
  })
})

describe('Slack credential encryption and token hygiene', () => {
  it('binds encrypted bot credentials to installation ID and team ID', () => {
    const credential = {
      botToken: 'xoxb-1234567890-1234567890-abcdef123456',
      teamId: 'T11111111',
      botUserId: 'U99999999',
      appId: 'A12345678',
      scope: 'app_mentions:read,chat:write',
      tokenType: 'bot' as const,
    }

    const envelope = encryptSlackBotCredential('inst_1', 'T11111111', credential)
    expect(envelope).not.toContain(credential.botToken)
    expect(decryptSlackBotCredential('inst_1', 'T11111111', envelope)).toEqual(credential)

    expect(() => decryptSlackBotCredential('inst_2', 'T11111111', envelope)).toThrow()
    expect(() => decryptSlackBotCredential('inst_1', 'T22222222', envelope)).toThrow()
  })

  it('hashes challenge tokens without returning the raw token', () => {
    const digest = hashSlackChallengeToken('raw-secret-challenge')
    expect(digest).toMatch(/^[a-f0-9]{64}$/)
    expect(digest).not.toContain('raw-secret-challenge')
    expect(hashSlackChallengeToken('raw-secret-challenge')).toBe(digest)
  })

  it('redacts Slack bot tokens in server logs', () => {
    const token = 'xoxb-1234567890-1234567890-abcdef123456'
    expect(redactSecrets(`Slack error with ${token}`)).not.toContain(token)
  })
})

describe('Slack scopes, capabilities, and web serializers', () => {
  it('keeps inbound DM scope distinct from channel history context scopes', () => {
    const scopes = normalizeSlackScopes(SLACK_REQUIRED_BOT_SCOPES.join(','))
    const capabilities = slackCapabilitiesFromScopes(scopes)

    expect(capabilities).toEqual({
      mentions: true,
      dms: true,
      posting: true,
      slashCommands: true,
      channels: true,
      publicChannelHistory: false,
      privateChannelHistory: false,
      fileImport: false,
    })
    expect(missingRequiredSlackScopes(scopes)).toEqual([])

    const withOptional = slackCapabilitiesFromScopes([...scopes, ...SLACK_OPTIONAL_BOT_SCOPES])
    expect(withOptional.publicChannelHistory).toBe(true)
    expect(withOptional.privateChannelHistory).toBe(true)
    expect(withOptional.fileImport).toBe(true)
  })

  it('never leaks encrypted secrets or bot tokens in installation views', () => {
    const now = new Date('2026-12-23T00:00:00.000Z')
    const secretEnvelope = encryptSlackBotCredential('inst_1', 'T11111111', {
      botToken: 'xoxb-secret-token-value',
      teamId: 'T11111111',
      scope: 'chat:write,app_mentions:read',
      tokenType: 'bot',
    })
    const row: SlackInstallation = {
      id: 'inst_1',
      slackTeamId: 'T11111111',
      teamName: 'Acme',
      slackEnterpriseId: null,
      appId: 'A123',
      botUserId: 'Ubot',
      status: 'ACTIVE',
      version: 2,
      policyVersion: 3,
      secret: secretEnvelope,
      grantedScopes: ['chat:write', 'app_mentions:read'],
      dmEnabled: false,
      threadContextEnabled: false,
      fileImportEnabled: false,
      defaultOutputMode: 'STATUS_AND_LINK',
      restrictToAllowedUsers: false,
      allowedSlackUserIds: [],
      defaultAgentCredentialId: null,
      defaultModel: null,
      defaultEffort: null,
      installedByUserId: 'user_1',
      lastVerifiedAt: now,
      lastRevokedAt: null,
      lastError: null,
      disconnectedAt: null,
      createdAt: now,
      updatedAt: now,
    }

    const view = toSlackInstallationView(row, { isAdmin: true })
    expect(view).not.toHaveProperty('secret')
    expect(JSON.stringify(view)).not.toContain(secretEnvelope)
    expect(JSON.stringify(view)).not.toContain('xoxb-secret-token-value')
    expect(view.capabilities.posting).toBe(true)
    expect(view.capabilities.mentions).toBe(true)
    expect(view.capabilities.dms).toBe(false)
    expect(view.missingRequiredScopes).toContain('im:history')
    expect(view.isAdmin).toBe(true)
    expect(view.version).toBe(2)
    expect(view.policyVersion).toBe(3)
  })

  it('serializes identity links and channel rules cleanly', () => {
    const now = new Date('2026-12-23T00:00:00.000Z')
    const link: SlackIdentityLink = {
      id: 'link_1',
      installationId: 'inst_1',
      slackTeamId: 'T11111111',
      slackUserId: 'U12345678',
      slackDisplayName: 'Alex',
      slackUsername: 'alex',
      userId: 'user_1',
      status: 'ACTIVE',
      version: 4,
      defaultEnvironmentId: 'env_1',
      linkedAt: now,
      unlinkedAt: null,
      createdAt: now,
      updatedAt: now,
    }
    const rule: SlackChannelRule = {
      id: 'rule_1',
      installationId: 'inst_1',
      slackTeamId: 'T11111111',
      slackChannelId: 'C12345678',
      channelName: 'engineering',
      enabled: true,
      allowSteering: false,
      threadContextEnabled: null,
      fileImportEnabled: false,
      outputMode: 'STATUS_AND_LINK',
      defaultEnvironmentId: 'env_1',
      defaultAgentCredentialId: null,
      defaultModel: null,
      defaultEffort: null,
      policyVersion: 2,
      createdAt: now,
      updatedAt: now,
    }

    expect(toSlackIdentityLinkView(link)).toMatchObject({
      slackTeamId: 'T11111111',
      slackUserId: 'U12345678',
      version: 4,
      status: 'ACTIVE',
      linkedAt: now.toISOString(),
    })
    expect(toSlackIdentityLinkView(link)).not.toHaveProperty('userId')
    expect(toSlackChannelRuleView(rule)).toMatchObject({
      slackChannelId: 'C12345678',
      enabled: true,
      policyVersion: 2,
    })
  })
})

describe('Slack app manifest', () => {
  it('requests required scopes only and disables org-wide installs', () => {
    const manifestPath = fileURLToPath(new URL('../slack/app-manifest.yaml', import.meta.url))
    const manifest = readFileSync(manifestPath, 'utf8')

    expect(manifest).toContain('org_deploy_enabled: false')
    expect(manifest).toContain('app_uninstalled')
    expect(manifest).toContain('tokens_revoked')
    expect(manifest).toContain('callback_id: ask_lunal')
    expect(manifest).toContain('/api/webhooks/slack/interactions')
    expect(manifest).toContain('command: /lunal')
    expect(manifest).toContain('messages_tab_enabled: true')
    expect(manifest).toContain('messages_tab_read_only_enabled: false')
    for (const scope of SLACK_REQUIRED_BOT_SCOPES) {
      expect(manifest).toContain(`      - ${scope}`)
    }
    for (const scope of SLACK_OPTIONAL_BOT_SCOPES) {
      expect(manifest).not.toContain(`      - ${scope}`)
    }
  })
})
