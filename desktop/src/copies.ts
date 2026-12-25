import { createHash } from 'node:crypto'
import { join, sep } from 'node:path'

/*
 * A task's files are in its sandbox. One opened in an editor on this Mac is a
 * copy, kept under the app's data folder as <task>/<path in the repo>.
 */

export interface Copy {
  taskId: string
  path: string
  /** Hash of the sandbox's version the copy was made from, or last saved as. */
  base: string
  /** Hash of the copy as last opened or dealt with. Different on disk: the editor saved since. */
  settled: string
  openedAt: number
}

/** A copy the editor saved, for the page to put in the sandbox. */
export interface SavedCopy {
  key: string
  taskId: string
  path: string
  content: string
  base: string
}

/** Larger files can't be saved to a task. */
export const MAX_COPY_BYTES = 1024 * 1024
/** Untouched this long, a copy is thrown away. */
export const KEEP_MS = 14 * 24 * 60 * 60_000

export const hashOf = (content: string) => createHash('sha256').update(content, 'utf8').digest('hex')

/** The copy's key, also its place under `root`; null for anything that would land outside its task's folder. */
export const copyKey = (taskId: unknown, path: unknown) => {
  if (typeof taskId !== 'string' || !/^[\w-]{1,100}$/.test(taskId)) return null
  if (typeof path !== 'string' || !path || path.length > 1000 || path.includes('\0')) return null
  if (path.split('/').some((part) => !part || part === '.' || part === '..')) return null
  return `${taskId}/${path}`
}

export const copyPath = (root: string, key: string) => join(root, ...key.split('/'))

/** Which copy a changed file is, from its place under the root. */
export const keyOfFile = (file: string) => file.split(sep).join('/').normalize('NFC')
