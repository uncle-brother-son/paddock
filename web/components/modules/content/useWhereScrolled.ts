'use client'

import { useLayoutEffect, type RefObject } from 'react'

/**
 * W98: asks a module to look at where it stands in the window: at once, before the first paint, then once a frame
 * while the page scrolls, and when the window or the module changes size (as PageTheme.tsx watches the page). `look`
 * measures and writes; it has to be the same function from one drawing to the next (useCallback).
 */
export function useWhereScrolled(module: RefObject<HTMLElement | null>, look: () => void): void {
  useLayoutEffect(() => {
    const element = module.current
    if (!element) return
    let frame = 0
    const lookNow = () => {
      frame = 0
      look()
    }
    const lookSoon = () => {
      if (frame === 0) frame = requestAnimationFrame(lookNow)
    }
    look()
    window.addEventListener('scroll', lookSoon, { passive: true })
    window.addEventListener('resize', lookSoon)
    const sizes = new ResizeObserver(lookSoon)
    sizes.observe(element)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', lookSoon)
      window.removeEventListener('resize', lookSoon)
      sizes.disconnect()
    }
  }, [module, look])
}
