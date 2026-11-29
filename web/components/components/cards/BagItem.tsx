'use client'

import { useId, useState } from 'react'

import { QuantityStepper } from '@/components/ui/form-controls/QuantityStepper'
import { SiteLink } from '@/components/ui/SiteLink'
import type { BagLineView, BagRow } from '@/lib/shop/bag-quote'
import type { BagPicture } from '@/lib/shop/bag'

/** A line's picture is 96px wide, as drawn, whatever the window. */
export const BAG_PICTURE_SIZES = '96px'

/** Figma's Link 12 in the muted colour (Edit add-ons, Remove, Choose another time), with its tap area round it. */
const LINK = 'relative shrink-0 text-left text-link-12 text-text-muted-primary transition-colors duration-short ease-smooth after:absolute after:-inset-8 hover:text-text-primary'

type BagItemProps = {
  line: BagLineView
  picture: BagPicture | null
  /** The line's own stepper was pressed: its people, its places, its quantity. */
  onCount: (count: number) => void
  onRemove: () => void
  /** A session's "Edit add-ons": the booking panel at its add-ons step for this line. */
  onEditAddOns?: () => void
  /** A session's "Choose another time": the booking panel on this line's day. */
  onAnotherTime?: () => void
  /** W88 (WQ125): the line's link was followed: the bag closes as the page changes. */
  onFollow?: () => void
}

/** The picture's box, 96 by 120 on Object/Product BG, as drawn. */
const PICTURE = 'relative block h-[120px] w-[96px] shrink-0 overflow-clip rounded-s bg-object-product-bg'

const pictureOf = (picture: BagPicture | null) =>
  picture ? (
    // eslint-disable-next-line @next/next/no-img-element -- Next's image optimiser does not run on Workers: the address is Sanity's CDN, sized by the page that added the line.
    <img src={picture.src} srcSet={picture.srcSet} sizes={BAG_PICTURE_SIZES} alt={picture.alt} loading="lazy" decoding="async" className="absolute inset-0 size-full object-cover" />
  ) : null

function Rows({ rows }: { rows: BagRow[] }) {
  return (
    <ul className="flex flex-col gap-8">
      {rows.map((row) => (
        <li key={row.key} className="flex items-start gap-8">
          <span className="min-w-0 flex-1 text-copy-12 text-text-primary">{row.label}</span>
          <span className="flex shrink-0 gap-8">
            {row.before ? (
              <s className="text-label-12 text-text-primary opacity-60">
                <span className="sr-only">Was </span>
                {row.before}
              </s>
            ) : null}
            <span className="text-label-12 text-text-primary">{row.value}</span>
          </span>
        </li>
      ))}
    </ul>
  )
}

/**
 * Figma "BagItem" (04 Components > Cards, 934:13365): one line of the bag. The picture, 96 by 120 with 4px corners on
 * Object/Product BG (empty where the line has none, as Figma draws a session, a membership and a gift card), and 12px
 * beside it the line's words, 16px apart:
 * - Type=Booking: the session's name and when it is, the length and band (muted), the rows (who, and the Worker's
 *   figure: "You 1 Credit", "1 Guest £15", each add-on), "Edit add-ons", then the stepper for its people with Remove;
 * - Type=Event: the name and when it is, the rows ("You - Member Price" with the public price struck through, a
 *   "1 Guest Price" for each guest, or "1 Person" for a visitor), then the stepper for its places with Remove;
 * - Type=Merch: the name with its figure at the right, its colour and size, then the stepper and Remove;
 * - Type=Gift Card: the name with its figure, Digital or Physical, "To: Sam (sam@gmail.com)" with "See message" for a
 *   digital gift, then Remove;
 * - Type=Membership: the plan with its figure, its line, then (muted) its billing and first renewal and "Your
 *   credits can be used on this order.", then Remove; State=pass the pass with its figure, "Valid for 3 months", Remove.
 * Every figure is the Worker's (lib/shop/bag-quote.ts); none is shown before it has answered.
 *
 * A line the Worker flags (Figma BagDrawer "Items need attention", 1175:16237) keeps the picture's height, its words
 * 12px apart, the Worker's message under them (a session's with "Choose another time"; a product lowered to what is
 * left says so in the muted note's place) and its controls at the foot, Remove at the right.
 *
 * A stepper is at its limit only when it is reached (QuantityStepper fades that end). Not drawn: what "See message"
 * opens. Here it shows the message under the line and hides it again (listed in the W87 report).
 *
 * W88 (WQ125): the picture and the title link to the line's page (`line.href`: a product's colour, the event, the
 * Memberships & Passes page, the Gift Card page), looking just as drawn; a session booking has none. The title is the
 * one link a keyboard or a screen reader meets: the picture's is the same address, so it is left out of both.
 */
