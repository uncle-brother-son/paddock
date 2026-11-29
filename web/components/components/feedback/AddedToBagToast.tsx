'use client'

import { useId, useRef } from 'react'

import { Icon } from '@/components/brand/Icon'
import { FRAME_BUTTON, FrameButtonLabel } from '@/components/frame/FrameButton'
import { SecondaryButton } from '@/components/ui/buttons/Button'
import { Overlay } from '@/components/ui/media/Overlay'
import { usePopup } from '@/components/ui/usePopup'

/** Figma's words on the toast. */
export const ADDED_TO_BAG = 'Your booking has been Added to your bag'

type AddedToBagToastProps = {
  open: boolean
  onClose: () => void
  /** "Book another session": the booking panel again, from the start. */
  onBookAnother: () => void
  /** "View bag": the bag. */
  onViewBag: () => void
}

/**
 * Figma "AddedToBagToast" (04 Components > Feedback, 1174:13138; over a page 934:11191, on a phone 1399:29959). W88
 * (WQ124, replacing WQ111): no longer shown on the site, which opens the bag instead; kept, with its stories, as
 * Figma still draws it, until Wayne says it can go. WQ111 was:
 * only a session booking shows it, once it is in the bag. Dark, 4px corners, 20px above, 16px each side and 24px
 * below: the tick and "Your booking has been Added to your bag" in Copy 12, and 24px under them "Book another session"
 * and "View bag" (Button Type=secondary, Big=No, 4px apart, wrapping on a phone as drawn), with Close at the top right
 * (Figma's MenuButton, 12px in). Over Wayne's Overlay, 12px in from the window's top and right: 531px wide from 768px,
 * the window's width less 12px each side on a phone.
 *
 * A popup by the build standards (components/ui/usePopup.ts), as the bag is: focus moves in, to Close; the page behind
 * is inert; Esc, Close and the shade close it. Figma draws no motion for it: it comes in from the right as the bag does,
 * over the short duration (listed in the W87 report).
 */
export function AddedToBagToast({ open, onClose, onBookAnother, onViewBag }: AddedToBagToastProps) {
  const toast = useRef<HTMLDivElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  const messageId = useId()
  usePopup({ open, onClose, popup: toast, firstFocus: close })

  return (
    <>
      <Overlay open={open} onClick={onClose} />
      <div
        ref={toast}
        role="dialog"
        aria-modal="true"
        aria-labelledby={messageId}
        data-theme="dark"
        data-toast="added-to-bag"
        data-frame-popup=""
        className={`fixed inset-x-12 top-12 z-30 flex flex-col gap-24 rounded-s bg-surface-primary px-16 pt-20 pb-24 duration-short ease-smooth md:left-auto md:w-[531px] ${open ? 'visible translate-x-0 transition-[translate]' : 'invisible translate-x-[calc(100%_+_var(--spacing-12))] transition-[translate,visibility]'}`}
      >
        {/* The words leave room for Close at their right, as drawn. */}
        <p id={messageId} role="status" className="flex items-center gap-8 pr-80 text-copy-12 text-text-primary">
          <Icon name="tick" className="shrink-0" />
          <span>{ADDED_TO_BAG}</span>
        </p>
        <div className="flex flex-wrap items-center gap-4">
          <SecondaryButton onClick={onBookAnother}>Book another session</SecondaryButton>
          <SecondaryButton onClick={onViewBag}>View bag</SecondaryButton>
        </div>
        <button ref={close} type="button" onClick={onClose} className={`absolute top-12 right-12 ${FRAME_BUTTON}`}>
          <Icon name="close" />
          <FrameButtonLabel>Close</FrameButtonLabel>
        </button>
      </div>
    </>
  )
}
