import { existsSync, readFileSync } from 'node:fs'
import { dirname, win32 } from 'node:path'

/*
 * Windows sandboxes. Core and the shells there (Git Bash) write paths its way:
 * /c/Users/dev, joined with ":". The daemon and the agents are Windows
 * programs, which only know C:\Users\dev, joined with ";".
 */

export const WINDOWS = process.platform === 'win32'

/** Git Bash's path as Windows': /c/Users/dev is C:\Users\dev. Null for its own folders (/tmp, /usr), which depend on where Git is. */
export const fromDrive = (path: string) => {
  const [, drive, rest] = /^\/([a-z])(\/.*)?$/i.exec(path) ?? []
  return drive ? `${drive.toUpperCase()}:${(rest ?? '/').replaceAll('/', '\\')}` : null
}

/** A path from core, as this system's programs take it. */
export const nativePath = (path: string) => {
  if (!WINDOWS || !path.startsWith('/')) return path
  const known = fromDrive(path)
  if (known) return known
  try {
    return Bun.spawnSync(['cygpath', '-w', path]).stdout.toString().trim() || path
  } catch {
    return path
  }
}

/** The program and script an npm command's .cmd file starts, or null when it isn't one of npm's. */
export const shimTarget = (shim: string, folder: string) => {
  const [, target] = /"%(?:~dp0|dp0%)\\([^"]+)"\s+%\*/.exec(shim) ?? []
  return target ? win32.join(folder, target) : null
}

/**
 * Where a command is, for starting it. On Windows npm's commands are .cmd
 * files: cmd.exe rewrites the arguments passed through one, and stopping it
 * leaves the agent running. So there it's the program or script behind it.
 */
export const findCommand = (command: string, path = process.env.PATH) => {
  const found = Bun.which(command, { PATH: path })
  if (!found || !WINDOWS || !/\.cmd$/i.test(found)) return found
  try {
    const target = shimTarget(readFileSync(found, 'utf8'), dirname(found))
    return target && existsSync(target) ? target : found
  } catch {
    return found
  }
}

/** A command line to start, with the command found as above (as it is elsewhere). */
export const commandLine = ([command, ...args]: string[], path = process.env.PATH): string[] => {
  if (!WINDOWS) return [command!, ...args]
  const found = findCommand(command!, path)
  if (!found) return [command!, ...args]
  return /\.[cm]?js$/i.test(found) ? [Bun.which('node', { PATH: path }) ?? 'node', found, ...args] : [found, ...args]
}

/** Where an npm prefix keeps its commands and its packages: Windows has no bin and lib in it. */
export const npmBinOf = (prefix: string) => (WINDOWS ? prefix : `${prefix.replace(/\/+$/, '')}/bin`)
export const npmRoot = (root: string) => (WINDOWS ? root.replace(/[\\/]lib[\\/]node_modules$/, `${win32.sep}node_modules`) : root)
