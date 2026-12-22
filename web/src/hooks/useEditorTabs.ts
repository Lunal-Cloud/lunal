import { useCallback, useEffect, useRef, useState } from 'react'
import { confirm } from '@/components/ui/ConfirmDialog'

/*
 * The editor's tabs. A tab is a file path or a diff (see
 * lib/gitStatus parseTarget). Opening from the tree or search gives a
 * preview tab (italic) that the next one replaces; editing it, or opening it
 * again with `pin`, keeps it.
 */

export interface EditorTab {
  target: string
  preview: boolean
}

/** Where to put the cursor once a tab shows: a search result's line. */
export interface Reveal {
  line: number
  column?: number
  /** Length of the match to select. */
  length?: number
  nonce: number
}

export interface OpenOptions {
  /** Keep it open (not a preview). */
  pin?: boolean
  line?: number
  column?: number
  length?: number
}

/** `initial`: the tabs the page had open last time. */
export function useEditorTabs(initial?: { tabs: EditorTab[]; active: string | null }) {
  const [tabs, setTabs] = useState<EditorTab[]>(initial?.tabs ?? [])
  const [active, setActive] = useState<string | null>(initial?.active ?? null)
  const [reveals, setReveals] = useState<Record<string, Reveal>>({})
  const [dirty, setDirtyState] = useState<ReadonlySet<string>>(() => new Set())
  // Read by the callbacks below, which stay the same between renders.
  const dirtyRef = useRef(dirty)
  const tabsRef = useRef(tabs)
  const activeRef = useRef(active)
  useEffect(() => {
    dirtyRef.current = dirty
    tabsRef.current = tabs
    activeRef.current = active
  }, [dirty, tabs, active])

  const open = useCallback((target: string, options: OpenOptions = {}) => {
    setTabs((list) => {
      const index = list.findIndex((tab) => tab.target === target)
      if (index >= 0) {
        if (!options.pin || !list[index]!.preview) return list
        return list.map((tab, i) => (i === index ? { ...tab, preview: false } : tab))
      }
      const tab = { target, preview: !options.pin }
      // The preview tab (if its edits are saved) gives its place to this one.
      const preview = list.findIndex((item) => item.preview && !dirtyRef.current.has(item.target))
      if (preview >= 0) return list.map((item, i) => (i === preview ? tab : item))
      return [...list, tab]
    })
    setActive(target)
    if (options.line) {
      const { line, column, length } = options
      setReveals((all) => ({ ...all, [target]: { line, column, length, nonce: (all[target]?.nonce ?? 0) + 1 } }))
    }
  }, [])

  const pin = useCallback((target: string) => {
    setTabs((list) => list.map((tab) => (tab.target === target && tab.preview ? { ...tab, preview: false } : tab)))
  }, [])

  const setDirty = useCallback(
    (target: string, value: boolean) => {
      if (value) pin(target)
      setDirtyState((set) => {
        if (set.has(target) === value) return set
        const next = new Set(set)
        if (value) next.add(target)
        else next.delete(target)
        return next
      })
    },
    [pin],
  )

  /** Closes tabs, asking first about unsaved edits. Returns whether they closed. */
  const close = useCallback(
    async (targets: string[]) => {
      const unsaved = targets.filter((target) => dirtyRef.current.has(target))
      if (unsaved.length) {
        const question =
          unsaved.length === 1
            ? `Close ${unsaved[0]!.split('/').pop()} without saving? Your changes will be lost.`
            : `Close ${unsaved.length} files without saving? Your changes will be lost.`
        if (!(await confirm({ title: question, confirmLabel: 'Close without saving' }))) return false
      }
      const closing = new Set(targets)
      const list = tabsRef.current
      const current = activeRef.current
      if (current && closing.has(current)) {
        // The neighbour of the closed active tab.
        const index = list.findIndex((tab) => tab.target === current)
        const after = list.slice(index + 1).find((tab) => !closing.has(tab.target))
        const before = list.slice(0, index).reverse().find((tab) => !closing.has(tab.target))
        setActive((after ?? before)?.target ?? null)
      }
      setTabs((tabs) => tabs.filter((tab) => !closing.has(tab.target)))
      setDirtyState((set) => {
        const next = new Set(set)
        for (const target of targets) next.delete(target)
        return next
      })
      return true
    },
    [],
  )

  const move = useCallback((from: string, to: string) => {
    setTabs((list) => {
      const a = list.findIndex((tab) => tab.target === from)
      const b = list.findIndex((tab) => tab.target === to)
      if (a < 0 || b < 0 || a === b) return list
      const next = [...list]
      const [tab] = next.splice(a, 1)
      next.splice(b, 0, tab!)
      return next
    })
  }, [])

  return { tabs, active, setActive, reveals, dirty, open, pin, setDirty, close, move }
}

export type EditorTabs = ReturnType<typeof useEditorTabs>
