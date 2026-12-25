import { readdirSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import { configuredNpmPrefix, fileStamp, npmConfigKey } from './npm-config.ts'
import { npmBinOf, WINDOWS } from './windows.ts'

/*
 * Agents start outside a login shell. They need its PATH plus the folders
 * where npm and pnpm install commands. Cache just this lookup. Commands
 * still run their own login profile with the requested cwd and environment.
 */

const READ_TIMEOUT_MS = 10_000
const RETRY_MS = 30_000
type NpmLookup = { inputs: string; prefix: string }

let stale = true
let cached: { key: string; base: string; path: string; npm?: NpmLookup; retryAt?: number } | undefined
let reading: { key: string; promise: Promise<void> } | undefined

/** A command may install a tool or edit a file sourced by a login profile. */
export const markPathStale = () => {
  stale = true
}

const profileKey = (env: NodeJS.ProcessEnv) => {
  const home = env.HOME
  const files = ['/etc/profile', '/etc/profile.d']
  try {
    for (const file of readdirSync('/etc/profile.d').sort()) {
      if (file.endsWith('.sh')) files.push(join('/etc/profile.d', file))
    }
  } catch {
    // Some images only have /etc/profile.
  }
  if (home) for (const file of ['.profile', '.bash_profile', '.bash_login', '.bashrc', '.nvmrc']) files.push(join(home, file))
  const nvm = env.NVM_DIR || (home && join(home, '.nvm'))
  if (nvm) files.push(join(nvm, 'alias/default'), join(nvm, 'versions/node'))
  if (env.BASH_ENV) files.push(env.BASH_ENV)
  return [env.BASH_ENV, nvm, ...files.map(fileStamp)]
}

/** Keep the first occurrence of each directory, in order. */
const merge = (...paths: (string | undefined)[]) =>
  [...new Set(paths.flatMap((path) => path?.split(delimiter) ?? []).filter(Boolean))].join(delimiter)

const readPath = async (env: NodeJS.ProcessEnv, previous?: NpmLookup) => {
  // Login profiles can print banners. Separate them from the values we need.
  const print = WINDOWS ? 'cygpath -wp "$PATH"' : 'printf "%s" "$PATH"'
  // A command invalidates PATH, but spawning npm again is expensive. Only reuse its
  // prefix when the login shell still sees the same tools and npm settings.
  const script = `
    printf '\\0'; ${print}; printf '\\0'
    if command -v npm >/dev/null 2>&1; then
      # Some profiles set nounset. The npm overrides below are optional.
      set +u
      printf -v inputs '%q ' "$PATH" "$HOME" "$(command -v npm)" "$PREFIX" \\
        "$npm_config_prefix" "$NPM_CONFIG_PREFIX" "$npm_config_userconfig" "$NPM_CONFIG_USERCONFIG" \\
        "$npm_config_globalconfig" "$NPM_CONFIG_GLOBALCONFIG"
      if [ "$inputs" = "$LUNAL_NPM_INPUTS" ] && [ -n "$LUNAL_NPM_PREFIX" ]; then
        printf '%s' "$LUNAL_NPM_PREFIX"
      else
        npm prefix -g 2>/dev/null || exit 1
      fi
      printf '\\0%s' "$inputs"
    fi`
  const proc = Bun.spawn(['bash', '-lc', script], {
    env: { ...env, LUNAL_NPM_INPUTS: previous?.inputs ?? '', LUNAL_NPM_PREFIX: previous?.prefix ?? '' },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'ignore',
  })
  // A profile can start a background process that keeps stdout open after bash exits.
  const abort = new AbortController()
  const timer = setTimeout(() => {
    abort.abort()
    proc.kill('SIGKILL')
  }, READ_TIMEOUT_MS)
  try {
    const output = proc.stdout.pipeThrough(new TransformStream(), { signal: abort.signal })
    const [, path, prefix, inputs] = (await new Response(output).text()).split('\0')
    if ((await proc.exited) !== 0 || !path) return
    const configured = await configuredNpmPrefix(env)
    const npm = prefix?.trim() || configured.prefix
    return {
      npm: inputs && npm && !configured.dynamic ? { inputs, prefix: npm } : undefined,
      path: merge(
        path.trimEnd(),
        npm && isAbsolute(npm) ? npmBinOf(npm) : undefined,
        env.PNPM_HOME,
        env.HOME && join(env.HOME, '.local/bin'),
        env.PATH,
      ),
    }
  } finally {
    clearTimeout(timer)
  }
}

export const withLoginPath = async () => {
  // Start from the inherited PATH on refresh so removed entries don't accumulate.
  const current = process.env.PATH ?? ''
  const base = current === cached?.path ? cached.base : current
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: base }
  const key = JSON.stringify([profileKey(env), env.PNPM_HOME, npmConfigKey(env)])
  // Bash can expand variables and commands in BASH_ENV before it reads the file.
  const dynamic = env.BASH_ENV && (!isAbsolute(env.BASH_ENV) || /[$`]/.test(env.BASH_ENV))
  if (!stale && reading?.key === key) return reading.promise
  if (!reading && cached?.key === key && current === cached.path) {
    // Even a busy sandbox should only pay for a slow or broken profile once per retry window.
    if (cached.retryAt ? Date.now() < cached.retryAt : !dynamic && !stale) return
  }
  stale = false
  const promise: Promise<void> = readPath(env, !dynamic && cached?.key === key ? cached.npm : undefined)
    .catch(() => undefined)
    .then((result) => {
      // A second start may have seen newer settings. Its PATH is the one both callers need.
      if (reading?.promise !== promise) return reading?.promise
      process.env.PATH = result?.path ?? base
      cached = result ? { key, base, ...result } : { key, base, path: base, retryAt: Date.now() + RETRY_MS }
    })
    .finally(() => {
      if (reading?.promise === promise) reading = undefined
    })
  reading = { key, promise }
  return promise
}
