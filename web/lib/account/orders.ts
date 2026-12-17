import type { CustomerOrder, CustomerPass, CustomerStoreCreditMovement } from '@/contracts/customer-account'
import type { OrderView } from '@/contracts/order-view'
import { confirmationSections, confirmationTotals, type ConfirmationTotals, type PurchaseCardView } from '@/lib/confirmation/order'
import { CONFIRMATION_COPY, RECEIPT_COPY } from '@/lib/confirmation/words'
import { dayMonthLine, londonDay, orderDayLine, slashedDayLine, yearDayLine } from '@/lib/dates'
import { receiptAddress } from '@/lib/routes/checkout'
import { pounds } from '@/lib/shop/money'

import { orderAddress } from './bookings'
import { ACCOUNT_MONEY_COPY as MONEY, ACCOUNT_ORDERS_COPY as COPY } from './words'

// W92b: what the account's Orders, an order's page, Passes and Store credit draw, made from the Worker's reads
// (contracts/customer-account.ts; an order's page, the confirmation's order read, contracts/order-view.ts) and nothing
// else. Words only: every figure is the Worker's, written the site's one way (`pounds`), and nothing is added up here.

// --------------------------------------------------------------------------------------------------------------------
// Orders (Figma Orders 1061:7629, OrderCard 1175:14716)

/** An OrderCard: "Order number: PAD-10482", its StatusTag, the day and where, "4 items" and the total, a line a thing. */
export type OrderCardView = {
  key: string
  title: string
  tag: string
  /** "Tuesday 10 November 2026 - Online", "Wednesday 28 October 2026 - At The Paddock". */
  placed: string
  /** "4 items": one a line below it. */
  count: string
  total: string
  lines: string[]
  /** View order: the account's order page. */
  href: string
}

const placedWords = (day: string | null, channel: 'online' | 'paddock'): string => [day ? orderDayLine(day) : '', channel === 'online' ? COPY.online : COPY.atThePaddock].filter(Boolean).join(' - ')

/**
 * One line of an order's card, as Figma writes them: "Contrast Therapy (2 people)", "The Paddock T-Shirt", "Smoothie,
 * High Brown Knoll × 1" (an add-on, always with its count; Figma's "Smoothie, " is its category, which the read doesn't
 * give), "Gift card £60", "Core - 4 Sessions membership - first month". Not drawn: a product bought more than once
 * ("Cap × 2"), a yearly membership ("- first year"), a payment towards another order's booking, a payment date change.
 */
export function orderItemLine(item: CustomerOrder['items'][number]): string {
  switch (item.kind) {
    case 'booking':
    case 'event':
      return `${item.name} (${COPY.people(item.count)})`
    case 'booking_payment':
      return COPY.paymentTowards(item.name)
    case 'product':
      return item.count > 1 ? `${item.name} × ${item.count}` : item.name
    case 'add_on':
      return `${item.name} × ${item.count}`
    case 'gift_card':
      return item.amount !== null ? `${COPY.giftCard} ${pounds(item.amount)}` : COPY.giftCard
    case 'membership': {
      // A membership line whose plan isn't known (an older sale at the Paddock) is "Membership".
      const name = item.name ? `${item.name} ${COPY.membership}` : COPY.aMembership
      return item.billing === 'monthly' ? `${name} - ${COPY.firstMonth}` : item.billing === 'yearly' ? `${name} - ${COPY.firstYear}` : name
    }
    case 'payment_date_change':
      return item.name ? `${item.name} ${COPY.membership} ${COPY.paymentDateChange}` : COPY.aPaymentDateChange
    case 'plan_change':
      return item.name ? COPY.changeOfPlanTo(item.name) : COPY.aChangeOfPlan
    case 'session_pass':
      return item.name
  }
}

export function orderCard(order: CustomerOrder): OrderCardView {
  return {
    key: order.orderId,
    title: COPY.orderTitle(order.orderNumber),
    tag: COPY.status[order.status],
    placed: placedWords(order.placedOn, order.channel),
    count: COPY.items(order.items.length),
    total: pounds(order.totalPaid),
    lines: order.items.map(orderItemLine),
    href: orderAddress(order.orderId),
  }
}

// --------------------------------------------------------------------------------------------------------------------
// An order's page (Figma Order detail 1061:7769, on a phone 1110:12333)

export type OrderPageView = {
  /** "Order number: PAD-10482". */
  heading: string
  /** "Tuesday 10 November 2026 - Online". */
  placed: string
  /**
   * The confirmation's cards (lib/confirmation/order.ts), as the order stands now (`forAccount`), one after another with
   * no section titles (Figma's OrderList), each with its button into the account.
   */
  cards: PurchaseCardView[]
  totals: ConfirmationTotals
  /**
   * Not drawn: under the total, that the order has since been refunded, in whole or in part, in the receipt's words
   * (its total is what was paid; the Orders list's tag says "Refunded" or "Part refunded"). Null when it hasn't.
   */
  refundNote: string | null
  /** Download receipt: the order's receipt page (W90c, WQ134). */
  receipt: string
  /** Get help's subject (L-A18): "Help with order PAD-10482". */
  helpSubject: string
  /**
   * W92e (G5): Resend gift card, on each digital gift card the Worker says can be sent again (`resend`: not voided,
   * refunded or expired), by its card's key: the gift card's id, and who it goes to for the toast ("Gift card sent to
   * Sam"): the recipient's name as the buyer gave it, else where it goes (the recipient's email, or the buyer's own when
   * it was sent to them): not drawn.
   */
  giftCardResends: Record<string, { giftCardId: string; sentTo: string }>
}

