import type { ReactNode } from 'react'

import { StatusTag } from '@/components/ui/tags/StatusTag'
import type { BookingDetailView, DetailSectionView } from '@/lib/account/bookings'
import type { CardPicture } from '@/lib/shop/cards'

import { DetailRow } from './DetailRow'
import { PurchasePicture } from './PurchaseCard'

/**
 * Figma "BookingDetailCard" (04 Components, 1175:14282): one session booking or event booking on its own page in the
 * account (W92a). On Surface/Card with 4px corners and 16px all round:
 * - the picture (96 by 120, PurchaseCard's) and beside it the Overview: the title in Label 12 with its StatusTag at the
 *   right, 16px on the muted line of when and what, 16px on its words in Copy 12 Text/Primary;
 * - its sections, 32px apart: a heading in Label 12, 16px on its DetailRows 8px apart (Who's coming, Add-ons, Payment);
 * - its buttons, 32px under the last section.
 *
 * Device=desktop and Device=mobile are the card's own width (a container query at 560px, as PurchaseCard's): wide, the
 * Overview, the sections and the buttons are one column beside the picture (Overview to sections 32px); narrow, the
 * picture and the Overview side by side ("CardIntro"), the sections the card's full width 16px under them, and each
 * button the full width, one to a line, 8px apart (wide, they keep their own widths in a row that wraps).
 *
 * The title is the page's heading (Figma draws no other); the sections' headings are under it. Every word is given
 * (lib/account/bookings.ts). The buttons are the page's (`actions`). A section ends with its rows: what Figma draws
 * under them (the waiver note and Add Guest, Add Add-on, the cut-off note) is each change's own slice's, and goes in
 * the section's column, 16px under its rows (`under`, by the section's key), with no other change to the card. W92e:
 * the WaiverNote with Resend waiver email, under Who's coming. W92f: the note under the buttons (Figma's CardFooter: the
 * buttons, then 16px on its words in Copy 12 Text/Muted Primary), `footnote`; W92fg2 (WQ218): words with a link in them
 * too (the page's: "contact us"). W92l: Add Guest under the WaiverNote and Add Add-on under the add-ons, whose section may
 * have no rows yet (not drawn). W92n: where the title's longest word and its tag don't fit on one line ("Payment needed"
 * on a 320 phone), the tag goes under the title, as PurchaseCard's does (not drawn).
 */
export function BookingDetailCard({
  view,
  picture = null,
  actions = null,
  under = {},
  footnote = null,
}: {
  view: BookingDetailView
  picture?: CardPicture | null
  /** Its buttons; null with none. */
  actions?: ReactNode
  /** What goes under a section's rows, by the section's key. */
  under?: Partial<Record<DetailSectionView['key'], ReactNode>>
  /** W92f: the words under its buttons ("You can cancel until …"); null with none. W92fg2: a link may be among them. */
  footnote?: ReactNode
}) {
  return (
    <article data-booking-detail={view.type} className="@container rounded-s bg-surface-card p-16">
      <div className="grid grid-cols-[96px_minmax(0,1fr)] items-start gap-x-16 gap-y-16 @min-[560px]:gap-y-32">
        <PurchasePicture picture={picture} className="@min-[560px]:row-span-2" />
        <div data-detail-overview="" className="flex min-w-0 flex-col gap-16">
          <div className="flex flex-wrap items-start gap-x-8 gap-y-12">
            <h1 className="min-w-min flex-1 text-label-12 text-text-primary">{view.title}</h1>
            <StatusTag className="shrink-0">{view.tag}</StatusTag>
          </div>
          <p className="text-copy-12 text-text-muted-primary">{view.meta}</p>
          {view.body ? <p className="text-copy-12 text-text-primary">{view.body}</p> : null}
        </div>
        <div data-detail-content="" className="col-span-2 flex min-w-0 flex-col gap-32 @min-[560px]:col-span-1 @min-[560px]:col-start-2">
          {view.sections.map((section) => (
            <section key={section.key} aria-labelledby={`detail-${section.key}`} data-detail-section={section.key} className="flex flex-col items-start gap-16">
              <h2 id={`detail-${section.key}`} className="text-label-12 text-text-primary">
                {section.title}
              </h2>
              {section.rows.length > 0 ? (
                <ul className="flex w-full flex-col gap-8">
                  {section.rows.map((row) => (
                    <DetailRow key={row.key} label={row.label} status={row.status} value={row.value} />
                  ))}
                </ul>
              ) : null}
              {under[section.key] ?? null}
            </section>
          ))}
          {actions || footnote ? (
            <div data-detail-footer="" className="flex flex-col gap-16">
              {actions ? (
                <div data-detail-actions="" className="flex flex-col gap-8 @min-[560px]:flex-row @min-[560px]:flex-wrap">
                  {actions}
                </div>
              ) : null}
              {footnote ? (
                <p data-detail-note="" className="text-copy-12 text-text-muted-primary">
                  {footnote}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </article>
  )
}