export function BagItem({ line, picture, onCount, onRemove, onEditAddOns, onAnotherTime, onFollow }: BagItemProps) {
  const [message, setMessage] = useState(false)
  const messageId = useId()
  const attention = line.problem !== null || line.reduced !== null
  const title = line.title

  const remove = (
    <button type="button" onClick={onRemove} aria-label={`Remove ${title}`} className={LINK}>
      Remove
    </button>
  )
  const stepper = line.stepper ? (
    <QuantityStepper big={false} value={line.stepper.value} max={line.stepper.max} onChange={onCount} label={`${title}: ${line.stepper.label.toLowerCase()}`} />
  ) : null

  const heading = (
    <div className="flex items-start gap-8">
      <div className="flex min-w-0 flex-1 flex-col gap-8">
        <h3 className="text-label-12 text-text-primary">
          {line.href ? (
            <SiteLink href={line.href} onClick={onFollow} className="relative after:absolute after:-inset-4">
              {title}
            </SiteLink>
          ) : (
            title
          )}
        </h3>
        {line.meta ? <p className="text-copy-12 text-text-primary">{line.meta}</p> : null}
      </div>
      {line.price ? <p className="shrink-0 text-label-12 text-text-primary">{line.price}</p> : null}
    </div>
  )

  const notes =
    line.notes.length > 0 ? (
      <div className="flex flex-col gap-8">
        {line.notes.map((note) => (
          <p key={note} className="text-copy-12 text-text-muted-primary">
            {note}
          </p>
        ))}
      </div>
    ) : null

  return (
    <li data-bag-line={line.kind} data-line-id={line.lineId} {...(line.leftOut ? { 'data-left-out': '' } : {})} className="flex gap-12">
      {line.href ? (
        <SiteLink href={line.href} onClick={onFollow} tabIndex={-1} aria-hidden="true" data-bag-picture="" className={PICTURE}>
          {pictureOf(picture)}
        </SiteLink>
      ) : (
        <div data-bag-picture="" className={PICTURE}>
          {pictureOf(picture)}
        </div>
      )}

      {attention ? (
        <div className="flex min-h-[120px] min-w-0 flex-1 flex-col justify-between gap-16">
          <div className="flex flex-col gap-12">
            {heading}
            {notes}
            {line.reduced ? <p className="text-copy-12 text-text-muted-primary">{line.reduced}</p> : null}
            {line.problem ? (
              <div className="flex flex-col items-start gap-8">
                <p className="text-copy-12 text-text-primary">{line.problem.message}</p>
                {line.problem.anotherTime && onAnotherTime ? (
                  <button type="button" onClick={onAnotherTime} className={LINK}>
                    Choose another time
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
          <div className={`flex items-end gap-8 ${stepper ? 'justify-between' : 'justify-end'}`}>
            {stepper}
            {remove}
          </div>
        </div>
      ) : (
        <div className="flex min-w-0 flex-1 flex-col gap-16">
          {heading}
          {notes}
          {line.rows.length > 0 ? <Rows rows={line.rows} /> : null}
          {line.recipient ? (
            <div className="flex flex-col gap-8">
              <div className="flex flex-wrap items-start gap-8">
                <p className="text-copy-12 text-text-muted-primary">{line.recipient.to}</p>
                {line.recipient.message ? (
                  // Figma's NoteWrapper: the words with a dotted line 2px beneath them.
                  <button
                    type="button"
                    aria-expanded={message}
                    aria-controls={messageId}
                    onClick={() => setMessage((open) => !open)}
                    className="relative border-b border-dashed border-text-muted-primary pb-2 text-copy-12 text-text-muted-primary transition-colors duration-short ease-smooth after:absolute after:-inset-8 hover:text-text-primary"
                  >
                    See message
                  </button>
                ) : null}
              </div>
              {line.recipient.message ? (
                <p id={messageId} hidden={!message} className="text-copy-12 whitespace-pre-line text-text-primary">
                  {line.recipient.message}
                </p>
              ) : null}
            </div>
          ) : null}
          {line.editAddOns && onEditAddOns ? (
            <button type="button" onClick={onEditAddOns} aria-label={`Edit add-ons for ${title}`} className={`${LINK} self-start`}>
              Edit add-ons
            </button>
          ) : null}
          {stepper ? (
            <div className="flex items-center gap-8">
              {stepper}
              {remove}
            </div>
          ) : (
            <div className="flex items-center">{remove}</div>
          )}
        </div>
      )}
    </li>
  )
}
