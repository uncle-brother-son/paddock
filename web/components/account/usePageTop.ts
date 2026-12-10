'use client'

import { useLenis } from 'lenis/react'
import { useCallback } from 'react'

import { focusHeading } from './account-parts'

/**
 * W92o: the window to the top of the page at once, and its heading focused, as a page's arrival does it
 * (components/frame/PageTransition.tsx): for a page whose whole content changes with no change of address (Close my
 * account: the list of what is in the way, new figures to confirm, the account closed).
 */
export function usePageTop(): (heading: HTMLElement | null) => void {
  const lenis = useLenis()
  return useCallback(
    (heading) => {
      if (lenis) lenis.scrollTo(0, { immediate: true, force: true })
      else window.scrollTo(0, 0)
      if (heading) focusHeading(heading)
    },
    [lenis]
  )
}
