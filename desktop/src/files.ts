import { watch, type FSWatcher } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { app, Notification } from 'electron'
import { copyKey, copyPath, hashOf, keyOfFile, KEEP_MS, MAX_COPY_BYTES, type Copy, type SavedCopy } from './copies.ts'
import { openIn } from './editors.ts'
import { Store } from './store.ts'

/*
 * Files opened in the user's own editor. The page holds the session, so it does
 * the talking to core: it hands over a file's text, and gets back what the
 * editor saves. What was saved while no page was there to take it (the window
 * was closed, Lunal had quit) is found on disk and handed over later.
 */

export const copies = new Store<Record<string, Copy>>('copies.json')
const root = () => join(app.getPath('userData'), 'copies')

/** Gives the page a saved file. False when there's no window to take it. */
let deliver: (saved: SavedCopy) => boolean = () => false
let openWindow = () => {}
let watcher: FSWatcher | null = null
/** Editors write a file in a few steps: looked at once they're done. */
const settling = new Map<string, NodeJS.Timeout>()
/** The version a notice was shown for, so a retry doesn't show it again. */
const noticed = new Map<string, string>()

const read = (key: string) => readFile(copyPath(root(), key), 'utf8').catch(() => null)

/** Hands the copy over if the editor saved it since it was last dealt with. */
export const checkCopy = async (key: unknown) => {
  const copy = typeof key === 'string' ? copies.get()[key] : undefined
  if (typeof key !== 'string' || !copy) return
  const content = await read(key)
  if (content === null) return
  const hash = hashOf(content)
  if (hash === copy.settled) return
  if (deliver({ key, taskId: copy.taskId, path: copy.path, content, base: copy.base }) || noticed.get(key) === hash) return
  noticed.set(key, hash)
  const notice = new Notification({
    title: `Open Lunal to save ${basename(copy.path)}`,
    body: 'Your changes are on this Mac. They reach the task once Lunal’s window is open.',
  })
  notice.on('click', openWindow)
  notice.show()
}

const watchCopies = async () => {
  if (watcher) return
  await mkdir(root(), { recursive: true, mode: 0o700 })
  watcher ??= watch(root(), { recursive: true }, (_event, file) => {
    if (!file) return
    const key = keyOfFile(file)
    if (!copies.get()[key]) return
    clearTimeout(settling.get(key))
    settling.set(
      key,
      setTimeout(() => {
        settling.delete(key)
        void checkCopy(key)
      }, 200),
    )
  })
  watcher.on('error', () => {
    watcher?.close()
    watcher = null
  })
}

/** Everything saved while there was no page: called when one is ready. */
export const checkCopies = async () => {
  for (const key of Object.keys(copies.get())) await checkCopy(key)
}

/**
 * Writes a task's file to its copy, for an editor to open. One with changes the task
 * doesn't have yet isn't replaced (`unsaved`). Null for a file that can't have a copy.
 */
const writeCopy = async (taskId: unknown, input: unknown) => {
  const { path, content } = (input ?? {}) as Record<string, unknown>
  const key = copyKey(taskId, path)?.normalize('NFC')
  if (!key || typeof content !== 'string' || Buffer.byteLength(content) > MAX_COPY_BYTES) return null
  const file = copyPath(root(), key)
  const last = copies.get()[key]
  const onDisk = last ? await read(key) : null
  const unsaved = last && onDisk !== null && hashOf(onDisk) !== last.settled
  if (!unsaved) {
    const hash = hashOf(content)
    // Known before it's written, so the watcher takes it for ours.
    void copies.set({ [key]: { taskId: taskId as string, path: path as string, base: hash, settled: hash, openedAt: Date.now() } })
    if (onDisk !== content) {
      await mkdir(dirname(file), { recursive: true, mode: 0o700 })
      await writeFile(file, content, { mode: 0o600 })
    }
  }
  return { key, file, unsaved }
}

/** Opens a task's files in an editor. One not saved to the task yet opens as it is, and is handed over again. */
export const openCopies = async (input: unknown) => {
  const { taskId, files, line, editor } = (input ?? {}) as Record<string, unknown>
  if (!Array.isArray(files)) return false
  await watchCopies()
  const written = (await Promise.all(files.map((file) => writeCopy(taskId, file)))).filter((copy) => copy !== null)
  if (!written.length) return false
  const opened = await openIn(
    editor,
    written.map(({ file }) => file),
    typeof line === 'number' && Number.isInteger(line) && line > 0 ? line : undefined,
  )
  for (const { key, unsaved } of written) if (unsaved) void checkCopy(key)
  return opened
}

/**
 * What the page did with a saved copy: `saved` in the sandbox, or `kept` only here
 * (the user chose to, or it can't be saved). Anything saved since is handed over next.
 */
export const settleCopy = (key: unknown, content: unknown, result: unknown) => {
  const copy = typeof key === 'string' ? copies.get()[key] : undefined
  if (typeof key !== 'string' || !copy || typeof content !== 'string') return
  const hash = hashOf(content)
  void copies.set({ [key]: { ...copy, settled: hash, base: result === 'saved' ? hash : copy.base } })
  void checkCopy(key)
}

/** Call once Electron is ready. */
export const startCopies = async (give: typeof deliver, show: () => void) => {
  deliver = give
  openWindow = show
  const all = copies.get()
  if (!Object.keys(all).length) return
  for (const [key, copy] of Object.entries(all)) {
    if (!copy || Date.now() - copy.openedAt < KEEP_MS) continue
    const content = await read(key)
    if (content !== null && hashOf(content) !== copy.settled) continue
    await rm(copyPath(root(), key), { force: true })
    void copies.remove(key)
  }
  await watchCopies()
}
