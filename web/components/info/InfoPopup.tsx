'use client'

import { useRef, useState, type ReactNode } from 'react'

import { Icon } from '@/components/brand/Icon'
import { FRAME_BUTTON, FrameButtonLabel } from '@/components/frame/FrameButton'
import { Overlay } from '@/components/ui/media/Overlay'
import { usePopup } from '@/components/ui/usePopup'

/** One document the popup can show, drawn on the server so its words are in the page's HTML. */
export type InfoDocument = {
  id: string
  /** Its name for a screen reader (the popup is named by the document it shows). */
  label: string
  /**
   * The title drawn over it in Label 12 (Figma's Terms popup: "Terms & Conditions"; its Event Waiver popup). Null:
   * none is drawn (the Health & Safety popup starts at "Sauna & Cold Plunge Disclaimer").
   */
  title: string | null
  content: ReactNode
}

type InfoPopupProps = {
  /** The documents it can show: every one is in the page's HTML, hidden until asked for. */
  documents: readonly InfoDocument[]
  /** The id of the one on show; null: the popup is shut. */
  open: string | null
  onClose: () => void
}

/**
 * W90c2 (WQ156): the popup the checkout's ticks open, as Figma now draws it (02 Designs - Stage 1: Health & Safety
 * 1292:41504 / 1305:43670, Event Waiver 1301:42398 / 1305:44111, Terms & Conditions 1301:42862 / 1305:44550): one
 * document in a Light panel in the middle of the window over Wayne's Overlay, 12px from the window's top and bottom
 * (on a phone 12px from every edge), with Close at its top right (Figma's MenuButton with its label) and nothing
 * else above the words. The words start 80px down and 16px in, scroll by themselves when they are longer than the
 * panel, and end with 80px beneath them. Figma draws no tabs: each tick's link opens its own document.
 *
 * Its width from 768px: Figma draws 808, which is no column of the grid; it is 14 columns (818 on Figma's frame), the
 * nearest (W73, Wayne: a size that is no token goes to the nearest token or grid column), as the Product Info Panel
 * it replaces on the checkout was.
 *
 * A popup by the build standards (components/ui/usePopup.ts): focus moves in, to Close; the page behind is inert and
 * does not scroll; Esc, Close and the shade close it; focus goes back to the link that opened it. Every document's
 * words are in the page's HTML whether or not the popup is open (docs/build-standards.md, section 9).
 *
 * WQ165 (1 Dec): it rises into its place in the middle as the booking panel does (components/modules/booking/
 * BookingPanel.tsx): straight up from just below the window, with no fade of its own, while the shade fades in behind
 * it, over the long duration (0.64 s) with the smooth curve; closing is the same backwards. The site's reduced-motion
 * rule makes it instant (app/globals.css).
 */
export function InfoPopup({ documents, open, onClose }: InfoPopupProps) {
  const panel = useRef<HTMLDivElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  // The document last asked for stays drawn while the popup goes down out of the window.
  const [last, setLast] = useState(open)
  if (open !== null && open !== last) setLast(open)
  const shown = documents.find((one) => one.id === (open ?? last)) ?? documents[0]
  const isOpen = open !== null && documents.some((one) => one.id === open)
  usePopup({ open: isOpen, onClose, popup: panel, firstFocus: closeButton })

  return (
    <>
      <Overlay open={isOpen} onClick={onClose} opening="duration-long" />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={shown?.label ?? 'Information'}
        data-theme="light"
        data-info="popup"
        // Shut, it waits just below the window: its own height and the 12px it keeps from the edge (as the booking panel).
        // Shown at once on opening, so Close can take focus straight away; hidden only when it has gone down out of sight.
        className={`fixed inset-12 z-30 flex flex-col overflow-clip rounded-s bg-surface-primary pt-64 text-text-primary duration-long ease-smooth md:inset-x-auto md:left-1/2 md:w-[calc((100vw_-_var(--grid-margin)_*_2_-_var(--grid-gutter)_*_23)_/_24_*_14_+_var(--grid-gutter)_*_13)] md:-translate-x-1/2 ${isOpen ? 'visible translate-y-0 transition-[translate]' : 'invisible translate-y-[calc(100%_+_var(--spacing-12))] transition-[translate,visibility]'}`}
      >
        {/* Its words are its name: "Close". */}
        <button ref={closeButton} type="button" onClick={onClose} className={`absolute top-12 right-12 ${FRAME_BUTTON}`}>
          <Icon name="close" />
          <FrameButtonLabel>Close</FrameButtonLabel>
        </button>
        {/*
          The words scroll by themselves. A text style is trimmed to its capitals, and what rises above them would be
          cut off at the scroller's very edge, so 16 of the 80px above the words is the scroller's own. Its focus ring is
          drawn inside it: it reaches the panel's edges.
        */}
        <div tabIndex={0} data-lenis-prevent="" data-info="popup-words" className="min-h-0 flex-1 overflow-y-auto px-16 pt-16 pb-80 focus-visible:-outline-offset-2">
          {documents.map((one) => (
            <div key={one.id} data-info-document={one.id} hidden={one.id !== shown?.id} className={one.id === shown?.id ? 'flex flex-col gap-32' : ''}>
              {one.title ? <h2 className="text-label-12">{one.title}</h2> : null}
              {one.content}
            </div>
          ))}
        </div>
      </div>
    </>
  )
}
