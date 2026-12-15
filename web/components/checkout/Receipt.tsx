'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useSyncExternalStore } from 'react'

import { receiptBackToAccount } from '@/lib/account/receipt'
import { cardWords, confirmationSections, confirmationTotals, receiptVatLine } from '@/lib/confirmation/order'
import { CONFIRMATION_COPY, RECEIPT_COPY as COPY } from '@/lib/confirmation/words'
import { londonDay, yearDayLine } from '@/lib/dates'
import { PAGE_TRANSITION_TYPES } from '@/lib/motion/page-transition'
import { confirmationAddress } from '@/lib/routes/checkout'

import { ReceiptFigure, ReceiptLine, ReceiptPaidBy, ReceiptPresses, ReceiptSheet, ReceiptTop, ReceiptTotal, ReceiptTotals, ReceiptWaiting } from './ReceiptParts'
import { useOrderRead, type OrderReadSeams } from './useOrderRead'

export type ReceiptProps = OrderReadSeams & {
  /** The order, from the page's address. */
  orderId: string
}

/** The tab's mark is set before this page opens and never changes while it is open: nothing to listen for. */
const NO_CHANGES = (): (() => void) => () => undefined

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
 *
 * W94a: its parts are ReceiptParts.tsx's, which a membership payment's receipt draws too (WQ255); the page is as it was.
 *
 * W94b (WQ258, WQ263): a full VAT receipt: the club's VAT number under its address, and under the total the VAT the
 * Worker worked out, as at the sale ("Includes VAT at 20%: £7.50"; "No VAT on this receipt" with nothing that carries it).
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

  if (state.status !== 'confirmed') return <ReceiptWaiting words={CONFIRMATION_COPY.loading} />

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
    <ReceiptSheet>
      <ReceiptTop reference={COPY.orderLine(orderNumber)} date={placed ? COPY.date(yearDayLine(placed)) : null} firstName={order.customer.firstName} email={order.customer.email} />

      <div className="flex flex-col gap-32">
        {sections.flatMap((section) =>
          section.cards.map((line) => (
            <ReceiptLine key={line.key} type={line.type} title={line.title} meta={line.meta}>
              {line.rows.map((row) => (
                <ReceiptFigure key={row.key} label={row.label} value={row.value} />
              ))}
            </ReceiptLine>
          ))
        )}
      </div>

      <div className="flex flex-col gap-32 break-inside-avoid">
        <ReceiptTotals vat={receiptVatLine(order.totals.vatIncluded)}>
          {totals.rows.map((row) => (
            <ReceiptFigure key={row.key} label={row.label} value={row.value} />
          ))}
          <ReceiptTotal label={totals.total.label} value={totals.total.value} />
        </ReceiptTotals>
        <ReceiptPaidBy paidBy={paidBy} refundNote={order.payment === 'refunded' ? COPY.refunded : order.payment === 'partially_refunded' ? COPY.partlyRefunded : null} />
      </div>

      <ReceiptPresses back={backTo ?? confirmationAddress(orderId)} backWords={COPY.backToOrder} />
    </ReceiptSheet>
  )
}
