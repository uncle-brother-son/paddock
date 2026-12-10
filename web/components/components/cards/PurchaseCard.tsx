import type { ReactNode } from 'react'

import { StatusTag } from '@/components/ui/tags/StatusTag'
import type { PurchaseCardView } from '@/lib/confirmation/order'
import type { CardPicture } from '@/lib/shop/cards'

/** The picture is 96px wide, as drawn, whatever the window. */
const PURCHASE_PICTURE_SIZES = '96px'

/**
 * Figma "PurchaseCard" (04 Components > Cards, 1110:10327), Summary=no: one thing an order bought, on the confirmation
 * page (W90c): a membership, a session booking, an event booking, a product (Type=merch) or a gift card. On
 * Surface/Card with 4px corners and 16px all round: the picture, 96 by 120 with 4px corners on Object/Product BG
 * (empty when the card has none: Figma draws a product's and an event's), then, 16px from it, a column 16px apart: the
 * title in Label 12 with its StatusTag at the right; the muted line under it (when a session is); its list, a line for
 * each person and add-on 8px apart (the name, a muted note straight after it, the figure at the right); its lines of
 * words (where a product is going); and its buttons, which wrap one to a line when the card is narrow.
 *
 * Device=desktop and Device=mobile are the card's own width (a container query at 560px, between a phone's 358 and
 * the page's 692): wide, a line of the list is its name, its note and its figure side by side; narrow, the note goes
 * under the name. So it is right wherever the card is put.
 *
 * Every word and figure is given (lib/confirmation/order.ts, from the Worker's order read): the card works nothing
 * out. Its buttons are the page's (`actions`): Add to calendar, and a signed-in customer's way into their account.
 * The picture says nothing a screen reader needs beyond the title beside it.
 *
 * W92a: Summary=yes (1124:10329, 1125:10326; on a phone 1176:16526, 1176:16576), the account's Bookings and Events
 * lists: the same card, whose list is plain lines of a label and its figure ("People 2", "Paid £18.00 + 1 credit"),
 * 8px apart, the figure at the right in Text/Muted Primary, wrapping when it is long; no note, no lines of words.
 * `titleAs`: its title's heading level (h3 under the confirmation's sections, h2 under a list page's own heading).
 *
 * W92n: where the title's longest word and its tag don't fit on one line ("Payment needed" on a 320 phone), the tag goes
 * under the title (not drawn).
 */
export function PurchaseCard({
  card,
  picture = null,
  actions = null,
  summary = false,
  titleAs: Title = 'h3',
}: {
  card: PurchaseCardView
  picture?: CardPicture | null
  /** Its buttons; null with none. */
  actions?: ReactNode
  /** Figma's Summary=yes. */
  summary?: boolean
  titleAs?: 'h2' | 'h3'
}) {
  return (
    <article data-purchase-card={card.type} {...(summary ? { 'data-purchase-summary': '' } : {})} className="@container rounded-s bg-surface-card p-16">
      <div className="flex items-start gap-16">
        <PurchasePicture picture={picture} />
        <div className="flex min-w-0 flex-1 flex-col items-start gap-16">
          <div className="flex w-full flex-wrap items-start gap-x-8 gap-y-12">
            <Title className="min-w-min flex-1 text-label-12 text-text-primary">{card.title}</Title>
            <StatusTag className="shrink-0">{card.tag}</StatusTag>
          </div>
          {card.meta ? <p className="text-copy-12 text-text-muted-primary">{card.meta}</p> : null}
          {summary && card.rows.length > 0 ? (
            <dl className="flex w-full flex-col gap-8">
              {card.rows.map((row) => (
                <div key={row.key} data-purchase-row={row.key} className="flex items-start gap-8">
                  <dt className="shrink-0 text-copy-12 text-text-primary">{row.label}</dt>
                  <dd className="min-w-0 flex-1 text-right text-copy-12 text-text-muted-primary">{row.value}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          {!summary && card.rows.length > 0 ? (
            <ul className="flex w-full flex-col gap-8">
              {card.rows.map((row) => (
                <li key={row.key} data-purchase-row={row.key} className={`flex items-start ${row.status ? 'gap-8' : 'gap-12'}`}>
                  <span className="flex min-w-0 flex-1 flex-col gap-8 @min-[560px]:flex-row">
                    <span className="text-copy-12 text-text-primary">{row.label}</span>
                    {row.status ? <span className="text-copy-12 text-text-muted-primary @min-[560px]:min-w-0 @min-[560px]:flex-1">{row.status}</span> : null}
                  </span>
                  {row.value ? <span className="shrink-0 text-copy-12 whitespace-nowrap text-text-muted-primary">{row.value}</span> : null}
                </li>
              ))}
            </ul>
          ) : null}
          {card.lines.length > 0 ? (
            <div className="flex flex-col gap-8">
              {card.lines.map((line, index) => (
                <p key={index} className={`text-copy-12 ${line.muted ? 'text-text-muted-primary' : 'text-text-primary'}`}>
                  {line.text}
                </p>
              ))}
            </div>
          ) : null}
          {actions ? <div className="flex flex-wrap gap-8">{actions}</div> : null}
        </div>
      </div>
    </article>
  )
}

/**
 * The card's picture: 96 by 120 with 4px corners on Object/Product BG (empty when there is none), as PurchaseCard and
 * BookingDetailCard draw it (Image, Ratio=4:5).
 */
export function PurchasePicture({ picture, className = '' }: { picture: CardPicture | null; className?: string }) {
  return (
    <span data-purchase-picture="" className={`relative block h-[120px] w-[96px] shrink-0 overflow-clip rounded-s bg-object-product-bg ${className}`}>
      {picture ? (
        <picture>
          <img src={picture.src} srcSet={picture.srcSet} sizes={PURCHASE_PICTURE_SIZES} alt="" loading="lazy" decoding="async" className="absolute inset-0 size-full object-cover" />
        </picture>
      ) : null}
    </span>
  )
}
