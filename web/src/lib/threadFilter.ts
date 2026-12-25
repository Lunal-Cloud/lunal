import { useSyncExternalStore } from 'react'

/*
 * The environments the main sidebar's threads are narrowed to; none means every
 * thread. Kept in this browser, and shared live between the sidebar and starting a task.
 */

const KEY = 'lunal.thread-filter'
const NONE: string[] = []
const listeners = new Set<() => void>()
let current: string[] | null = null

const read = (): string[] => {
  if (current) return current
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]')
    current = Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string') : NONE
  } catch {
    current = NONE
  }
  return current
}

export const setThreadFilter = (environmentIds: string[]) => {
  current = environmentIds
  try {
    localStorage.setItem(KEY, JSON.stringify(environmentIds))
  } catch {
    // Storage blocked: the filter lasts until a reload.
  }
  for (const listener of listeners) listener()
}

/** A task was just started there: a filter that would hide it takes its environment in. */
export const showInThreadFilter = (environmentId: string | undefined) => {
  const ids = read()
  if (environmentId && ids.length > 0 && !ids.includes(environmentId)) setThreadFilter([...ids, environmentId])
}

/** The picked environments that still exist (all of them until the list is loaded), always in the same order. */
export const activeFilter = (picked: string[], environments: { id: string }[] | undefined) =>
  picked.filter((id) => !environments || environments.some((e) => e.id === id)).sort()

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const useThreadFilter = () => useSyncExternalStore(subscribe, read)
