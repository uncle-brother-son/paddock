'use client'

import { useId } from 'react'

import { Icon } from '@/components/brand/Icon'
import { ClubAddressLink } from '@/components/checkout/confirmation-parts'
import { SecondaryButton } from '@/components/ui/buttons/Button'
import { WAIVER_COPY as COPY } from '@/lib/confirmation/words'
import type { CardPicture } from '@/lib/shop/cards'
import type { WaiverBooking } from '@/lib/waiver/view'

/** The picture is 48px wide, as drawn, whatever the window. */
const BOOKING_PICTURE_SIZES = '48px'

/**
 * A waiver page's booking, as both its desktop card (Figma "BookingCard", 1031:9462) and the phone's bar when open
 * ("WaiverSummaryCard", 1031:11845) lay it out: the picture box, 48 by 60 with 4px corners on Object/Product BG, then,
 * 16px from it, a column 16px apart: the name in Label 12 with when it is 8px under it in Copy 12, and the muted note
 * 12px under those ("60 min - Public - Booked by Bob Test"); the club's address as a link; and Add to calendar (Button
 * Type=secondary, 33px high), when there is a date to add. Every word is given (lib/waiver/view.ts, from the Worker's
 * read).
 *
 * W90d3 (WQ180): the box is Figma's Image, the one the checkout's SummaryItem uses (956:15641). The waiver's own
 * frames draw a session, whose box is plain; an event's picture fills it, cut to the box's corners, as SummaryItem's
 * Type=event draws "Aufguss Session with Henry" (956:15638). The picture is given (the page asks the site for the
 * event's, lib/waiver/view.ts); none is the plain box. It says nothing a screen reader needs beyond the name beside it.
 */
export function WaiverBookingDetails({
  booking,
  picture = null,
  onAddToCalendar,
}: {
  booking: WaiverBooking
  /** The booking's picture (an event's first gallery picture, as a card draws it); null: the plain box. */
  picture?: CardPicture | null
  /** Hands the visitor the booking's .ics file; left out, or with no date, there is no button. */
  onAddToCalendar?: (() => void) | undefined
}) {
  return (
    <div data-waiver-booking="" className="flex items-start gap-16">
      <span aria-hidden="true" data-waiver-picture="" className="relative block h-[60px] w-[48px] shrink-0 overflow-clip rounded-s bg-object-product-bg">
        {picture ? (
          <picture>
            <img src={picture.src} srcSet={picture.srcSet} sizes={BOOKING_PICTURE_SIZES} alt="" loading="lazy" decoding="async" className="absolute inset-0 size-full object-cover" />
          </picture>
        ) : null}
      </span>
      <div className="flex min-w-0 flex-1 flex-col items-start gap-16">
        <div className="flex flex-col gap-12">
          <div className="flex flex-col gap-8">
            <p className="text-label-12 text-text-primary">{booking.title}</p>
            {booking.when ? <p className="text-copy-12 text-text-primary">{booking.when}</p> : null}
          </div>
          {booking.note ? <p className="text-copy-12 text-text-muted-primary">{booking.note}</p> : null}
        </div>
        <ClubAddressLink />
        {booking.calendar && onAddToCalendar ? <SecondaryButton onClick={onAddToCalendar}>{COPY.addToCalendar}</SecondaryButton> : null}
      </div>
    </div>
  )
}

export type WaiverSummaryProps = {
  booking: WaiverBooking
  /** W90d3 (WQ180): the booking's picture (an event's); null or left out: the plain box. */
  picture?: CardPicture | null
  /** Figma's Open: yes or no. */
  open: boolean
  onToggle: () => void
  onAddToCalendar?: (() => void) | undefined
}

/**
 * Figma "WaiverSummary" (05 Modules > Waiver, 1031:11761): the bar across the top of a waiver page on a phone, the
 * waiver's counterpart of the checkout's Order Summary bar. Open=no: "YOUR BOOKING" in Label 12 with the chevron at
 * the right, on Surface/Card with no corners, 24px above and below and 16px in. Pressed, it opens in place (Open=yes:
 * the chevron turned up, the booking 24px under the words), pushing the page down, as Figma's prototype changes it.
 * The whole bar is the button, which says whether it is open.
 */
export function WaiverSummary({ booking, picture = null, open, onToggle, onAddToCalendar }: WaiverSummaryProps) {
  const contentsId = useId()
  return (
    <aside aria-label={COPY.yourBooking} data-waiver-summary="" data-open={open} className="flex flex-col gap-24 bg-surface-card px-16 py-24">
      <button type="button" aria-expanded={open} aria-controls={contentsId} onClick={onToggle} className="relative flex items-start justify-between gap-16 text-left after:absolute after:-inset-x-16 after:-inset-y-24">
        <span className="text-label-12 whitespace-nowrap text-text-primary">{COPY.yourBooking}</span>
        <Icon name="chevron" className={`text-text-primary transition-transform duration-short ease-smooth ${open ? 'rotate-180' : ''}`} />
      </button>
      <div id={contentsId} hidden={!open}>
        {open ? <WaiverBookingDetails booking={booking} picture={picture} onAddToCalendar={onAddToCalendar} /> : null}
      </div>
    </aside>
  )
}
