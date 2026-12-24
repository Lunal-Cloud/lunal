/*
 * Agents are installed from a login shell (exec.ts), mostly with `npm i -g`,
 * and started by the daemon with its own PATH. Neither PATH need hold where
 * the install went: Debian's /etc/profile sets PATH afresh in every login
 * shell, dropping the image's ~/.npm-global/bin (where NPM_CONFIG_PREFIX
 * sends global installs), and the daemon itself was started from one. Some
 * images add more in a login shell (nvm's node, ~/.local/bin).
 *
 * The login shell's exported environment (and PATH) is captured once and
 * reused across commands and agent starts, and refreshed automatically if any
 * shell profile file changes on disk.
 */

import { readFileSync, statSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'
import { npmBinOf, WINDOWS } from './windows.ts'

const READ_TIMEOUT_MS = 10_000
/** Shell-managed variables that shouldn't be carried over into later commands. */
const SKIP_ENV = new Set(['PWD', 'OLDPWD', 'SHLVL', '_'])

interface CachedLoginEnv {
  home: string
  stamp: string
  env: Record<string, string>
}

let stale = false
let cached: CachedLoginEnv | null = null
let reading: Promise<Record<string, string>> | null = null
/** Where `npm i -g` puts commands, once known: it doesn't move. */
let npmBin: string | null = null

/** Forces the next call to re-read the login shell's environment. */
export const markPathStale = () => {
  stale = true
}

/** Each folder once, in order. */
const merge = (...paths: (string | undefined)[]) => {
  const seen = new Set<string>()
  const entries: string[] = []
  for (const entry of paths.flatMap((path) => path?.split(delimiter) ?? [])) {
    if (!entry || seen.has(entry)) continue
    seen.add(entry)
    entries.push(entry)
  }
  return entries.join(delimiter)
}

/** Lightweight mtime/size fingerprint of shell profile files that could change login PATH/env. */
const profileStamp = (home: string | undefined) => {
  const paths = [
    '/etc/profile',
    '/etc/profile.d',
    ...(home ? [join(home, '.profile'), join(home, '.bash_profile'), join(home, '.bash_login'), join(home, '.bashrc')] : []),
  ]
  return paths
    .map((file) => {
      try {
        const info = statSync(file)
        return `${info.mtimeMs}:${info.size}`
      } catch {
        return '-'
      }
    })
    .join('|')
}

/** Reads `prefix=...` from an npmrc file if present. */
const npmrcPrefix = (file: string): string | null => {
  try {
    const content = readFileSync(file, 'utf8')
    for (const line of content.split(/\r?\n/)) {
      const match = /^\s*prefix\s*=\s*(.+?)\s*$/.exec(line)
      if (!match) continue
      const raw = match[1]!.replace(/^(['"])(.*)\1$/, '$2').trim()
      if (raw) return raw
    }
  } catch {
    // Missing or unreadable npmrc.
  }
  return null
}

/** Derives npm's global bin directory without spawning `npm` when configured via env or ~/.npmrc. */
const resolveNpmBinFast = (env: Record<string, string | undefined>): string | null => {
  const prefix = (env.npm_config_prefix || env.NPM_CONFIG_PREFIX || (env.HOME ? npmrcPrefix(join(env.HOME, '.npmrc')) : null) || '').trim()
  if (!prefix) return null
  const expanded = prefix.startsWith('~/') && env.HOME ? join(env.HOME, prefix.slice(2)) : prefix
  return isAbsolute(expanded) ? npmBinOf(expanded) : null
}

/** Parses `env -0` output into a plain record. */
const parseNullEnv = (raw: string): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const entry of raw.split('\0')) {
    if (!entry) continue
    const eq = entry.indexOf('=')
    if (eq <= 0) continue
    const key = entry.slice(0, eq)
    if (SKIP_ENV.has(key)) continue
    out[key] = entry.slice(eq + 1)
  }
  return out
}

const currentEnv = (): Record<string, string> => {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) out[k] = v
  }
  return out
}

const readLoginEnv = async (home: string, stamp: string): Promise<Record<string, string>> => {
  stale = false
  npmBin ??= resolveNpmBinFast(process.env)
  if (WINDOWS) {
    const print = 'cygpath -wp "$PATH"'
    const script = npmBin ? print : `${print}; if command -v npm >/dev/null 2>&1; then npm prefix -g 2>/dev/null; fi`
    const proc = Bun.spawn(['bash', '-lc', script], { env: process.env, stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' })
    const timer = setTimeout(() => proc.kill('SIGKILL'), READ_TIMEOUT_MS)
    try {
      const [path, prefix] = (await new Response(proc.stdout).text()).split('\n').map((line) => line.trim())
      if ((await proc.exited) === 0 && path) {
        if (prefix && isAbsolute(prefix)) npmBin = npmBinOf(prefix)
        process.env.PATH = merge(path, npmBin ?? undefined, process.env.PNPM_HOME, home && join(home, '.local/bin'), process.env.PATH)
      }
    } finally {
      clearTimeout(timer)
    }
    const env = currentEnv()
    cached = { home, stamp, env }
    return env
  }

  const proc = Bun.spawn(['bash', '-lc', 'env -0'], { env: process.env, stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' })
  const timer = setTimeout(() => proc.kill('SIGKILL'), READ_TIMEOUT_MS)
  let captured: Record<string, string> = {}
  try {
    const raw = await new Response(proc.stdout).text()
    if ((await proc.exited) === 0 && raw) captured = parseNullEnv(raw)
  } finally {
    clearTimeout(timer)
  }

  const mergedBase = { ...currentEnv(), ...captured }
  npmBin ??= resolveNpmBinFast(mergedBase)
  if (!npmBin) {
    // Only spawn `npm prefix -g` as a last resort when no prefix is set in env or ~/.npmrc.
    const probe = Bun.spawn(['bash', '-c', 'if command -v npm >/dev/null 2>&1; then npm prefix -g 2>/dev/null; fi'], {
      env: mergedBase,
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'ignore',
    })
    const probeTimer = setTimeout(() => probe.kill('SIGKILL'), READ_TIMEOUT_MS)
    try {
      const prefix = (await new Response(probe.stdout).text()).trim()
      if ((await probe.exited) === 0 && prefix && isAbsolute(prefix)) npmBin = npmBinOf(prefix)
    } finally {
      clearTimeout(probeTimer)
    }
  }

  const mergedPath = merge(
    captured.PATH,
    npmBin ?? undefined,
    captured.PNPM_HOME ?? process.env.PNPM_HOME,
    home && join(home, '.local/bin'),
    process.env.PATH,
  )
  if (mergedPath) {
    captured.PATH = mergedPath
    process.env.PATH = mergedPath
  }
  const env = { ...currentEnv(), ...captured }
  cached = { home, stamp, env }
  return env
}

/** The cached login shell environment (refreshed automatically if profile files change). */
export const loginEnv = async (): Promise<Record<string, string>> => {
  const home = process.env.HOME ?? ''
  const stamp = profileStamp(home || undefined)
  if (!stale && cached && cached.home === home && cached.stamp === stamp) {
    return cached.env
  }
  reading ??= readLoginEnv(home, stamp)
    .catch(() => currentEnv())
    .finally(() => {
      reading = null
    })
  return reading
}

/** The login shell's PATH, then where global installs go, then the daemon's own. */
export const withLoginPath = async () => {
  await loginEnv()
}
