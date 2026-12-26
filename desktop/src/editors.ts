import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { dialog, nativeImage, type BrowserWindow } from 'electron'
import { Store } from './store.ts'

/** The editors on this Mac, and the one files open in. */

/** `goTo`: its own command in the app, and how it takes a file and line. Without one, the file opens at its top. */
interface Known {
  name: string
  goTo?: { command: string; args: (file: string, line: number) => string[] }
}
const vscode = (name: string, command = 'code'): Known => ({
  name,
  goTo: { command: `Contents/Resources/app/bin/${command}`, args: (file, line) => ['--goto', `${file}:${line}`] },
})
const KNOWN: Known[] = [
  vscode('Visual Studio Code'),
  vscode('Visual Studio Code - Insiders'),
  vscode('Cursor', 'cursor'),
  vscode('Windsurf', 'windsurf'),
  vscode('Kiro'),
  vscode('VSCodium', 'codium'),
  { name: 'Zed', goTo: { command: 'Contents/MacOS/cli', args: (file, line) => [`${file}:${line}`] } },
  { name: 'Sublime Text', goTo: { command: 'Contents/SharedSupport/bin/subl', args: (file, line) => [`${file}:${line}`] } },
  { name: 'WebStorm' },
  { name: 'IntelliJ IDEA' },
  { name: 'IntelliJ IDEA CE' },
  { name: 'PyCharm' },
  { name: 'PyCharm CE' },
  { name: 'GoLand' },
  { name: 'PhpStorm' },
  { name: 'RubyMine' },
  { name: 'RustRover' },
  { name: 'Nova' },
  { name: 'Xcode' },
  { name: 'BBEdit' },
  { name: 'TextMate' },
  { name: 'CotEditor' },
  { name: 'MacVim' },
  { name: 'TextEdit' },
]
const FOLDERS = ['/Applications', join(homedir(), 'Applications'), '/System/Applications']

/** `chosen`: the app files open in. `other`: one the user picked that isn't in the list above. Both are paths. */
export const choice = new Store<{ chosen: string; other: string }>('editor.json')

const isApp = (path: unknown): path is string => typeof path === 'string' && path.endsWith('.app') && existsSync(path)
const nameOf = (path: string) => basename(path, '.app')

const installed = () => {
  const found = KNOWN.flatMap(({ name }) => FOLDERS.map((folder) => join(folder, `${name}.app`)).find((path) => existsSync(path)) ?? [])
  const { other } = choice.get()
  return isApp(other) && !found.includes(other) ? [...found, other] : found
}

/** For the page. An editor's id is its path, and only the ones listed here are ever opened. */
export const listEditors = async () => {
  const { chosen } = choice.get()
  const paths = installed()
  return {
    chosen: chosen && paths.includes(chosen) ? chosen : null,
    editors: await Promise.all(
      paths.map(async (path) => ({
        id: path,
        name: nameOf(path) === 'Visual Studio Code' ? 'VS Code' : nameOf(path),
        // Not app.getFileIcon: it gives apps a blank one.
        icon: await nativeImage.createThumbnailFromPath(path, { width: 32, height: 32 }).then(
          (icon) => icon.toDataURL(),
          () => null,
        ),
      })),
    ),
  }
}

export const chooseEditor = (id: unknown) => {
  if (typeof id === 'string' && installed().includes(id)) void choice.set({ chosen: id })
}

/** Any other app, from the Applications folder. Its id, or null when none was picked. */
export const browseForEditor = async (window: BrowserWindow) => {
  const { filePaths } = await dialog.showOpenDialog(window, {
    message: 'Pick the app to open files with',
    buttonLabel: 'Choose',
    defaultPath: '/Applications',
    filters: [{ name: 'Apps', extensions: ['app'] }],
    properties: ['openFile'],
  })
  const [path] = filePaths
  if (!isApp(path)) return null
  await choice.set({ other: path })
  return path
}

const run = (command: string, args: string[]) =>
  new Promise<boolean>((resolve) => execFile(command, args, { timeout: 20_000 }, (error) => resolve(!error)))

/** Opens files in an editor; a single one at a line, where the editor can. False when it couldn't. */
export const openIn = async (editor: unknown, files: string[], line?: number) => {
  if (typeof editor !== 'string' || !installed().includes(editor)) return false
  const goTo = KNOWN.find(({ name }) => name === nameOf(editor))?.goTo
  const [file] = files
  if (line && goTo && file && files.length === 1) {
    const command = join(editor, goTo.command)
    if (existsSync(command) && (await run(command, goTo.args(file, line)))) return true
  }
  return run('/usr/bin/open', ['-a', editor, ...files])
}
