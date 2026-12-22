import { createHash } from 'node:crypto'
import { posix } from 'node:path'
import type { Environment, Sandbox } from '../generated/prisma/client.js'
import { HttpError } from '../lib/http-error.js'
import { callSandbox } from './daemon-service.js'
import { environmentRepoScripts, environmentVars, repoEnvironmentVars, repoSetupScripts, splitRepoFolderKey } from './environment-service.js'
import { quote, sandboxRepos, tail } from './repo-service.js'
import { markSetup, setupOf } from './sandbox-setup.js'

/*
 * An environment's setup and update scripts, run in a task's sandbox once its
 * repos (and their .env files) are there: setup, then update. A marker in the
 * sandbox, named for the scripts, says they succeeded: a sandbox used again
 * skips them, a changed script runs them again (a changed variable doesn't: a
 * small edit shouldn't cost a full install), and a failed run tries again with the next message.
 *
 * As others do it: non-interactive (CI=1, no stdin), with the environment's
 * variables, in the repo (or the folder holding several); a failure stops the
 * task with the command's exit code and the end of its output; a script that
 * never ends (a dev server) is stopped with a word on why.
 */

const SETUP_TIMEOUT_MS = 20 * 60_000
const UPDATE_TIMEOUT_MS = 5 * 60_000
const MARKERS = '$HOME/.lunal/setup'

/** The scripts as they are: a change runs them again in a sandbox that already ran them. */
const scriptsHash = (environment: Environment, withVars = false) =>
  createHash('sha256')
    .update(
      JSON.stringify({
        setup: environment.setupScript,
        update: environment.updateScript,
        repoScripts: repoSetupScripts(environment),
        ...(withVars && { vars: environmentVars(environment), repoVars: repoEnvironmentVars(environment) }),
      }),
    )
    .digest('hex')
    .slice(0, 16)

/** One script to run: what it's called in messages, where, and how long it may take. */
interface Step {
  /** "setup script", "furlo's setup script"… */
  name: string
  file: string
  script: string
  cwd: string
  timeoutMs: number
}

const runStep = async (userId: string, sandbox: Sandbox, environment: Environment, step: Step) => {
  const command = [
    'set -e',
    `mkdir -p "${MARKERS}"`,
    `file="${MARKERS}/${step.file}.sh"`,
    // The script comes in the command's environment, not its text.
    'printf %s "$LUNAL_SCRIPT" | base64 -d > "$file"',
    `cd ${quote(step.cwd)}`,
    'exec bash -e "$file" 2>&1 </dev/null',
  ].join('\n')
  const result = await callSandbox(
    userId,
    sandbox.id,
    'exec',
    {
      command,
      env: {
        ...environmentVars(environment),
        // Package managers and installers don't stop to ask.
        CI: '1',
        DEBIAN_FRONTEND: 'noninteractive',
        LUNAL_SCRIPT: Buffer.from(step.script).toString('base64'),
      },
      timeoutMs: step.timeoutMs,
    },
    { timeoutMs: step.timeoutMs + 15_000 },
  )
  const output = tail(`${result.stdout}${result.stderr}`.trim(), 1500)
  if (result.timedOut) {
    throw new HttpError(
      422,
      'script_timeout',
      `The ${step.name} didn't finish in ${step.timeoutMs / 60_000} minutes. Scripts must end: start servers (pnpm dev) from the task, not here.${output ? `\n\n${output}` : ''}`,
    )
  }
  if (result.exitCode !== 0) {
    throw new HttpError(
      422,
      'script_failed',
      `The ${step.name} failed (exit ${result.exitCode}). Fix it in the environment, then send a message to try again.${output ? `\n\n${output}` : ''}`,
    )
  }
}

/**
 * The scripts in the order they run: the environment's setup (in the repo, or
 * the folder holding several), then each repo's own setup in its folder; then
 * the same for update. Empty ones are left out.
 */
const stepsFor = (sandbox: Sandbox, environment: Environment): Step[] => {
  const repos = sandboxRepos(sandbox)
  const own = environmentRepoScripts(environment)
  const workspace = sandbox.repoPath ?? '/home/user'
  const steps: Step[] = []
  for (const which of ['setup', 'update'] as const) {
    const timeoutMs = which === 'setup' ? SETUP_TIMEOUT_MS : UPDATE_TIMEOUT_MS
    const shared = which === 'setup' ? environment.setupScript : environment.updateScript
    if (shared.trim()) steps.push({ name: `${which} script`, file: which, script: shared, cwd: workspace, timeoutMs })
    for (const [i, repo] of repos.entries()) {
      // Its root (./) first, then its folders A to Z.
      const places = Object.keys(own)
        .map((key) => ({ key, split: splitRepoFolderKey(key) }))
        .filter(({ split }) => split?.repo.toLowerCase() === repo.fullName.toLowerCase())
        .sort((a, b) => a.split!.folder.localeCompare(b.split!.folder))
      for (const [j, { key, split }] of places.entries()) {
        const script = own[key]?.[which] ?? ''
        if (!script.trim()) continue
        const short = repo.fullName.split('/')[1]
        const where = split!.folder ? `${short}/${split!.folder}` : short
        steps.push({
          name: `${where}'s ${which} script`,
          file: `${which}-${i}-${j}`,
          script,
          cwd: split!.folder ? posix.join(repo.path, split!.folder) : repo.path,
          timeoutMs,
        })
      }
    }
  }
  return steps
}

/** Sandboxes whose scripts ran as they are now (sandboxId → hash): checked once, not on every message. */
const doneIn = new Map<string, string>()

/** Whether they're noted as run. Sandboxes from before variables were left out have them in their hash. */
const scriptsRan = (sandbox: Sandbox, environment: Environment) => {
  const hash = scriptsHash(environment)
  const noted = setupOf(sandbox).scripts
  if (doneIn.get(sandbox.id) === hash || noted === hash) return true
  if (!noted || noted !== scriptsHash(environment, true)) return false
  // Noted the new way, so the next variable change doesn't run them.
  doneIn.set(sandbox.id, hash)
  void markSetup(sandbox.id, { scripts: hash })
  return true
}

/** Whether the environment's setup scripts are known to have run in the sandbox as they are now (or it has none). */
export const environmentScriptsDone = (sandbox: Sandbox, environment: Environment | null) => {
  if (!environment || !stepsFor(sandbox, environment).length) return true
  return scriptsRan(sandbox, environment)
}

/** Runs the environment's scripts in the sandbox, unless they've already run there as they are now. */
export const runEnvironmentScripts = async (
  userId: string,
  sandbox: Sandbox,
  environment: Environment | null,
  setPhase: (phase: string) => Promise<unknown>,
) => {
  if (!environment) return
  const steps = stepsFor(sandbox, environment)
  if (!steps.length) return

  if (scriptsRan(sandbox, environment)) return
  const hash = scriptsHash(environment)
  const marker = `${MARKERS}/done-${hash}`
  const check = await callSandbox(userId, sandbox.id, 'exec', { command: `test -f "${marker}"`, timeoutMs: 15_000 })
  if (check.exitCode === 0) {
    doneIn.set(sandbox.id, hash)
    void markSetup(sandbox.id, { scripts: hash })
    return
  }

  for (const step of steps) {
    await setPhase(`Running the ${step.name}`)
    await runStep(userId, sandbox, environment, step)
  }
  await callSandbox(userId, sandbox.id, 'exec', { command: `mkdir -p "${MARKERS}" && touch "${marker}"`, timeoutMs: 15_000 })
  doneIn.set(sandbox.id, hash)
  void markSetup(sandbox.id, { scripts: hash })
}
