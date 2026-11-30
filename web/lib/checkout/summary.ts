import type { BagBookingAnswer, BagEventAnswer, BagQuoteOutput } from '@/contracts/bag'
import { whenLine, yearDayLine } from '@/lib/dates'
import type { BagItem, BagPicture } from '@/lib/shop/bag'
import { pounds } from '@/lib/shop/money'

import { CHECKOUT_COPY as COPY } from './words'

// W90a: the order summary (Figma OrderSummary 968:11846 and SummaryItem 956:15641), from the checkout quote. Every
// figure is the Worker's, written with `pounds` (WQ123); nothing is added up here. The lines the quote left out (a full
// session, a second booking that day) stay in the bag and are not in the checkout (backend log 2).

/** One SummaryItem: the name, its muted lines, the figure at its right, and the picture the bag line kept. */
export type SummaryItemView = { lineId: string; title: string; lines: string[]; price: string; picture: BagPicture | null }

/** A price line ("Subtotal £188", "Discount: WELCOME10 −£4.50") and the total. */
export type SummaryRow = { key: string; label: string; value: string }
export type SummaryTotals = { rows: SummaryRow[]; total: string }

const isNothing = (money: string): boolean => /^0+(\.0+)?$/.test(money.trim())
/** Money taken off, with the minus sign (U+2212), as drawn: "−£4.50". */
const minus = (money: string): string => `−${pounds(money)}`
const credits = (count: number): string => (count === 1 ? '1 credit' : `${count} credits`)

const BILLING = { monthly: 'Monthly', yearly: 'Yearly' } as const
const POSTAGE = { standard: COPY.standard, express: COPY.express } as const

/** The add-ons on a booking: "One Towel Hire - × 1 - £3", or "- 1 credit" when an add-on credit covers it. */
function addOnLines(answer: BagBookingAnswer, addOnCreditsUsed: boolean): string[] {
  return answer.addOns.map((addOn) => {
    const name = addOn.name ?? 'Add-on'
    const covered = addOnCreditsUsed && isNothing(addOn.charged)
    return `${name} - × ${addOn.quantity} - ${covered ? credits(addOn.quantity) : pounds(addOn.charged)}`
  })
}

/**
 * A session booking. Every seat paid alike (a visitor, a private booking): "08:00 - Thursday 12 November" and "2
 * people - £15" (each; a private booking's whole price). Otherwise "08:00 - Thursday 12 November - 2 people" and "You
 * 1 credit - Guest £15" (WQ122's guests in one: "4 Guests £15" each). The figure at the right: the credits and the
 * Worker's price for the paid seats ("2 credits + £75"). An add-on's charge stays on its own line: the Worker gives no
 * total of a booking with its add-ons, and the page adds nothing up (W90a report).
 */
function bookingItem(item: BagItem, answer: BagBookingAnswer, addOnCreditsUsed: boolean): SummaryItemView {
  const startsAt = answer.startsAt ?? item.show.startsAt ?? null
  const when = startsAt ? whenLine(startsAt) : ''
  const first = answer.seats[0]
  const alike = answer.bookingType === 'private' || !first || answer.seats.every((seat) => seat.payBy === 'paid' && seat.price === first.price)
  const lines: string[] = []
  if (alike) {
    lines.push(when)
    lines.push(`${COPY.people(answer.people)} - ${pounds(answer.bookingType === 'private' ? answer.price : (first?.price ?? answer.price))}`)
  } else {
    lines.push(`${when} - ${COPY.people(answer.people)}`)
    const you = answer.seats.find((seat) => seat.who === 'you') ?? null
    const guests = answer.seats.filter((seat) => seat.who === 'guest')
    const parts: string[] = []
    if (you) parts.push(`You ${you.payBy === 'paid' ? pounds(you.price ?? '0.00') : credits(1)}`)
    const each = guests[0]?.price ?? null
    if (guests.length > 0 && each !== null) parts.push(`${guests.length === 1 ? 'Guest' : `${guests.length} Guests`} ${pounds(each)}`)
    lines.push(parts.join(' - '))
  }
  lines.push(...addOnLines(answer, addOnCreditsUsed))
  const seatCredits = answer.seats.filter((seat) => seat.payBy !== 'paid').length
  const addOnCredits = addOnCreditsUsed ? answer.addOns.filter((addOn) => isNothing(addOn.charged)).reduce((count, addOn) => count + addOn.quantity, 0) : 0
  const count = seatCredits + addOnCredits
  const price = count === 0 ? pounds(answer.price) : isNothing(answer.price) ? credits(count) : `${credits(count)} + ${pounds(answer.price)}`
  return { lineId: item.lineId, title: item.show.name, lines: lines.filter((line) => line !== ''), price, picture: item.show.picture }
}

