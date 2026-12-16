'use client'

import { useEffect, useRef } from 'react'
import { useStore } from 'zustand'

import { consentStore } from '@/lib/consent/consent'

/** Whether the visitor's choice allows performance cookies, followed as it changes. */
export const usePerformanceAllowed = (): boolean => useStore(consentStore, (state) => state.choice?.performance ?? false)

/**
 * W106: sends something the page shows, once for each `key` (what is shown; null: nothing yet). Sent as soon as it is
 * there, or, for a visitor who hasn't chosen yet, when they allow it with it still on the page. `send` says whether it
 * went (lib/analytics/ga.ts, `track`).
 */
export function useTrackOnce(key: string | null, send: () => boolean): void {
  const allowed = usePerformanceAllowed()
  const sent = useRef(new Set<string>())
  const latest = useRef(send)
  useEffect(() => {
    latest.current = send
  })
  useEffect(() => {
    if (key === null || sent.current.has(key)) return
    if (latest.current()) sent.current.add(key)
  }, [key, allowed])
}
