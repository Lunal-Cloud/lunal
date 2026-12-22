/** The widths of the app's sidebars on wide screens: dragged by the user, remembered per browser. */

export interface SidebarWidth {
  min: number
  initial: number
  /** Within its limits, for the window as it is now. */
  clamp: (width: number) => number
  read: () => number
  save: (width: number) => void
}

const sidebarWidth = ({ key, min, initial, max }: { key: string; min: number; initial: number; max: () => number }): SidebarWidth => {
  const clamp = (width: number) => Math.round(Math.min(Math.max(width, min), Math.max(min, max())))
  return {
    min,
    initial,
    clamp,
    read: () => {
      try {
        const saved = Number(localStorage.getItem(key))
        return saved ? clamp(saved) : initial
      } catch {
        return initial
      }
    },
    save: (width) => {
      try {
        localStorage.setItem(key, String(width))
      } catch {
        // Storage blocked: the width just doesn't persist.
      }
    },
  }
}

/** The task's files sidebar: at most this share of the window, so the main view keeps room. */
export const TASK_SIDEBAR = sidebarWidth({ key: 'task-sidebar-width', min: 280, initial: 400, max: () => window.innerWidth * 0.6 })
export const readSidebarWidth = TASK_SIDEBAR.read

/** The main (and settings) sidebar. The shell also keeps it under 40% of the window as that narrows. */
export const MAIN_SIDEBAR = sidebarWidth({ key: 'main-sidebar-width', min: 220, initial: 256, max: () => Math.min(480, window.innerWidth * 0.4) })
