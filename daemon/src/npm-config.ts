import { statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'

type Env = Record<string, string | undefined>

/** Include replacements and same-size edits as well as file creation and removal. */
export const fileStamp = (path: string) => {
  try {
    const info = statSync(path)
    return [info.ino, info.mtimeMs, info.ctimeMs, info.size]
  } catch {
    return null
  }
}

const userConfig = (env: Env) => env.npm_config_userconfig || env.NPM_CONFIG_USERCONFIG || (env.HOME && join(env.HOME, '.npmrc'))

/** Only inputs that affect npm's global install location belong in the cache key. */
export const npmConfigKey = (env: Env) => {
  const user = userConfig(env)
  const global = env.npm_config_globalconfig || env.NPM_CONFIG_GLOBALCONFIG
  return JSON.stringify([
    env.HOME,
    env.PATH,
    env.PREFIX,
    env.npm_config_prefix,
    env.NPM_CONFIG_PREFIX,
    user,
    user && fileStamp(user),
    global,
    global && fileStamp(global),
  ])
}

/** Take the shortcut only for a simple, absolute prefix. Let npm evaluate more complex config. */
export const configuredNpmPrefix = async (env: Env) => {
  let prefix = env.npm_config_prefix || env.NPM_CONFIG_PREFIX
  const file = userConfig(env)
  if (!prefix && file) {
    const contents = await readFile(file, 'utf8').catch(() => '')
    for (const line of contents.split(/\r?\n/)) {
      const match = /^\s*prefix\s*=\s*(.*?)\s*$/i.exec(line)
      if (match) prefix = match[1]!.replace(/^(['"])(.*)\1$/, '$2')
    }
  }
  if (!prefix || /[$#;]/.test(prefix)) return { prefix: null, dynamic: !!prefix?.includes('$') }
  if (prefix.startsWith('~/') && env.HOME) prefix = join(env.HOME, prefix.slice(2))
  return { prefix: isAbsolute(prefix) ? prefix : null, dynamic: false }
}
