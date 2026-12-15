'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

import { Icon } from '@/components/brand/Icon'
import { FRAME_BUTTON, FrameButtonLabel } from '@/components/frame/FrameButton'

/**
 * Figma's Type: good news, or a press that didn't go through. `info` is neither (W92lmn2, WQ249; not drawn): a payment
 * still being confirmed, with Type=error's ⓘ and gold.
 */
export type ToastTone = 'success' | 'info' | 'error'

export type ToastMessage = { tone: ToastTone; words: string }

/**
 * Figma: "Auto-dismisses". How long isn't drawn: 6 seconds, held while a mouse is over it or focus is in it; kept until
 * it is closed when the keyboard is in use (TimedToast).
 */
export const TOAST_MS = 6000

const CLOSE = 'Close'

/**
 * Figma "Toast" (04 Components > Feedback, 1241:27194; each account slice's own words on a phone, 1180:24451): a short
 * message after an account press ("Details saved", "Waiver email sent to Sam"). Dark (Surface/Primary in the dark mode),
 * 4px corners, 16px each side and 20px above and below: the tick (Type=success) or the ⓘ (Type=error, and `info`) and the
 * words in Copy 12, 8px apart, in Text/Primary or Text/Error, the words wrapping; at the right Close (Figma's MenuButton,
 * its press 8px round it), level with the first line. It goes by itself (ToastHost) or with Close.
 *
 * W92z2 (the W92z audit's N-screens 5): the toast itself is only what is drawn. What a screen reader is told is
 * ToastHost's (its two always-there elements), so the words drawn here carry no role of their own: an error's was an
 * alert inside the host's polite region, which some screen readers read twice.
 */
export function Toast({ tone, words, onClose, className }: ToastMessage & { onClose: () => void; className?: string }) {
  return (
    <div data-theme="dark" data-toast={tone} className={`flex items-start justify-between rounded-s bg-surface-primary px-16 py-20 ${className ?? ''}`}>
      <p className={`flex min-w-0 flex-1 items-start gap-8 ${tone === 'success' ? 'text-text-primary' : 'text-text-error'}`}>
        <Icon name={tone === 'success' ? 'tick' : 'info'} />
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

/** A toast being shown: its message, and which showing it is (a new message, or the same one again, starts its time again). */
export type ShownToast = ToastMessage & { id: number }

/** The page's toast: `show` puts a message up (in place of any before it); `close` takes it down. */
export function useToast(): { toast: ShownToast | null; show: (message: ToastMessage) => void; close: () => void } {
  const [toast, setToast] = useState<ShownToast | null>(null)
  const next = useRef(0)
  const show = useCallback((message: ToastMessage) => {
    next.current += 1
    setToast({ ...message, id: next.current })
  }, [])
  const close = useCallback(() => setToast(null), [])
  return { toast, show, close }
}

/**
 * The bag's own motion (components/modules/bag/BagDrawer.tsx, W88 and WQ126): it comes in from the right over the long
 * duration with the smooth curve, shown at once and moving; it leaves the same way, hidden only once it is out (its
 * own width and the 12 it stands in, past the window's right edge). With reduced motion on, the stylesheet's own rule
 * (app/globals.css) makes both at once, as it does the bag's.
 */
export const TOAST_IN = 'visible translate-x-0 transition-[translate]'
export const TOAST_OUT = 'invisible translate-x-[calc(100%_+_var(--spacing-12))] transition-[translate,visibility]'

/**
 * Where a page's toast is shown (WQ210, 7 Dec, replacing G22's place under the header): fixed at the window's top right,
 * 12 in from its top and right, over the header, 405 wide from 768px (Figma 1062:7950, its Toast 2139:26463); on a
 * phone 12 in from the top and each side (Figma places no plain toast on a phone page; its one placed toast, the
 * Added to bag toast of 1399:29959, stands there). It slides in from the right and leaves to the right with the bag's
 * motion (TOAST_IN, TOAST_OUT), keeping its words while it leaves. It sits over the header (z-10) and over a page's own
 * popup shade drawn before it, under the popups (z-30): a popup opened over it (the bag, the menu) covers it.
 *
 * W92fg-fixes (the W92fg review's S2): the region (`data-toast-region`) is never hidden; only the toast inside it
 * (`data-toast-host`) slides and is hidden once out. The region takes no presses (`pointer-events-none`), the toast does.
 *
 * W92z2 (the W92z audit's N-screens 5): what a screen reader is told. The region held everything, Close too, so every
 * toast was read with "Close" on the end, and an error (an alert inside the polite region) could be read twice. Now two
 * elements say the words, and nothing else in the region is read out by itself: one read in turn (`aria-live` polite: a
 * success, or `info`), one read at once (assertive: an error). Both are in the page from the start, drawn but not seen
 * and empty, so a screen reader already knows them when a message's words are put into the one for its tone (each
 * showing's words are new ones, so the same message shown again is read again); the words go when the toast closes.
 * The drawn toast, with Close, stands beside them.
 */
export function ToastHost({ toast, onClose }: { toast: ShownToast | null; onClose: () => void }) {
  // The toast last shown, kept while it slides away so it leaves with its words; let go once it is out.
  const [leaving, setLeaving] = useState<ShownToast | null>(toast)
  if (toast !== null && toast !== leaving) setLeaving(toast)
  const open = toast !== null
  const shown = toast ?? leaving
  const said = (assertive: boolean) => (toast !== null && (toast.tone === 'error') === assertive ? <span key={toast.id}>{toast.words}</span> : null)
  return (
    <div data-toast-region="" className="pointer-events-none fixed inset-x-12 top-12 z-20 md:left-auto md:w-[405px]">
      <p data-toast-said="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {said(false)}
      </p>
      <p data-toast-said="alert" aria-live="assertive" aria-atomic="true" className="sr-only">
        {said(true)}
      </p>
      <div
        data-toast-host={open ? 'in' : 'out'}
        onTransitionEnd={(event) => {
          if (!open && event.target === event.currentTarget) setLeaving(null)
        }}
        className={`pointer-events-auto duration-long ease-smooth ${open ? TOAST_IN : TOAST_OUT}`}
      >
        {shown ? <TimedToast key={shown.id} toast={shown} running={open} onClose={onClose} /> : null}
      </div>
    </div>
  )
}

/** Whether the keyboard is what the customer last used (components/frame/InputKind.tsx, which the focus ring follows too). */
const keyboardInUse = (): boolean => document.documentElement.dataset.input === 'key'

/**
 * One showing: it goes after TOAST_MS, the time starting again once a mouse or focus leaves it; none once it is
 * leaving (`running` false).
 *
 * W92z2 (the W92z audit's N-screens 5): when its time is up and the keyboard is what the customer last used, it stays
 * until it is closed (Close, or the next message). Its Close is the page's last Tab stop, so by keyboard it couldn't be
 * reached before it went, and some words are only here ("Waiver email sent to Jim"). After a mouse or a finger it goes
 * by itself, as before.
 */
function TimedToast({ toast, running, onClose }: { toast: ShownToast; running: boolean; onClose: () => void }) {
  const [held, setHeld] = useState(false)
  useEffect(() => {
    if (held || !running) return
    const timer = window.setTimeout(() => {
      if (!keyboardInUse()) onClose()
    }, TOAST_MS)
    return () => window.clearTimeout(timer)
  }, [held, running, onClose])
  return (
    <div onMouseEnter={() => setHeld(true)} onMouseLeave={() => setHeld(false)} onFocus={() => setHeld(true)} onBlur={() => setHeld(false)}>
      <Toast tone={toast.tone} words={toast.words} onClose={onClose} />
    </div>
  )
}
