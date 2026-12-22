import { useSyncExternalStore } from 'react'

/*
 * How the main sidebar lists threads: one list, newest first (the default), or
 * grouped by environment. Kept in this browser, like the theme, and shared live
 * so a change in Settings shows at once.
 */

export type SidebarThreads = 'list' | 'environments'

const KEY = 'lunal.sidebar-threads'
const listeners = new Set<() => void>()
let current: SidebarThreads | null = null

const read = (): SidebarThreads => {
  if (current) return current
  try {
    current = localStorage.getItem(KEY) === 'environments' ? 'environments' : 'list'
  } catch {
    current = 'list'
  }
  return current
}

export const setSidebarThreads = (value: SidebarThreads) => {
  current = value
  try {
    localStorage.setItem(KEY, value)
  } catch {
    // Storage blocked: the choice lasts until a reload.
  }
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const useSidebarThreads = () => useSyncExternalStore(subscribe, read)
