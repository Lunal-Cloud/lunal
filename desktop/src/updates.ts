import { app, autoUpdater, dialog } from 'electron'
import { CHANNELS } from './bridge.ts'
import { sendToPage } from './window.ts'

/** Set when building (scripts/releases.mjs). */
declare const __UPDATE_FEED__: string

const FIRST_MS = 30_000
const EVERY_MS = 4 * 60 * 60_000

/** The version that's downloaded, and starts with the next launch. */
let ready: string | null = null
let checking = false
/** Someone asked, so they're told how it went. */
let asked = false

export const readyUpdate = () => ready

export const restartToUpdate = () => {
  if (ready) autoUpdater.quitAndInstall()
}

const tell = (message: string, detail?: string) => {
  if (!asked) return
  asked = false
  void dialog.showMessageBox({ message, detail })
}

const check = () => {
  // One that's waiting to start is enough: the next is found after it.
  if (checking || ready) return
  checking = true
  autoUpdater.checkForUpdates()
}

/** From the menu bar. */
export const askForUpdate = async () => {
  if (ready) {
    const { response } = await dialog.showMessageBox({
      message: `Lunal ${ready} is ready`,
      detail: 'Restart to start using it.',
      buttons: ['Restart', 'Later'],
      defaultId: 0,
      cancelId: 1,
    })
    if (response === 0) restartToUpdate()
    return
  }
  asked = true
  check()
}

/** Looks for a new version now and then, and downloads it. macOS only takes one signed by the same developer. */
export const startUpdates = () => {
  if (!app.isPackaged) return
  autoUpdater.on('update-available', () => tell('A new version is downloading', 'Lunal says when it’s ready.'))
  autoUpdater.on('update-not-available', () => {
    checking = false
    tell('Lunal is up to date', `You have version ${app.getVersion()}.`)
  })
  autoUpdater.on('update-downloaded', (_event, _notes, name) => {
    checking = false
    ready = name
    sendToPage(CHANNELS.update, ready)
  })
  // Offline, an unsigned build, or an app run from its disk image: tried again next time.
  autoUpdater.on('error', (error) => {
    checking = false
    console.error('update:', error.message)
    tell('Couldn’t check for updates', 'Check your connection, and that Lunal is in your Applications folder.')
  })
  // An Intel build on Apple silicon gets the right one.
  const arch = app.runningUnderARM64Translation ? 'arm64' : process.arch
  autoUpdater.setFeedURL({ url: `${__UPDATE_FEED__}${arch}.json`, serverType: 'json' })
  setTimeout(check, FIRST_MS)
  setInterval(check, EVERY_MS)
}
