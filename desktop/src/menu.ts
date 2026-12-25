import { app, Menu, shell } from 'electron'
import { askForUpdate } from './updates.ts'
import { showWindow, zoomBy } from './window.ts'

/** The menu bar. The app's own shortcuts are the web app's; these are the ones a Mac app is expected to have. */
export const setMenu = () =>
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: app.name,
        submenu: [
          { role: 'about' },
          ...(app.isPackaged ? [{ label: 'Check for Updates…', click: () => void askForUpdate() }] : []),
          { type: 'separator' },
          { label: 'Settings…', accelerator: 'Cmd+,', click: () => showWindow('/settings') },
          { type: 'separator' },
          { role: 'services' },
          { type: 'separator' },
          { role: 'hide' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit' },
        ],
      },
      {
        label: 'File',
        submenu: [
          { label: 'New Task', accelerator: 'Cmd+N', click: () => showWindow('/tasks/new') },
          { type: 'separator' },
          { role: 'close' },
        ],
      },
      { role: 'editMenu' },
      {
        label: 'View',
        submenu: [
          { role: 'reload' },
          ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' as const }]),
          { type: 'separator' },
          { label: 'Actual Size', accelerator: 'Cmd+0', click: () => zoomBy(0) },
          { label: 'Zoom In', accelerator: 'Cmd+Plus', click: () => zoomBy(1) },
          // The same key without Shift.
          { label: 'Zoom In', accelerator: 'Cmd+=', visible: false, acceleratorWorksWhenHidden: true, click: () => zoomBy(1) },
          { label: 'Zoom Out', accelerator: 'Cmd+-', click: () => zoomBy(-1) },
          { type: 'separator' },
          { role: 'togglefullscreen' },
        ],
      },
      { role: 'windowMenu' },
      {
        role: 'help',
        submenu: [
          { label: 'Changelog', click: () => void shell.openExternal('https://lunal.cloud/changelog') },
          { label: 'Discord', click: () => void shell.openExternal('https://discord.gg/3jJSy3HWX9') },
        ],
      },
    ]),
  )
