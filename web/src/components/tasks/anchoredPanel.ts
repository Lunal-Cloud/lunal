import { useEffect, useLayoutEffect, type RefObject } from 'react'

/**
 * Places a panel over (or under) the task box, from its left edge: on the side
 * with more room, at most `maxWidth` wide and 400px tall, kept on the screen
 * as the box or the window moves.
 */
export const useAnchoredPanel = (
  panelRef: RefObject<HTMLElement | null>,
  anchorRef: RefObject<HTMLElement | null>,
  maxWidth: number,
) => {
  useLayoutEffect(() => {
    const panel = panelRef.current
    const anchor = anchorRef.current
    if (!panel || !anchor) return
    const viewport = window.visualViewport
    const place = () => {
      const rect = anchor.getBoundingClientRect()
      const top = viewport?.offsetTop ?? 0
      const left = viewport?.offsetLeft ?? 0
      const width = viewport?.width ?? window.innerWidth
      const height = viewport?.height ?? window.innerHeight
      const edge = 8
      const above = rect.top - top - edge * 2
      const below = top + height - rect.bottom - edge * 2
      const opensUp = above >= Math.min(below, 320)
      const panelWidth = Math.min(rect.width, width - edge * 2, maxWidth)
      Object.assign(panel.style, {
        left: `${Math.max(left + edge, Math.min(rect.left, left + width - panelWidth - edge))}px`,
        width: `${panelWidth}px`,
        maxHeight: `${Math.max(0, Math.min(opensUp ? above : below, 400))}px`,
        top: opensUp ? 'auto' : `${rect.bottom + edge}px`,
        bottom: opensUp ? `${window.innerHeight - rect.top + edge}px` : 'auto',
        transformOrigin: opensUp ? 'bottom left' : 'top left',
      })
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(anchor)
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    viewport?.addEventListener('resize', place)
    viewport?.addEventListener('scroll', place)
    return () => {
      observer.disconnect()
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
      viewport?.removeEventListener('resize', place)
      viewport?.removeEventListener('scroll', place)
    }
  }, [panelRef, anchorRef, maxWidth])
}

/** Closes a panel on a press anywhere outside it. */
export const useDismissOutside = (panelRef: RefObject<HTMLElement | null>, onClose: (restoreFocus: boolean) => void) => {
  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      if (!panelRef.current?.contains(event.target as Node)) onClose(false)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [panelRef, onClose])
}
