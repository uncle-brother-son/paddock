'use client'

import { useLayoutEffect, useRef } from 'react'

import type { PageColourName } from '@/lib/modules/page-colour'
import { PAGE_COLOUR, PAGE_THEME_EVENT } from '@/lib/modules/section'

/**
 * The whole page in one colour (W95b, WQ273; Wayne, 15 Dec: the Smoothies page is Mud from its header to its footer,
 * as Figma draws it, 1340:36858). components/modules/PageModules.tsx draws this once, after a page's modules, when an
 * editor gave the page a colour.
 *
 * What it draws is a mark the stylesheet reads, so the page, its footer and the header over it are that colour from the
 * first paint (app/globals.css). Once the script runs, it writes the colour on the page's own element (the one the page
 * transition moves, which holds main and the footer) as W73's `data-theme`: the header looks there for what lies
 * beneath it, and `leavePage` for the page's background. Nothing changes as the page scrolls, so nothing is watched.
 */
export function PageColour({ colour }: { colour: Exclude<PageColourName, 'light'> }) {
  const marker = useRef<HTMLSpanElement>(null)

  useLayoutEffect(() => {
    const page = marker.current?.closest<HTMLElement>('[data-page-transition]')
    if (!page) return
    page.dataset.theme = colour
    window.dispatchEvent(new Event(PAGE_THEME_EVENT))
    return () => {
      delete page.dataset.theme
      window.dispatchEvent(new Event(PAGE_THEME_EVENT))
    }
  }, [colour])

  return <span ref={marker} hidden {...{ [PAGE_COLOUR]: colour }} />
}
