import { execFile } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { npmRoot, WINDOWS } from '../windows.ts'

/*
 * Agents that run from an SDK installed in the sandbox with npm (Cursor, Pi).
 * Core puts each update in a folder of its own (LUNAL_SDK_ROOT), as a module
 * that's loaded can't be replaced: chats started on it get the new one, those
 * still running keep the one they have.
 */

const execFileAsync = promisify(execFile)
const loaded = new Map<string, Promise<unknown>>()
/** Cached global `node_modules` roots, keyed by prefix/HOME/PATH so we never re-spawn `npm root -g`. */
const globalRoots = new Map<string, Promise<string>>()

const npmrcPrefix = (file: string): string | null => {
  try {
    for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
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

const prefixToNodeModules = (prefix: string, home: string | undefined) => {
  const expanded = prefix.startsWith('~/') && home ? join(home, prefix.slice(2)) : prefix
  if (!isAbsolute(expanded)) return ''
  return WINDOWS ? join(expanded, 'node_modules') : join(expanded, 'lib', 'node_modules')
}

const resolveGlobalRoot = async (env: Record<string, string | undefined>): Promise<string> => {
  const fromEnv = (env.npm_config_prefix || env.NPM_CONFIG_PREFIX || '').trim()
  if (fromEnv) {
    const derived = prefixToNodeModules(fromEnv, env.HOME)
    if (derived) return derived
  }
  const fromRc = env.HOME ? npmrcPrefix(join(env.HOME, '.npmrc')) : null
  if (fromRc) {
    const derived = prefixToNodeModules(fromRc, env.HOME)
    if (derived) return derived
  }
  const key = `${env.HOME ?? ''}\0${env.PATH ?? ''}`
  let pending = globalRoots.get(key)
  if (!pending) {
    pending = execFileAsync('npm', ['root', '-g'], { env, encoding: 'utf8', timeout: 10_000 })
      .then(({ stdout }) => stdout.trim())
      .catch(() => '')
      .then((root) => {
        if (!root) globalRoots.delete(key)
        return root
      })
    globalRoots.set(key, pending)
  }
  return pending
}

export const loadSdk = async <Sdk>(env: Record<string, string | undefined>, path: string, missing: string): Promise<Sdk> => {
  const updated = env.LUNAL_SDK_ROOT && join(npmRoot(env.LUNAL_SDK_ROOT), path)
  let entry = updated && existsSync(updated) ? updated : ''
  if (!entry) {
    const root = await resolveGlobalRoot(env)
    entry = root && join(root, path)
    if (!entry || !existsSync(entry)) throw new Error(missing)
  }
  let sdk = loaded.get(entry)
  if (!sdk) {
    sdk = import(pathToFileURL(entry).href)
    loaded.set(entry, sdk)
    // Tried again next time.
    sdk.catch(() => loaded.delete(entry))
  }
  return (await sdk) as Sdk
}
