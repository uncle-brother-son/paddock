'use client'

import { useEffect, useRef } from 'react'
import { useStore } from 'zustand'

import { SERVICES, type Service } from '@/lib/analytics/ga'
import { consentStore } from '@/lib/consent/consent'

/** What the visitor's choice allows, followed as it changes: performance cookies, and advertising ones. */
export function useAllowed(): { performance: boolean; advertising: boolean } {
  const performance = useStore(consentStore, (state) => state.choice?.performance ?? false)
  const advertising = useStore(consentStore, (state) => state.choice?.advertising ?? false)
  return { performance, advertising }
}

/**
 * W106: sends something the page shows, once for each `key` (what is shown; null: nothing yet). Sent as soon as it is
 * there, or, for a visitor who hasn't chosen yet, when they allow it with it still on the page. W109: once to each
 * service, as each has the visitor's own yes: `send` is given the one to tell, and says whether it went
 * (lib/analytics/ga.ts, `track`).
 */
export function useTrackOnce(key: string | null, send: (to: Service) => boolean): void {
  const { performance, advertising } = useAllowed()
  const sent = useRef(new Set<string>())
  const latest = useRef(send)
  useEffect(() => {
    latest.current = send
  })
  useEffect(() => {
    if (key === null) return
    for (const to of SERVICES) {
      const once = `${to} ${key}`
      if (!sent.current.has(once) && latest.current(to)) sent.current.add(once)
    }
  }, [key, performance, advertising])
}
