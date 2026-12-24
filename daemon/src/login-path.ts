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
let cached: { key: string; base: string; path: string } | undefined
let reading: { key: string; promise: Promise<void> } | undefined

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

const readPath = async (env: NodeJS.ProcessEnv) => {
  // Login profiles can print banners. Separate them from the values we need.
  const print = WINDOWS ? 'cygpath -wp "$PATH"' : 'printf "%s" "$PATH"'
  const script = `printf '\\0'; ${print}; printf '\\0'; if command -v npm >/dev/null 2>&1; then npm prefix -g 2>/dev/null; fi`
  const proc = Bun.spawn(['bash', '-lc', script], { env, stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' })
  // A profile can start a background process that keeps stdout open after bash exits.
  const abort = new AbortController()
  const timer = setTimeout(() => {
    abort.abort()
    proc.kill('SIGKILL')
  }, READ_TIMEOUT_MS)
  try {
    const output = proc.stdout.pipeThrough(new TransformStream(), { signal: abort.signal })
    const [, path, prefix] = (await new Response(output).text()).split('\0')
    if ((await proc.exited) !== 0 || !path) return
    const npm = prefix?.trim() || (await configuredNpmPrefix(env)).prefix
    return merge(
      path.trimEnd(),
      npm && isAbsolute(npm) ? npmBinOf(npm) : undefined,
      env.PNPM_HOME,
      env.HOME && join(env.HOME, '.local/bin'),
      env.PATH,
    )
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
  if (!dynamic && cached?.key === key && current === cached.path) return
  if (reading?.key === key) return reading.promise
  const promise = readPath(env)
    .then((path) => {
      if (!path || reading?.promise !== promise) return
      process.env.PATH = path
      cached = { key, base, path }
    })
    .catch(() => {}) // An unavailable login shell should not prevent an agent from starting.
    .finally(() => {
      if (reading?.promise === promise) reading = undefined
    })
  reading = { key, promise }
  return promise
}
