import type { BagBookingAnswer, BagEventAnswer, BagQuoteOutput } from '@/contracts/bag'
import { whenLine, yearDayLine } from '@/lib/dates'
import type { BagItem, BagPicture } from '@/lib/shop/bag'
import { lineFigure } from '@/lib/shop/bag-quote'
import { pounds } from '@/lib/shop/money'

import { CHECKOUT_COPY as COPY } from './words'

// W90a: the order summary (Figma OrderSummary 968:11846 and SummaryItem 956:15641), from the checkout quote. Every
// figure is the Worker's, written with `pounds` (WQ123); nothing is added up here. The lines the quote left out (a full
// session, a second booking that day) stay in the bag and are not in the checkout (backend log 2).

/** One SummaryItem: the name, its muted lines, the figure at its right, and the picture the bag line kept. */
export type SummaryItemView = {
  lineId: string
  title: string
  lines: string[]
  price: string
  /** W144b: before the first quote, about how wide the figure will be: its place is kept empty at that width, never shown. */
  priceRoom?: string
  picture: BagPicture | null
}

/** A price line ("Subtotal £188", "Discount: WELCOME10 −£4.50") and the total. */
export type SummaryRow = { key: string; label: string; value: string }
export type SummaryTotals = { rows: SummaryRow[]; total: string }

export const isNothing = (money: string): boolean => /^0+(\.0+)?$/.test(money.trim())
/** Money taken off, with the minus sign (U+2212), as drawn: "−£4.50". */
export const minus = (money: string): string => `−${pounds(money)}`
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
 * 1 credit - Guest £15" (WQ122's guests in one: "4 Guests £15" each), and each add-on on its own line. The figure at
 * the right is the Worker's for the whole line (W90a2, WQ148: credits used, and money paid with the guests and the
 * add-ons): "1 credit + £18"; the page adds nothing up.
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
  // W90a2 (WQ148): the figure at the right is the Worker's (credits used and money paid on the line, guests and add-ons
  // included): "1 credit + £18", "2 credits", "£75".
  return { lineId: item.lineId, title: item.show.name, lines: lines.filter((line) => line !== ''), price: lineFigure(answer.figure), picture: item.show.picture }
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
  return { lineId: item.lineId, title: item.show.name, lines: lines.filter((line) => line !== ''), price: lineFigure(answer.figure), picture: item.show.picture }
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

/** A line whose words only the quote knows: empty, at a line's height (a no-break space). */
const EMPTY_LINE = '\u00a0'

/** What the page knows of a signed-in customer that says credits may be used: they have had a membership, or a pass. */
export type CreditsHeld = { membership: boolean; passes: boolean }

/**
 * W144b (WQ536): the order summary before the first quote has answered, from the bag alone, so a phone's open summary
 * has its room from the first drawing and the form beneath doesn't move down when the prices arrive. The same rows as
 * `summaryItems` and `summaryTotals` make, with what the bag knows (names, pictures, when, how many) and nothing
 * where the Worker hasn't spoken: no figure, no "£", and an empty line where only the quote has the words (an add-on's
 * name) or where a row can only be expected (the credits, the postage), so nothing is said that the quote may not say.
 */
export function waitingSummary(items: readonly BagItem[], held: CreditsHeld): { items: SummaryItemView[]; totals: SummaryTotals } {
  const buyingCredits = items.some((item) => item.kind === 'membership' || item.kind === 'session_pass')
  /** A public session, booked by someone with credits held or in this bag: its place is likely on a credit. */
  const onCredit = (item: BagItem): boolean => item.kind === 'booking' && item.show.session?.view !== 'private' && (buyingCredits || held.membership || held.passes)
  // Add-on credits come with a membership already held, or a yearly one bought here (Herd from day one, WQ141).
  const addOnCredits = held.membership || items.some((item) => item.kind === 'membership' && item.billing === 'yearly')
  // The figures are only as wide as these, so the words beside them wrap where they will once the Worker's are in.
  const roomOf = (item: BagItem): string => {
    if (item.kind === 'gift_card') return pounds(item.amount)
    if (item.kind !== 'booking' || !onCredit(item)) return pounds('10.00')
    const onAddOns = addOnCredits ? item.addOns.reduce((sum, addOn) => sum + addOn.quantity, 0) : 0
    const paysToo = item.people > 1 || (item.addOns.length > 0 && !addOnCredits)
    return lineFigure({ credits: 1 + onAddOns, money: paysToo ? '10.00' : '0.00' })
  }
  const linesOf = (item: BagItem): string[] => {
    const when = item.show.startsAt ? whenLine(item.show.startsAt) : EMPTY_LINE
    if (item.kind === 'booking') {
      const seats = onCredit(item) ? [`${when} - ${COPY.people(item.people)}`, EMPTY_LINE] : [when, COPY.people(item.people)]
      return [...seats, ...item.addOns.map(() => EMPTY_LINE)]
    }
    if (item.kind === 'event') return [when, COPY.people(item.places)]
    if (item.kind === 'product') return [[item.show.detail, `× ${item.quantity}`].filter(Boolean).join(' - ')]
    if (item.kind === 'gift_card') return [item.format === 'digital' ? 'Digital' : 'Physical', ...(item.recipient ? [`To: ${item.recipient.name} (${item.recipient.email})`] : [])]
    if (item.kind === 'membership') return [...(item.show.detail ? [item.show.detail] : []), BILLING[item.billing]]
    return item.show.note ? [item.show.note] : []
  }
  const empty = (key: string): SummaryRow => ({ key, label: EMPTY_LINE, value: '' })
  const rows: SummaryRow[] = []
  if (items.some(onCredit)) rows.push(empty('session-credits'))
  if (addOnCredits && items.some((item) => item.kind === 'booking' && item.addOns.length > 0)) rows.push(empty('add-on-credits'))
  rows.push({ key: 'subtotal', label: 'Subtotal', value: '' })
  if (items.some((item) => item.kind === 'product' || (item.kind === 'gift_card' && item.format === 'physical'))) rows.push(empty('postage'))
  return {
    items: items.map((item) => ({ lineId: item.lineId, title: item.show.name, lines: linesOf(item), price: '', priceRoom: roomOf(item), picture: item.show.picture })),
    totals: { rows, total: '' },
  }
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
