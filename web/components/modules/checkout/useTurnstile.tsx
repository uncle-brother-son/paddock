'use client'

import { useCallback, useRef, type ReactNode } from 'react'

import { turnstileWidget, type TurnstileAction, type TurnstileWidget } from '@/lib/checkout/turnstile'

/**
 * W90a (WQ4): Cloudflare Turnstile's widget for one check (`pay` or `email`), and a way to ask it for a fresh token
 * (null when none came). The widget is made when its box is put on the page (a section can come later than the page:
 * the checkout waits for the bag) and taken away with it. It shows only when Cloudflare needs the visitor to do
 * something (lib/checkout/turnstile.ts); empty, its box takes no room.
 */
export function useTurnstile(action: TurnstileAction): { box: ReactNode; token: () => Promise<string | null> } {
  const widget = useRef<Promise<TurnstileWidget> | null>(null)

  const holder = useCallback(
    (container: HTMLDivElement | null) => {
      if (!container) return
      const made = turnstileWidget(container, action)
      widget.current = made
      return () => {
        if (widget.current === made) widget.current = null
        void made.then((one) => one.remove())
      }
    },
    [action]
  )

  const token = useCallback(async () => {
    const made = widget.current
    return made ? (await made).token() : null
  }, [])

  return { box: <div ref={holder} data-turnstile={action} className="empty:hidden" />, token }
}