/**
 * The gift cards' resends, keyed as the confirmation keys their cards (lib/confirmation/order.ts: `gift-card-<n>`, in
 * the order's own order).
 */
function giftCardResends(order: OrderView): OrderPageView['giftCardResends'] {
  const resends: OrderPageView['giftCardResends'] = {}
  order.giftCards.forEach((card, index) => {
    if (!card.resend || card.giftCardId === null) return
    const sentTo = card.recipientEmail ? card.recipientName?.trim() || card.recipientEmail : order.customer.email
    // W92z2: the read gives no email once the account is closed. The account's own page is never a closed customer's
    // (a closed account can't be signed in to), so this only satisfies the type: no Resend without somewhere to name.
    if (sentTo === null) return
    resends[`gift-card-${index}`] = { giftCardId: card.giftCardId, sentTo }
  })
  return resends
}

export function orderPage(orderId: string, orderNumber: string, order: OrderView): OrderPageView {
  return {
    heading: COPY.orderTitle(orderNumber),
    placed: placedWords(londonDay(order.placedAt), order.channel),
    cards: confirmationSections(order, true, true).flatMap((section) => section.cards),
    totals: confirmationTotals(order),
    refundNote: order.payment === 'refunded' ? RECEIPT_COPY.refunded : order.payment === 'partially_refunded' ? RECEIPT_COPY.partlyRefunded : null,
    receipt: receiptAddress(orderId),
    helpSubject: CONFIRMATION_COPY.helpSubject(orderNumber),
    giftCardResends: giftCardResends(order),
  }
}

// --------------------------------------------------------------------------------------------------------------------
// Passes (Figma 1089:15849, on a phone 1090:16226)

/**
 * A PassCard. Active (drawn): its name, which sessions it is for, "Bought … - Expires …", and "3 of 5 left". Used up
 * (drawn): its name and line muted, "Used up 30 September 2026", "Used". Expired with sessions left (not drawn): as a
 * used one, "Expired 12 January 2027", "Expired".
 */
export type PassCardView = {
  key: string
  title: string
  tag: string
  /** Active only: "Used for all session types"; null for a pass of neither level. */
  body: string | null
  /** The muted line under it; null for a used-up pass the read has no day for. */
  note: string | null
  /** Used up or expired: drawn muted. */
  done: boolean
}

export function passCard(pass: CustomerPass): PassCardView {
  const base = { key: pass.passId, title: pass.name }
  if (pass.state === 'active') {
    return {
      ...base,
      tag: MONEY.left(pass.sessionsLeft, pass.sessions),
      body: pass.level ? MONEY.levelWords[pass.level] : null,
      note: `${MONEY.bought(yearDayLine(pass.boughtOn))} - ${MONEY.expires(yearDayLine(pass.expiresOn))}`,
      done: false,
    }
  }
  if (pass.state === 'used') return { ...base, tag: MONEY.used, body: null, note: pass.usedUpOn ? MONEY.usedUp(yearDayLine(pass.usedUpOn)) : null, done: true }
  return { ...base, tag: MONEY.expired, body: null, note: MONEY.expiredOn(yearDayLine(pass.expiresOn)), done: true }
}

// --------------------------------------------------------------------------------------------------------------------
// Store credit (Figma 1062:7815, on a phone 1089:15605)

/** A HistoryItem: what it was, the day ("10/11/2026"; `day`, the London day it names) and the amount with its sign ("−£12", "+£15"). */
export type StoreCreditRowView = { key: string; words: string; day: string; on: string; amount: string }

/** "−£12" spent (a real minus sign), "+£15" given: the Worker's signed figure, written the site's way. */
export function signedPounds(amount: string): string {
  const text = amount.trim()
  return text.startsWith('-') ? `−${pounds(text.slice(1))}` : `+${pounds(text)}`
}

/**
 * What a movement was, in the customer's words (L-A11: never the staff's note or who made it). Drawn: "Used on order
 * PAD-10482", "Booking cancelled (Contrast Therapy, 9 October)", "Refund for order PAD-10210", "Added by The Paddock".
 * The rest are the lead's drafts (lib/account/words.ts).
 */
export function storeCreditWords(movement: CustomerStoreCreditMovement): string {
  const { booking, orderNumber } = movement
  const named = booking ? MONEY.bookingWords(booking.name, booking.on ? dayMonthLine(booking.on) : null) : null
  const aBooking = booking && named ? MONEY.aBooking(booking.kind, named) : null
  switch (movement.kind) {
    case 'used':
      return orderNumber ? MONEY.usedOnOrder(orderNumber) : aBooking ? MONEY.usedOnBooking(aBooking) : MONEY.spent
    case 'refund':
      return orderNumber ? MONEY.refundForOrder(orderNumber) : aBooking ? MONEY.refundForBooking(aBooking) : MONEY.refund
    case 'booking_cancelled':
      return MONEY.bookingCancelled(named)
    case 'event_booking_cancelled':
      return MONEY.eventBookingCancelled(named)
    case 'added':
      return MONEY.addedByThePaddock
    case 'taken_off':
      return MONEY.takenOffByThePaddock
    case 'returned':
      return MONEY.returned
    case 'gift_card_moved':
      return MONEY.giftCardMoved(movement.giftCardLast4)
  }
}

export function storeCreditRows(movements: readonly CustomerStoreCreditMovement[]): StoreCreditRowView[] {
  return movements.map((movement, index) => ({
    key: `movement-${index}`,
    words: storeCreditWords(movement),
    day: movement.on,
    on: slashedDayLine(movement.on),
    amount: signedPounds(movement.amount),
  }))
}
