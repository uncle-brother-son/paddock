'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

import { Icon } from '@/components/brand/Icon'
import { FRAME_BUTTON, FrameButtonLabel } from '@/components/frame/FrameButton'

/** Figma's Type: good news, or a press that didn't go through. */
export type ToastTone = 'success' | 'error'

export type ToastMessage = { tone: ToastTone; words: string }

/** Figma: "Auto-dismisses". How long isn't drawn: 6 seconds, held while a mouse is over it or focus is in it. */
export const TOAST_MS = 6000

const CLOSE = 'Close'

/**
 * Figma "Toast" (04 Components > Feedback, 1241:27194; each account slice's own words on a phone, 1180:24451): a short
 * message after an account press ("Details saved", "Waiver email sent to Sam"). Dark (Surface/Primary in the dark mode),
 * 4px corners, 16px each side and 20px above and below: the tick (Type=success) or the ⓘ (Type=error) and the words in
 * Copy 12, 8px apart, in Text/Primary or Text/Error, the words wrapping; at the right Close (Figma's MenuButton, its
 * press 8px round it), level with the first line. It goes by itself (ToastHost) or with Close.
 */
export function Toast({ tone, words, onClose, className }: ToastMessage & { onClose: () => void; className?: string }) {
  return (
    <div data-theme="dark" data-toast={tone} className={`flex items-start justify-between rounded-s bg-surface-primary px-16 py-20 ${className ?? ''}`}>
      <p role={tone === 'error' ? 'alert' : 'status'} className={`flex min-w-0 flex-1 items-start gap-8 ${tone === 'error' ? 'text-text-error' : 'text-text-primary'}`}>
        <Icon name={tone === 'error' ? 'info' : 'tick'} />
        {/* Its own text style, so its lines are trimmed to the capitals: the first line's top is the icon's. */}
        <span className="min-w-0 flex-1 text-copy-12">{words}</span>
      </p>
      {/* Figma's CloseButton: 12px tall, the MenuButton centred in it (its padding reaching above and below). */}
      <div className="flex h-12 shrink-0 items-center">
        <button type="button" data-toast-close="" onClick={onClose} className={FRAME_BUTTON}>
          <Icon name="close" />
          <FrameButtonLabel>{CLOSE}</FrameButtonLabel>
        </button>
      </div>
    </div>
  )
}

/**
 * A toast being shown: its message, which showing it is (a new message, or the same one again, starts its time again)
 * and how far down the window it sits (under the header).
 */
export type ShownToast = ToastMessage & { id: number; top: number }

/**
 * The header's own height (components/frame/Header.tsx), measured as a toast is shown: the toast sits under it (G22),
 * whether the header is in or has slid away; 0 where there is none (a story).
 */
function headerHeight(): number {
  return document.querySelector<HTMLElement>('.frame-fixed-header')?.offsetHeight ?? 0
}

/** The page's toast: `show` puts a message up (in place of any before it); `close` takes it down. */
export function useToast(): { toast: ShownToast | null; show: (message: ToastMessage) => void; close: () => void } {
  const [toast, setToast] = useState<ShownToast | null>(null)
  const next = useRef(0)
  const show = useCallback((message: ToastMessage) => {
    next.current += 1
    setToast({ ...message, id: next.current, top: headerHeight() })
  }, [])
  const close = useCallback(() => setToast(null), [])
  return { toast, show, close }
}

/**
 * Where an account page's toast is shown (G22: drawn on a phone only, the Toast sits under the header on desktop too):
 * fixed under the header, over the page; on a phone the window's whole width, as Figma's phone draws it (1180:24451,
 * 390 wide), and from 768px over the account page's own columns (AccountShell's 7th to 21st). Not drawn: the place on
 * a desktop, and how it comes and goes (it is there, then gone). Its words are in a region a screen reader is told of
 * when they change (always in the page, so the first message is read too).
 */
export function ToastHost({ toast, onClose }: { toast: ShownToast | null; onClose: () => void }) {
  return (
    <div data-toast-host="" aria-live="polite" className="pointer-events-none fixed inset-x-0 z-20" style={{ top: toast?.top ?? 0 }}>
      {toast ? <TimedToast key={toast.id} toast={toast} onClose={onClose} /> : null}
    </div>
  )
}

/** One showing: it goes after TOAST_MS, the time starting again once a mouse or focus leaves it. */
function TimedToast({ toast, onClose }: { toast: ShownToast; onClose: () => void }) {
  const [held, setHeld] = useState(false)
  useEffect(() => {
    if (held) return
    const timer = window.setTimeout(onClose, TOAST_MS)
    return () => window.clearTimeout(timer)
  }, [held, onClose])
  return (
    // The page grid from 768px only: on a phone the toast is the window's width, with no margin.
    <div className="md:page-grid">
      <div
        className="pointer-events-auto md:col-span-15 md:col-start-7"
        onMouseEnter={() => setHeld(true)}
        onMouseLeave={() => setHeld(false)}
        onFocus={() => setHeld(true)}
        onBlur={() => setHeld(false)}
      >
        <Toast tone={toast.tone} words={toast.words} onClose={onClose} />
      </div>
    </div>
  )
}
