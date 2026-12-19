'use client'

import { useEffect, useRef, type ComponentPropsWithoutRef } from 'react'

/**
 * W118 (WQ407): what it is given sticks with its middle at the middle of the window while its parent scrolls past, and
 * never leaves the parent's own padding (so a parent with 24px above and below keeps it 24px inside its edges).
 *
 * It is the browser's own sticking, with nothing done as the page scrolls. Its top sticks at the window's middle and it is
 * drawn half its height higher, so it is in the middle whatever its height. Drawn higher, it would also stop half its
 * height too high at each end, and only its margins can put that right: half its height above, and the same taken off
 * below. A margin can't be a share of the element's own height, so script says what the height is, when it changes; until
 * then it is taken to be a one-line heading's and a button's (`64px`).
 *
 * The window is taken at its shortest (`svh`), as everything else that sticks here: a phone's bars come and go as it
 * scrolls, and must not move it. With reduced motion it is the same: nothing is animated.
 */
export function StickyMiddle({ className, children, ...rest }: ComponentPropsWithoutRef<'div'>) {
  const words = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const element = words.current
    if (!element) return
    // The first look is the observer's own, before the page is painted.
    const sizes = new ResizeObserver(() => element.style.setProperty('--own-height', `${element.getBoundingClientRect().height}px`))
    sizes.observe(element)
    return () => sizes.disconnect()
  }, [])

  return (
    <div ref={words} className={`sticky top-[50svh] mt-[calc(var(--own-height,64px)/2)] mb-[calc(var(--own-height,64px)/-2)] -translate-y-1/2 ${className ?? ''}`} {...rest}>
      {children}
    </div>
  )
}
