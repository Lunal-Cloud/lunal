import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { serveScreen, WINDOWS_SOURCE } from './server.ts'
import { windowsControls } from './windows-input.ts'

/*
 * `lunal-screen lunal-screen-1 <folder> <port>`: the daemon's program, run a second
 * time in the session someone is signed in to, for its screen. Core sets it up
 * (windows-screen.ts there): the folder has ffmpeg and, in `authorization`,
 * the header to let in. Core looks for the argument in the program to tell
 * whether a daemon is new enough to have this.
 */
export const SCREEN_ARG = 'lunal-screen-1'

export const runScreen = async () => {
  const [folder, port] = process.argv.slice(3)
  if (process.platform !== 'win32' || !folder || !port) process.exit(2)
  serveScreen({
    port: Number(port),
    authorization: readFileSync(join(folder, 'authorization'), 'utf8').trim(),
    ffmpeg: join(folder, 'ffmpeg.exe'),
    source: WINDOWS_SOURCE,
    controls: await windowsControls(),
  })
}