/** An event: "16:00 - Sunday 27 December" and "2 people - £25" at one price; else "You £20 (member) - Guest £25". */
function eventItem(item: BagItem, answer: BagEventAnswer): SummaryItemView {
  const startsAt = answer.startsAt ?? item.show.startsAt ?? null
  const when = startsAt ? whenLine(startsAt) : ''
  const first = answer.places[0]
  const lines: string[] = []
  if (!first || answer.places.every((place) => place.priceLevel === 'public' && place.price === first.price)) {
    lines.push(when, `${COPY.people(answer.places.length || 1)} - ${pounds(first?.price ?? answer.price)}`)
  } else {
    lines.push(`${when} - ${COPY.people(answer.places.length)}`)
    const you = answer.places.find((place) => place.who === 'you') ?? null
    const guests = answer.places.filter((place) => place.who === 'guest')
    const parts: string[] = []
    if (you) parts.push(`You ${pounds(you.price)}${you.priceLevel === 'public' ? '' : ' (member)'}`)
    if (guests[0]) parts.push(`${guests.length === 1 ? 'Guest' : `${guests.length} Guests`} ${pounds(guests[0].price)}`)
    lines.push(parts.join(' - '))
  }
  return { lineId: item.lineId, title: item.show.name, lines: lines.filter((line) => line !== ''), price: pounds(answer.price), picture: item.show.picture }
}

/** Each line the checkout keeps, as SummaryItem draws it, in the bag's order. */
export function summaryItems(items: readonly BagItem[], quote: BagQuoteOutput): SummaryItemView[] {
  const addOnCreditsUsed = (quote.checkout?.credits.addOns?.used ?? 0) > 0
  return items.flatMap((item): SummaryItemView[] => {
    const base = { lineId: item.lineId, title: item.show.name, picture: item.show.picture }
    if (item.kind === 'booking') {
      const answer = quote.bookings.find((one) => one.lineId === item.lineId)
      return answer && !answer.leftOut ? [bookingItem(item, answer, addOnCreditsUsed)] : []
    }
    if (item.kind === 'event') {
      const answer = quote.events.find((one) => one.lineId === item.lineId)
      return answer && !answer.leftOut ? [eventItem(item, answer)] : []
    }
    if (item.kind === 'product') {
      const answer = quote.products.find((one) => one.lineId === item.lineId)
      if (!answer || answer.leftOut || answer.quantity === 0) return []
      return [{ ...base, lines: [[item.show.detail, `× ${answer.quantity}`].filter(Boolean).join(' - ')], price: pounds(answer.lineTotal) }]
    }
    if (item.kind === 'gift_card') {
      const answer = quote.giftCards.find((one) => one.lineId === item.lineId)
      if (!answer || answer.leftOut) return []
      const lines = [answer.format === 'digital' ? 'Digital' : 'Physical', ...(item.recipient ? [`To: ${item.recipient.name} (${item.recipient.email})`] : [])]
      return [{ ...base, lines, price: pounds(answer.amount) }]
    }
    if (item.kind === 'membership') {
      const answer = quote.membership
      if (!answer || answer.leftOut) return []
      return [{ ...base, lines: [...(item.show.detail ? [item.show.detail] : []), `${BILLING[answer.billing]} - Renews ${yearDayLine(answer.renewsOn)}`], price: pounds(answer.price) }]
    }
    const answer = quote.sessionPass
    if (!answer || answer.leftOut) return []
    return [{ ...base, lines: item.show.note ? [item.show.note] : [], price: pounds(answer.price) }]
  })
}

/**
 * The price lines and the total (Figma's CardContent): "Session credits" and "Add-on credits" (the counts, when any
 * are used), Subtotal, the postage (when anything is posted; "Free" at nothing), "Discount: WELCOME10", "Store credit"
 * and each "Gift card: ••••PKDS" taken off; TOTAL is what the card or wallet pays (the Worker's `toPay`), or before
 * the checkout's answer, the bag's total.
 */
export function summaryTotals(quote: BagQuoteOutput): SummaryTotals {
  const { totals, checkout } = quote
  const rows: SummaryRow[] = []
  if (totals.creditsUsed.sessions > 0) rows.push({ key: 'session-credits', label: 'Session credits', value: String(totals.creditsUsed.sessions) })
  const addOnCredits = checkout?.credits.addOns?.used ?? 0
  if (addOnCredits > 0) rows.push({ key: 'add-on-credits', label: 'Add-on credits', value: String(addOnCredits) })
  rows.push({ key: 'subtotal', label: 'Subtotal', value: pounds(totals.subtotal) })
  if (totals.postage) rows.push({ key: 'postage', label: POSTAGE[totals.postage.method], value: isNothing(totals.postage.amount) ? COPY.free : pounds(totals.postage.amount) })
  if (!isNothing(totals.promoDiscount)) {
    const code = checkout?.codes.find((one) => one.kind === 'discount' && one.problem === null)?.code ?? null
    rows.push({ key: 'discount', label: code ? `Discount: ${code}` : 'Discount', value: minus(totals.promoDiscount) })
  }
  if (checkout?.storeCredit && !isNothing(checkout.storeCredit.used)) rows.push({ key: 'store-credit', label: 'Store credit', value: minus(checkout.storeCredit.used) })
  for (const code of checkout?.codes ?? []) {
    if (code.kind === 'gift_card' && code.problem === null && code.used !== null && !isNothing(code.used)) rows.push({ key: `gift-card-${code.code}`, label: `Gift card: ${COPY.giftCardChip(code.last4 ?? '')}`, value: minus(code.used) })
  }
  return { rows, total: pounds(checkout ? checkout.toPay : totals.total) }
}
