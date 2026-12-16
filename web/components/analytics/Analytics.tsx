'use client'

import { usePathname } from 'next/navigation'
import { useEffect } from 'react'

import { ctaOf, notePress } from '@/lib/analytics/cta'
import { startAnalytics, stopAnalytics, track, viewPage } from '@/lib/analytics/ga'
import { stopMeta } from '@/lib/analytics/meta'
import { journeyOfAddress } from '@/lib/analytics/page'
import { allows, readChoice } from '@/lib/consent/consent'
import { pageOf } from '@/lib/motion/page-transition'

import { useAllowed } from './useTracked'

/**
 * W106: Google Analytics for the whole site, drawn once in the frame (components/frame/FrameShell.tsx) and showing
 * nothing. It starts and stops with the visitor's choice, sends each page's view once, and counts the presses of every
 * button and card link the modules draw. It comes before the page in the frame, so a page's view goes before anything the
 * page itself sends. W109: and the Meta Pixel, with its own yes: it is loaded by the first event it is sent, a page's view.
 */
export function Analytics() {
  const pathname = usePathname()
  const { performance, advertising } = useAllowed()
  const page = pageOf(pathname)

  useEffect(() => {
    // The choice first: an allowed visitor's page opening must never read as a "no", which deletes the services' cookies.
    readChoice()
    if (allows('performance')) startAnalytics()
    else stopAnalytics()
    if (!allows('advertising')) stopMeta()
  }, [performance, advertising])

  useEffect(() => {
    viewPage(page, journeyOfAddress(window.location.pathname) ?? 'other')
  }, [page, performance, advertising])

  useEffect(() => {
    const pressed = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return
      const { target } = event
      if (!target.closest('a, button')) return
      notePress(target)
      const cta = ctaOf(target, window.location.pathname)
      if (cta) track('cta_click', { ...cta, journey: cta.journey ?? journeyOfAddress(window.location.pathname) ?? 'other' })
    }
    // Before the link is followed, whatever the page then does with the press.
    document.addEventListener('click', pressed, true)
    return () => document.removeEventListener('click', pressed, true)
  }, [])

  return null
}
