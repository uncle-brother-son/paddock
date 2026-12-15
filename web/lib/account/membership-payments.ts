import type { MembershipPayment, MembershipReceiptOutput } from '@/contracts/membership-payments'
import { cardWords, receiptVatLine } from '@/lib/confirmation/order'
import { CONFIRMATION_COPY, RECEIPT_COPY } from '@/lib/confirmation/words'
import { slashedDayLine, yearDayLine } from '@/lib/dates'
import { receiptAddress } from '@/lib/routes/checkout'
import { pounds } from '@/lib/shop/money'

import { membershipReceiptAddress } from './sections'
import { MEMBERSHIP_PAYMENTS_COPY as COPY } from './words'

// W94a (WQ255): what the Membership page's payments and a payment's receipt say, from the Worker's read
// (contracts/membership-payments.ts). Figma draws neither: the list is drawn as Store credit's History card, the receipt
// as the order's (components/checkout/Receipt.tsx).

const KIND_WORDS: Record<MembershipPayment['kind'], string> = {
  first: COPY.first,
  renewal: COPY.renewal,
  plan_change: COPY.planChange,
  payment_date_change: COPY.paymentDateChange,
  other: COPY.payment,
}

const REFUND_WORDS: Record<MembershipPayment['refund'], string | null> = { none: null, part: COPY.partRefunded, full: COPY.refunded }

/** One payment in the list, as Store credit's HistoryItem draws a movement. */
export type PaymentRowView = {
  key: string
  /** The plan and what the payment was for: "Core - 4 Sessions - Renewal". */
  words: string
  /** Under it: the card it was taken from, and whether it has gone back since ("Visa •••• 4242 - Part refunded"); null with neither. */
  note: string | null
  /** The London day it was taken ("2026-11-14", for `<time>`), and as History writes it: "14/11/2026". */
  day: string
  on: string
  amount: string
  /** Its receipt: the membership receipt page, or (a payment an order took) the order's receipt, opened from the account (`orderId`: the tab is marked so its Back comes into the account). */
  receipt: { href: string; orderId: string | null }
}

/** The Membership page's payments, newest first, as the Worker gives them. */
export function paymentRows(payments: readonly MembershipPayment[]): PaymentRowView[] {
  return payments.map((payment, index) => {
    const note = [cardWords(payment.card), REFUND_WORDS[payment.refund]].filter((part): part is string => part !== null).join(' - ')
    const receipt = payment.receipt.kind === 'membership' ? { href: membershipReceiptAddress(payment.receipt.number), orderId: null } : { href: receiptAddress(payment.receipt.orderId), orderId: payment.receipt.orderId }
    return {
      key: `${index}:${payment.receipt.kind === 'membership' ? payment.receipt.number : payment.receipt.orderId}`,
      words: `${payment.name} - ${KIND_WORDS[payment.kind]}`,
      note: note === '' ? null : note,
      day: payment.paidOn,
      on: slashedDayLine(payment.paidOn),
      amount: pounds(payment.amount),
      receipt,
    }
  })
}

/** A membership payment's receipt, as the order's receipt lays its parts out. */
export type MembershipReceiptView = {
  /** "Receipt number: TQVDRXF4-0032". */
  reference: string
  /** "Date: 14 November 2026": the day it was taken. */
  date: string
  firstName: string | null
  email: string
  /** The line: the plan, the time it paid for, and what it was with its figure. */
  title: string
  meta: string | null
  row: { label: string; value: string }
  total: { label: string; value: string }
  /** W94b (WQ263): under the total, "Includes VAT at 20%: £7.50" (the Worker's figure), or "No VAT on this receipt". */
  vat: string
  /** "Paid by Visa •••• 4242"; "Paid by card" with no card's details to name. */
  paidBy: string
  /** Gone back since, in whole or in part; null if not. */
  refundNote: string | null
}

function rowLabel(answer: MembershipReceiptOutput): string {
  if (answer.kind !== 'renewal') return KIND_WORDS[answer.kind]
  return answer.billing === 'yearly' ? COPY.yearlyRenewal : answer.billing === 'monthly' ? COPY.monthlyRenewal : COPY.renewal
}

export function membershipReceiptView(answer: MembershipReceiptOutput): MembershipReceiptView {
  const card = cardWords(answer.card)
  const amount = pounds(answer.amount)
  return {
    reference: COPY.receiptReference(answer.number),
    date: RECEIPT_COPY.date(yearDayLine(answer.paidOn)),
    firstName: answer.customer.firstName,
    email: answer.customer.email,
    title: answer.name,
    meta: answer.period ? COPY.period(yearDayLine(answer.period.from), yearDayLine(answer.period.until)) : null,
    row: { label: rowLabel(answer), value: amount },
    total: { label: CONFIRMATION_COPY.totalPaid, value: amount },
    vat: receiptVatLine(answer.vatIncluded),
    paidBy: card ? RECEIPT_COPY.paidBy(card) : RECEIPT_COPY.paidByCard,
    refundNote: answer.refund === 'full' ? COPY.refundedSince : answer.refund === 'part' ? COPY.partlyRefunded : null,
  }
}
