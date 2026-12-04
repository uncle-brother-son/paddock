'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useSyncExternalStore } from 'react'

import { Button, ButtonLabel, SMALL_SECONDARY_LINK } from '@/components/ui/buttons/Button'
import { SiteLink } from '@/components/ui/SiteLink'
import { BusyNote } from '@/components/ui/Spinner'
import { receiptBackToAccount } from '@/lib/account/receipt'
import { CLUB_ADDRESS } from '@/lib/confirmation/calendar'
import { cardWords, confirmationSections, confirmationTotals } from '@/lib/confirmation/order'
import { CONFIRMATION_COPY, RECEIPT_COPY as COPY } from '@/lib/confirmation/words'
import { londonDay, yearDayLine } from '@/lib/dates'
import { PAGE_TRANSITION_TYPES } from '@/lib/motion/page-transition'
import { confirmationAddress } from '@/lib/routes/checkout'

import { useOrderRead, type OrderReadSeams } from './useOrderRead'

export type ReceiptProps = OrderReadSeams & {
  /** The order, from the page's address. */
  orderId: string
}

/** The tab's mark is set before this page opens and never changes while it is open: nothing to listen for. */
const NO_CHANGES = (): (() => void) => () => undefined

/** The header lies over the top of the page (57px on a phone, 73px from 768px), with the confirmation's 80px under it. On paper there is no header. */
const PAGE = 'flex-1 bg-surface-primary px-16 pt-[calc(57px_+_var(--spacing-80))] pb-120 md:pt-[calc(73px_+_var(--spacing-80))] print:p-0'

/**
 * The order's printable receipt (W90c, WQ134: no PDF is made; the browser's own Print saves one). Figma draws none, so
 * it is the confirmation's own column and type, in Light so it prints as dark words on white paper: the club and its
 * address, the order number (PAD-n) and its date, who it was for, every line the order bought with its figure, the
 * totals, and "Paid by Visa •••• 1234". On paper only the receipt is there (app/globals.css, `@media print`: the
 * frame's header and footer are left out, and so are its two buttons).
 *
 * It reads the order exactly as the confirmation does (useOrderRead: the customer's own, or the link's token, which
 * the tab keeps from the confirmation page, or which an email's link carries after `#`). Anything but a paid order is
 * the confirmation page's to show: the receipt goes there.
 */
export function Receipt({ orderId, ...seams }: ReceiptProps) {
  const router = useRouter()
  const { state } = useOrderRead(orderId, seams)
  // W92b: opened from the account's order page, Back goes there (lib/account/receipt.ts); read in the browser only.
  const backTo = useSyncExternalStore(
    NO_CHANGES,
    () => receiptBackToAccount(orderId),
    () => null
  )
  const elsewhere = state.status !== 'loading' && state.status !== 'confirmed'
  useEffect(() => {
    if (elsewhere) router.replace(confirmationAddress(orderId), { transitionTypes: PAGE_TRANSITION_TYPES })
  }, [elsewhere, orderId, router])

  if (state.status !== 'confirmed') {
    return (
      <div data-theme="light" data-receipt-state="loading" className={PAGE}>
        <BusyNote busy words={CONFIRMATION_COPY.loading} />
      </div>
    )
  }

  const { order, orderNumber } = state.answer
  const sections = confirmationSections(order, false)
  const totals = confirmationTotals(order)
  const card = cardWords(order.card)
  // "Paid by Visa •••• 1234"; with nothing left for a card, that no card was charged. W92b: a desk order keeps no card's
  // details: "Paid by card" (the card reader, a saved card) or "Paid in cash"; one that recorded neither says nothing.
  const deskWords = order.paidBy === 'card' ? COPY.paidByCard : order.paidBy === 'cash' ? COPY.paidInCash : null
  const paidBy = totals.somethingPaid ? (card ? COPY.paidBy(card) : deskWords) : COPY.nothingByCard
  const placed = londonDay(order.placedAt)

  return (
    <div data-theme="light" data-receipt="" className={PAGE}>
      <div className="mx-auto flex w-full max-w-[692px] flex-col gap-64 print:max-w-none print:gap-32">
        <div className="flex flex-col gap-32">
          <div className="flex flex-col gap-8">
            <p className="text-label-12 text-text-primary">{COPY.club}</p>
            <p className="text-copy-12 text-text-muted-primary">{CLUB_ADDRESS}</p>
          </div>
          <h1 className="text-h1 text-text-primary">{COPY.receipt}</h1>
          <div className="flex flex-col gap-8">
            <p className="text-label-12 text-text-primary">{COPY.orderLine(orderNumber)}</p>
            {placed ? <p className="text-copy-12 text-text-muted-primary">{COPY.date(yearDayLine(placed))}</p> : null}
          </div>
          <div className="flex flex-col gap-8">
            <p className="text-label-12 text-text-primary">{COPY.billedTo}</p>
            <p className="text-copy-12 text-text-muted-primary">{order.customer.firstName}</p>
            <p className="text-copy-12 text-text-muted-primary">{order.customer.email}</p>
          </div>
        </div>

        <div className="flex flex-col gap-32">
          {sections.flatMap((section) =>
            section.cards.map((line) => (
              <div key={line.key} data-receipt-line={line.type} className="flex flex-col gap-12 break-inside-avoid">
                <div className="flex flex-col gap-8">
                  <h2 className="text-label-12 text-text-primary">{line.title}</h2>
                  {line.meta ? <p className="text-copy-12 text-text-muted-primary">{line.meta}</p> : null}
                </div>
                <dl className="flex flex-col gap-8">
                  {line.rows.map((row) => (
                    <div key={row.key} className="flex items-start gap-8">
                      <dt className="min-w-0 flex-1 text-copy-12 text-text-primary">{row.label}</dt>
                      <dd className="shrink-0 text-copy-12 whitespace-nowrap text-text-primary">{row.value}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            ))
          )}
        </div>

        <div className="flex flex-col gap-32 break-inside-avoid">
          <dl data-receipt-totals="" className="flex flex-col gap-8">
            {totals.rows.map((row) => (
              <div key={row.key} className="flex items-start gap-8">
                <dt className="min-w-0 flex-1 text-copy-12 text-text-primary">{row.label}</dt>
                <dd className="shrink-0 text-copy-12 whitespace-nowrap text-text-primary">{row.value}</dd>
              </div>
            ))}
            <div className="mt-4 flex items-start gap-8">
              <dt className="min-w-0 flex-1 text-copy-14 text-text-primary">{totals.total.label}</dt>
              <dd className="shrink-0 text-copy-14 whitespace-nowrap text-text-primary">{totals.total.value}</dd>
            </div>
          </dl>
          <div className="flex flex-col gap-8">
            {paidBy ? (
              <p data-receipt-paid-by="" className="text-copy-12 text-text-primary">
                {paidBy}
              </p>
            ) : null}
            {order.payment === 'refunded' ? <p className="text-copy-12 text-text-muted-primary">{COPY.refunded}</p> : null}
            {order.payment === 'partially_refunded' ? <p className="text-copy-12 text-text-muted-primary">{COPY.partlyRefunded}</p> : null}
          </div>
        </div>

        <div className="flex flex-wrap gap-16 print:hidden">
          <Button onClick={() => window.print()}>{COPY.print}</Button>
          <SiteLink href={backTo ?? confirmationAddress(orderId)} className={SMALL_SECONDARY_LINK}>
            <ButtonLabel>{COPY.backToOrder}</ButtonLabel>
          </SiteLink>
        </div>
      </div>
    </div>
  )
}
