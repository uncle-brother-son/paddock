'use client'

import { Fragment, useId, useRef, useState, type ReactNode, type RefObject } from 'react'

import { Icon } from '@/components/brand/Icon'
import { FRAME_BUTTON, FrameButtonLabel } from '@/components/frame/FrameButton'
import { Overlay } from '@/components/ui/media/Overlay'
import { usePopup } from '@/components/ui/usePopup'
import { ACCOUNT_CHANGE_PAY_COPY as WORDS } from '@/lib/account/words'

/** What the popup gives to what it holds. */
export type ChangePopupParts = {
  /** A press is on its way: the popup can't be closed meanwhile (its answer must be seen). */
  working: boolean
  onWorking: (working: boolean) => void
  /** The popup and its Close: where the focus goes when what had it goes. */
  popup: RefObject<HTMLDivElement | null>
  closeButton: RefObject<HTMLButtonElement | null>
}

type ChangePopupProps = {
  open: boolean
  /** W92m: the width the move's popup is drawn at (1135:10620), the Cancel popup's: 462, where the pay popup is 576. */
  narrow?: boolean
  /** ModalHeader's title ("Add add-ons"). */
  title: string
  onClose: () => void
  /** What is under the header, made afresh at each opening and let go once the popup has slid shut. */
  children: (parts: ChangePopupParts) => ReactNode
}

/**
 * The popup a change to a booking is made in (W92k's pay popup, Figma's AddOnsPayModal 1399:34508, taken out of
 * ChangePayPopup.tsx by W92lmn so that a change's own popup stands in the same one): Dark, on Surface/Primary with 4px
 * corners, 16px inside and 32px between its parts, ModalHeader first (its title in Label 12, Close at the right).
 *
 * The popup is the card popup's (CardPopup, W92h): a layer of its own with its shade, 16px in from a phone's sides and 80
 * down, 576 wide in the middle of a wider window (as drawn), scrolling when taller than the window, rising from below
 * while the shade fades in. Each opening starts afresh, and what it held (Stripe's fields, the wallets' buttons) goes once
 * it has slid shut. By the build standards (usePopup): focus moves to Close, and back to whatever opened it; the page
 * behind is inert; Esc, Close and the shade close it, but not while a press is on its way (its answer must be seen).
 */
export function ChangePopup({ open, narrow = false, title, onClose, children }: ChangePopupProps) {
  const titleId = useId()
  const popup = useRef<HTMLDivElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const [working, setWorking] = useState(false)
  /** The popup's latest opening (0: never opened), so each is made afresh (state adjusted as the popup is drawn, as CardPopup's). */
  const [turn, setTurn] = useState(open ? 1 : 0)
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setTurn(turn + 1)
  }
  /** The last opening that has slid shut: what it held is gone (kept apart from `turn`: CardPopup's W93a note). */
  const [slidShut, setSlidShut] = useState(0)

  const close = () => {
    if (!working) onClose()
  }
  usePopup({ open, onClose: close, popup, firstFocus: closeButton })

  return (
    // A layer of its own above the page (z-30), holding its own shade, as the sign-in popup's.
    <div data-frame-popup="" data-change-pay="host" className="pointer-events-none fixed inset-0 z-30">
      {/* The shade is drawn here; a press on it lands on the layer above it, which closes the popup as the shade would. */}
      <Overlay open={open} opening="duration-long" />
      {/* It scrolls (a popup taller than the window) only while open: shut, the popup waiting below the window would make
          it a region to scroll with nothing in it to reach by keyboard (the page keeps the popup drawn, shut). */}
      <div
        data-lenis-prevent=""
        data-change-pay="layer"
        className={`absolute inset-0 z-30 flex flex-col ${open ? 'pointer-events-auto overflow-y-auto' : 'overflow-hidden'}`}
        onClick={(event) => event.target === event.currentTarget && close()}
      >
        <div
          ref={popup}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          data-change-pay="popup"
          // Shut, it waits below the window; shown at once on opening, so focus can move in, and hidden once it has slid away.
          className={`mx-16 mt-80 mb-16 duration-long ease-smooth md:m-auto ${narrow ? 'md:w-[462px]' : 'md:w-[576px]'} ${open ? 'visible translate-y-0 transition-[translate]' : 'invisible translate-y-[100dvh] transition-[translate,visibility]'}`}
          // Slid shut, what it held goes (Stripe's fields with whatever was typed in them, the wallets' buttons).
          onTransitionEnd={(event) => {
            if (!open && event.target === event.currentTarget) setSlidShut(turn)
          }}
        >
          <div data-theme="dark" data-change-pay="modal" className="flex flex-col gap-32 rounded-s bg-surface-primary p-16">
            <div className="flex items-center justify-between gap-16">
              <h2 id={titleId} className="text-label-12 text-text-primary">
                {title}
              </h2>
              {/* Figma's CloseButton, as the toast's: 12px tall, the MenuButton centred in it (its padding reaching above and below). */}
              <div className="flex h-12 shrink-0 items-center">
                <button ref={closeButton} type="button" onClick={close} {...(working ? { 'aria-disabled': true } : {})} className={FRAME_BUTTON}>
                  <Icon name="close" />
                  <FrameButtonLabel>{WORDS.close}</FrameButtonLabel>
                </button>
              </div>
            </div>
            {turn > slidShut ? <Fragment key={turn}>{children({ working, onWorking: setWorking, popup, closeButton })}</Fragment> : null}
          </div>
        </div>
      </div>
    </div>
  )
}
