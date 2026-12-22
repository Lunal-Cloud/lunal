import type { Environment, Sandbox } from '../generated/prisma/client.js'
import { decrypt, encrypt } from '../lib/crypto.js'
import { HttpError } from '../lib/http-error.js'
import { previewOrigin, previewsArePublic } from '../lib/preview-url.js'
import { prisma } from '../lib/prisma.js'
import { callSandbox } from './daemon-service.js'
import { environmentVars, repoEnvironmentVars, splitRepoEnvKey } from './environment-service.js'
import { keepOutOfGit, quote, sandboxRepos, tail, toDotenv } from './repo-service.js'
import { markSetup, setupOf } from './sandbox-setup.js'

/*
 * An environment's variables, changed while a sandbox of it is up. What each
 * sandbox was given is kept on its row (encrypted: it's the values), so a
 * message compares the two and touches the sandbox only when they differ.
 *
 * Repo variables: only the .env files that changed, and in them only the
 * variables that changed; whatever else was written there stays.
 * Shared variables: set on the sandbox when it's made, which can't be changed
 * from outside, so changed ones go with each agent start and new terminal.
 */

type Vars = Record<string, string>

const context = (sandboxId: string) => `sandbox-vars:${sandboxId}`

const read = <T>(sandbox: Pick<Sandbox, 'id' | 'setup'>, key: 'sharedVars' | 'fileVars'): T | null => {
  const saved = setupOf(sandbox)[key]
  if (typeof saved !== 'string') return null
  try {
    return JSON.parse(decrypt(saved, context(sandbox.id))) as T
  } catch {
    // Saved under another encryption key: as if never noted.
    return null
  }
}

const note = (sandboxId: string, key: 'sharedVars' | 'fileVars', value: unknown) =>
  markSetup(sandboxId, { [key]: encrypt(JSON.stringify(value), context(sandboxId)) })

/** Notes the shared variables a sandbox was made with. */
export const noteSharedVars = (sandboxId: string, vars: Vars) => note(sandboxId, 'sharedVars', vars)

/** Notes the repo variables just written to a sandbox's files. */
export const noteFileVars = (sandboxId: string, vars: Record<string, Vars>) => note(sandboxId, 'fileVars', vars)

const own = <T>(record: Record<string, T>, key: string): T | undefined => (Object.hasOwn(record, key) ? record[key] : undefined)

/** What changed from one set to the other: a value to set, or null to remove. */
export const changedVars = (before: Vars, after: Vars): Record<string, string | null> => ({
  ...Object.fromEntries(Object.keys(before).filter((name) => own(after, name) === undefined).map((name) => [name, null])),
  ...Object.fromEntries(Object.entries(after).filter(([name, value]) => own(before, name) !== value)),
})

/** Each .env file with changes since it was last written: only those. */
const changedFiles = (sandbox: Pick<Sandbox, 'id' | 'setup'>, after: Record<string, Vars>) => {
  const before = read<Record<string, Vars>>(sandbox, 'fileVars') ?? {}
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .map((key) => ({ key, changes: changedVars(own(before, key) ?? {}, own(after, key) ?? {}) }))
    .filter(({ changes }) => Object.keys(changes).length > 0)
}

/** Whether the sandbox's .env files have the environment's variables as they are now. Asks nothing of the sandbox. */
export const envFilesCurrent = (sandbox: Pick<Sandbox, 'id' | 'setup'>, environment: Environment | null) =>
  !environment || changedFiles(sandbox, repoEnvironmentVars(environment)).length === 0

/**
 * A .env file with some variables set or removed, and every other line as it
 * was. A set one keeps its place (the last, which is the one that counts,
 * when it's there twice); a new one goes at the end.
 */
export const mergeDotenv = (text: string, changes: Record<string, string | null>) => {
  // Assignments with all their lines: a quoted value may span several.
  const assignment =
    /^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)[ \t]*=[ \t]*(?:"(?:\\[\s\S]|[^"\\])*"[^\n]*|'[^']*'[^\n]*|`[^`]*`[^\n]*|[^\n]*)(?:\n|$)/gm
  const last = new Map<string, number>()
  for (const match of text.matchAll(assignment)) last.set(match[1]!, match.index)
  let merged = text.replace(assignment, (line: string, name: string, at: number) => {
    const value = own(changes, name)
    if (value === undefined) return line
    if (value === null) return ''
    return last.get(name) === at ? toDotenv({ [name]: value }) : line
  })
  for (const [name, value] of Object.entries(changes)) {
    if (value === null || last.has(name)) continue
    if (merged && !merged.endsWith('\n')) merged += '\n'
    merged += toDotenv({ [name]: value })
  }
  return merged
}

/** Brings the sandbox's .env files up to date with the environment, where they aren't. */
export const updateEnvFiles = async (userId: string, sandbox: Sandbox, environment: Environment | null) => {
  if (!environment) return
  const vars = repoEnvironmentVars(environment)
  const changed = changedFiles(sandbox, vars)
  if (!changed.length) return
  const repos = sandboxRepos(sandbox)
  const exec = (command: string, env?: Vars) =>
    callSandbox(userId, sandbox.id, 'exec', { command, env, timeoutMs: 30_000 }, { timeoutMs: 40_000 })

  for (const { key, changes } of changed) {
    const split = splitRepoEnvKey(key)
    // A repo added to the environment since isn't in this sandbox.
    const repo = split && repos.find((candidate) => candidate.fullName.toLowerCase() === split.repo.toLowerCase())
    if (!split || !repo) continue
    const file = quote(split.path)
    const check = (result: { exitCode: number | null; stdout: string; stderr: string }) => {
      if (result.exitCode === 0) return
      throw new HttpError(422, 'env_file_failed', `Couldn't update ${repo.fullName}'s ${split.path}: ${tail(result.stderr || result.stdout)}`)
    }
    // Between markers: a cut-off answer must not become a cut-off file.
    const current = await exec(`set -e\ncd ${quote(repo.path)}\nprintf '<'\nif [ -f ${file} ]; then base64 < ${file} | tr -d '\\r\\n'; fi\nprintf '>'`)
    check(current)
    const body = /<([A-Za-z0-9+/=]*)>/.exec(current.stdout)?.[1]
    if (body === undefined) throw new HttpError(422, 'env_file_failed', `Couldn't read ${repo.fullName}'s ${split.path} to update it.`)
    const text = Buffer.from(body, 'base64').toString('utf8')
    const merged = mergeDotenv(text, changes)
    if (merged === text) continue
    check(
      await exec(
        [
          'set -e',
          `cd ${quote(repo.path)}`,
          'umask 077',
          `mkdir -p "$(dirname ${file})"`,
          `printf %s "$LUNAL_REPO_ENV" | base64 -d > ${file}`,
          `chmod 600 ${file}`,
          keepOutOfGit(split.path),
        ].join('\n'),
        { LUNAL_REPO_ENV: Buffer.from(merged).toString('base64') },
      ),
    )
  }
  await noteFileVars(sandbox.id, vars)
}

/** Set by the sandbox itself: a changed one would break finding programs, or the home folder. */
const FIXED = new Set(['PATH', 'HOME'])

/**
 * Shared variables that differ from what the sandbox was made with, for an
 * agent or terminal starting in it. A removed one is empty: it can't be unset
 * from here. Once a variable has changed it's always sent, so changing it back
 * works too. `before` null: made before this was kept, so all are sent.
 */
export const sharedVarChanges = (before: Record<string, string | null> | null, after: Vars) => {
  const env: Vars = {}
  const next: Record<string, string | null> = { ...before }
  for (const name of new Set([...Object.keys(before ?? {}), ...Object.keys(after)])) {
    const value = own(after, name)
    if (FIXED.has(name) || (value !== undefined && own(before ?? {}, name) === value)) continue
    env[name] = value ?? ''
    next[name] = null
  }
  return { env, next }
}

/** Expo's dev server, unless it's told another port. */
const EXPO_PORT = 8081

/**
 * Set by Lunal in every agent and terminal. Expo puts this address in its QR
 * code and in what it serves a phone, in place of the sandbox's own, which a
 * phone can't reach. Only Expo reads it.
 */
const lunalVars = (sandboxId: string): Vars => (previewsArePublic ? { EXPO_PACKAGER_PROXY_URL: previewOrigin(sandboxId, EXPO_PORT) } : {})

/** What an agent or terminal starting in the sandbox needs on top of the sandbox's own variables: Lunal's, then the shared ones that changed. */
export const liveSharedVars = async (sandboxId: string): Promise<Vars> => {
  const sandbox = await prisma.sandbox.findUnique({
    where: { id: sandboxId },
    select: { id: true, setup: true, tasks: { select: { environment: true }, take: 1 } },
  })
  const environment = sandbox?.tasks[0]?.environment
  if (!sandbox) return {}
  if (!environment) return lunalVars(sandboxId)
  const after = environmentVars(environment)
  // The environment's own value wins. Set when the sandbox was made, it may not be among those sent.
  const ours = Object.fromEntries(Object.entries(lunalVars(sandboxId)).filter(([name]) => own(after, name) === undefined))
  const before = read<Record<string, string | null>>(sandbox, 'sharedVars')
  const { env, next } = sharedVarChanges(before, after)
  if (!before || Object.keys(next).some((name) => own(before, name) !== next[name])) await note(sandboxId, 'sharedVars', next)
  // Ours last: one of the same name taken out of the environment is sent empty.
  return { ...env, ...ours }
}
