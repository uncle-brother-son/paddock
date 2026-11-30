import { bagQuoteOutputSchema, type BagBookingAnswer, type BagEventAnswer, type BagProblem, type BagQuoteInput, type BagQuoteOutput } from '@/contracts/bag'
import { lengthLabel } from '@/lib/book/book'
import { whenLine, yearDayLine } from '@/lib/dates'

import { BAG_LIMITS, mostOf, type BagItem } from './bag'
import { pounds } from './money'

// W87: the bag's figures. Every one is the Worker's (W86e's bag quote): asked of the public route while no one is
// signed in, and of the customer route with the login's token once someone is. This file asks, and writes the answer
// out as Figma's BagItem and BagDrawer draw it. It makes no sum: where Figma groups seats (the guests), their total is the
// Worker's own (WQ122: `guestsPrice`).

export const PUBLIC_BAG_QUOTE = '/api/v1/shop/bag-quote'
export const CUSTOMER_BAG_QUOTE = '/api/v1/customer/bag-quote'

export type BagQuote = BagQuoteOutput

/** How the bag asks: the site's route, or a story's own answer. Null: no answer (no network, a refusal, a shape it doesn't know). */
export type AskBagQuote = (input: BagQuoteInput, token: string | null, signal?: AbortSignal) => Promise<BagQuote | null>

const isFields = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

/** The bag quote: POST with what the bag holds; the customer route (with the token) when someone is signed in. Never cached. */
export const askBagQuote: AskBagQuote = async (input, token, signal) => {
  try {
    const response = await fetch(token ? CUSTOMER_BAG_QUOTE : PUBLIC_BAG_QUOTE, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(input),
      ...(signal ? { signal } : {}),
    })
    if (!response.ok) return null
    const body: unknown = await response.json()
    if (!isFields(body) || body.ok !== true) return null
    const answer = bagQuoteOutputSchema.safeParse(body.data)
    return answer.success ? answer.data : null
  } catch {
    return null
  }
}

// --- A line as the drawer draws it.

/** A row under a session or an event: who, and the Worker's figure for them ("£15", "£4.50", "1 Credit"); `before` struck through. */
export type BagRow = { key: string; label: string; value: string; before: string | null }

/** Why a line can't be bought as it is: the Worker's words; `anotherTime` for a session another time would fix. */
export type LineProblem = { message: string; anotherTime: boolean }

export type BagLineView = {
  lineId: string
  kind: BagItem['kind']
  title: string
  /** W88 (WQ125): where the picture and the title link to (the page the line was added from); null for a session booking. */
  href: string | null
  /** Under the title: when it is, a product's colour and size, how a gift card is sent, a plan's line. */
  meta: string | null
  /** Muted lines: a session's length and band; a membership's billing and renewal; a pass's expiry. */
  notes: string[]
  /** The figure at the title's right (a product, a gift card, a membership, a pass); null before the Worker says. */
  price: string | null
  /** A session's or an event's rows; none while the line is left out, or before the Worker says. */
  rows: BagRow[]
  /** The Worker's words for a line that can't be bought as it is (Figma "Items need attention"). */
  problem: LineProblem | null
  /** A product lowered to what is left: its words go in the muted note's place, as drawn. */
  reduced: string | null
  leftOut: boolean
  /** The line's own stepper: a session's people, an event's places, a product's quantity. */
  stepper: { value: number; max: number; label: string } | null
  /** A session's "Edit add-ons". */
  editAddOns: boolean
  /** A digital gift card sent to someone: "To: Sam (sam@gmail.com)", and its message ("See message"). */
  recipient: { to: string; message: string | null } | null
}

/** A session's reasons that another time fixes: Figma's "Choose another time". */
const ANOTHER_TIME = new Set<BagProblem['reason']>(['session_full', 'not_enough_spaces', 'booking_closed', 'session_unavailable', 'already_booked_that_day'])

/** A line left out for these keeps its stepper: fewer people or places is the way back in. */
const FEWER_FIXES = new Set<BagProblem['reason']>(['not_enough_spaces', 'too_many_people', 'not_enough_places'])

/**
 * W90a2 (WQ148): a booking's or an event's one figure at the right of its line, in the bag and the checkout summary,
 * written from the Worker's `figure` (credits used on the line, money paid on it): "1 credit + £18", "2 credits", "£75"
 * (WQ123: no .00). Nothing is added up here.
 */
export function lineFigure(figure: BagBookingAnswer['figure']): string {
  const credits = figure.credits === 1 ? '1 credit' : `${figure.credits} credits`
  const money = /^0+(\.0+)?$/.test(figure.money.trim()) ? null : pounds(figure.money)
  if (figure.credits > 0) return money ? `${credits} + ${money}` : credits
  return pounds(figure.money)
}

const peopleWord = (people: number): string => (people === 1 ? '1 Person' : `${people} People`)
const guestWord = (guests: number): string => (guests === 1 ? '1 Guest' : `${guests} Guests`)
const CREDIT = '1 Credit'

/**
 * A session's rows (Figma BagItem Type=Booking): one "1 Person" / "2 People" row with the booking's own figure while
 * every seat is paid alike (a visitor, a private booking); else "You" with its credit or price, and the guests in one
 * row with their total (WQ122: "2 Guests £30", "1 Guest £15"; the Worker's `guestsPrice`). Then each add-on, "One
 * Towel Hire × 1" with its charge.
 */
export function bookingRows(answer: BagBookingAnswer): BagRow[] {
  const rows: BagRow[] = []
  const { seats } = answer
  const first = seats[0]
  const plain = !first || answer.bookingType === 'private' || seats.every((seat) => seat.payBy === 'paid' && seat.price === first.price)
  if (plain) rows.push({ key: 'people', label: peopleWord(answer.people), value: pounds(answer.price), before: null })
  else {
    const you = seats.find((seat) => seat.who === 'you') ?? null
    const guests = seats.filter((seat) => seat.who === 'guest').length
    if (you) rows.push({ key: 'you', label: 'You', value: you.payBy === 'paid' ? pounds(you.price ?? '0.00') : CREDIT, before: null })
    if (guests > 0 && answer.guestsPrice !== null) rows.push({ key: 'guests', label: guestWord(guests), value: pounds(answer.guestsPrice), before: null })
  }
  for (const addOn of answer.addOns) rows.push({ key: `add-on-${addOn.addOn}`, label: `${addOn.name ?? 'Add-on'} × ${addOn.quantity}`, value: pounds(addOn.charged), before: null })
  return rows
}

/**
 * An event's rows (Figma BagItem Type=Event): one "1 Person" / "2 People" row with the line's own figure while every
 * place is at the public price; else "You - Member Price" with the public price struck through beside it, and the
 * guests in one row with their total (WQ122: "2 Guests Price £50", "1 Guest Price £25"; the Worker's `guestsPrice`).
 */
export function eventRows(answer: BagEventAnswer): BagRow[] {
  const { places } = answer
  const first = places[0]
  if (!first || places.every((place) => place.priceLevel === 'public' && place.price === first.price)) {
    return [{ key: 'people', label: peopleWord(places.length || 1), value: pounds(answer.price), before: null }]
  }
  const rows: BagRow[] = []
  const you = places.find((place) => place.who === 'you') ?? null
  if (you) {
    const member = you.priceLevel !== 'public'
    const before = member && you.publicPrice !== null && you.publicPrice !== you.price ? pounds(you.publicPrice) : null
    rows.push({ key: 'you', label: member ? 'You - Member Price' : 'You', value: pounds(you.price), before })
  }
  const guests = places.filter((place) => place.who === 'guest').length
  if (guests > 0 && answer.guestsPrice !== null) rows.push({ key: 'guests', label: `${guestWord(guests)} Price`, value: pounds(answer.guestsPrice), before: null })
  return rows
}

const problemOf = (problem: BagProblem | null, anotherTime = false): LineProblem | null => (problem ? { message: problem.message, anotherTime } : null)

/** A session's length and kind: "60 min - Public - Off-Peak", "60 min - Private" (as "Your booking" writes it). */
const sessionNote = (minutes: number | null, kind: 'public' | 'private' | null, band: string | null): string | null => {
  if (minutes === null || kind === null) return null
  return kind === 'private' ? `${lengthLabel(minutes)} - Private` : `${lengthLabel(minutes)} - Public - ${band ?? ''}`
}

const BILLING_WORDS = { monthly: 'Monthly', yearly: 'Yearly' } as const

/** Each line of the bag as the drawer draws it, from what it holds and, once there is one, the Worker's answer. */
export function bagLines(items: readonly BagItem[], quote: BagQuote | null): BagLineView[] {
  const byLine = <Answer extends { lineId: string }>(answers: readonly Answer[] | undefined) => new Map((answers ?? []).map((answer) => [answer.lineId, answer]))
  const bookings = byLine(quote?.bookings)
  const events = byLine(quote?.events)
  const products = byLine(quote?.products)
  const giftCards = byLine(quote?.giftCards)

  return items.map((item): BagLineView => {
    const base = { lineId: item.lineId, kind: item.kind, title: item.show.name, href: item.kind === 'booking' ? null : (item.show.href ?? null), meta: item.show.detail, notes: [], price: null, rows: [], problem: null, reduced: null, leftOut: false, stepper: null, editAddOns: false, recipient: null }

    if (item.kind === 'booking') {
      const answer = bookings.get(item.lineId) ?? null
      const session = item.show.session
      const startsAt = answer?.startsAt ?? item.show.startsAt ?? null
      const note = answer ? sessionNote(answer.minutes, answer.bookingType, answer.band) : session ? sessionNote(session.session.minutes, session.view, session.session.band) : null
      const leftOut = answer?.leftOut ?? false
      const reason = answer?.problem?.reason ?? null
      return {
        ...base,
        meta: startsAt ? whenLine(startsAt) : null,
        notes: note ? [note] : [],
        // W90a2 (WQ148): the line's one figure at its right; the rows stay beneath.
        price: answer && !leftOut ? lineFigure(answer.figure) : null,
        rows: answer && !leftOut ? bookingRows(answer) : [],
        problem: problemOf(answer?.problem ?? null, reason !== null && ANOTHER_TIME.has(reason)),
        leftOut,
        stepper: !leftOut || (reason !== null && FEWER_FIXES.has(reason)) ? { value: item.people, max: mostOf(item), label: 'Number of people' } : null,
        editAddOns: !leftOut,
      }
    }

    if (item.kind === 'event') {
      const answer = events.get(item.lineId) ?? null
      const startsAt = answer?.startsAt ?? item.show.startsAt ?? null
      const leftOut = answer?.leftOut ?? false
      const reason = answer?.problem?.reason ?? null
      // The spaces left, as the Event page's stepper goes (WQ61); never past what the bag quote takes.
      const left = answer?.placesLeft ?? null
      const max = left === null ? BAG_LIMITS.places : Math.min(Math.max(1, left), BAG_LIMITS.places)
      return {
        ...base,
        meta: startsAt ? whenLine(startsAt) : null,
        price: answer && !leftOut ? lineFigure(answer.figure) : null,
        rows: answer && !leftOut ? eventRows(answer) : [],
        problem: problemOf(answer?.problem ?? null),
        leftOut,
        stepper: !leftOut || (reason !== null && FEWER_FIXES.has(reason)) ? { value: item.places, max, label: 'Number of places' } : null,
      }
    }

    if (item.kind === 'product') {
      const answer = products.get(item.lineId) ?? null
      const reduced = answer?.problem?.reason === 'quantity_reduced' ? answer.problem.message : null
      const none = answer !== null && answer.quantity === 0
      return {
        ...base,
        notes: item.show.note ? [item.show.note] : [],
        price: answer && !answer.leftOut && !none ? pounds(answer.lineTotal) : null,
        problem: reduced ? null : problemOf(answer?.problem ?? null),
        reduced,
        leftOut: answer?.leftOut ?? false,
        // Lowered to what is left: no more than that can be added.
        stepper: none ? null : { value: item.quantity, max: reduced && answer ? Math.max(1, answer.quantity) : mostOf(item), label: 'Quantity' },
      }
    }

    if (item.kind === 'gift_card') {
      const answer = giftCards.get(item.lineId) ?? null
      const { recipient } = item
      return {
        ...base,
        price: answer && !answer.leftOut ? pounds(answer.amount) : null,
        problem: problemOf(answer?.problem ?? null),
        leftOut: answer?.leftOut ?? false,
        recipient: recipient ? { to: `To: ${recipient.name} (${recipient.email})`, message: recipient.message.trim() || null } : null,
      }
    }

    if (item.kind === 'membership') {
      const answer = quote?.membership ?? null
      const notes = answer ? [`${BILLING_WORDS[answer.billing]} - Renews ${yearDayLine(answer.renewsOn)}`, ...(answer.creditsUsable ? ['Your credits can be used on this order.'] : [])] : [BILLING_WORDS[item.billing]]
      return { ...base, notes, price: answer && !answer.leftOut ? pounds(answer.price) : null, problem: problemOf(answer?.problem ?? null), leftOut: answer?.leftOut ?? false }
    }

    const answer = quote?.sessionPass ?? null
    return {
      ...base,
      notes: item.show.note ? [item.show.note] : [],
      price: answer && !answer.leftOut ? pounds(answer.price) : null,
      problem: problemOf(answer?.problem ?? null),
      leftOut: answer?.leftOut ?? false,
    }
  })
}

// --- The totals (Figma BagFooter).

export type TotalRow = { key: string; label: string; value: string; strong: boolean }

export type BagTotals = { rows: TotalRow[]; freeOver: string | null; total: TotalRow }

const POSTAGE_WORDS = { standard: 'Standard UK Delivery', express: 'Express UK Delivery' } as const

/**
 * The footer's rows, all the Worker's: "Session Credit" (only when a credit is used), Subtotal, the postage (only when
 * something is posted; "Free" at nothing), the "Free to pick up and on Standard UK Delivery over £100" line (`freeOver`),
 * and Total.
 */
export function bagTotals(quote: BagQuote): BagTotals {
  const { totals } = quote
  const rows: TotalRow[] = []
  if (totals.creditsUsed.sessions > 0) rows.push({ key: 'credits', label: 'Session Credit', value: String(totals.creditsUsed.sessions), strong: false })
  rows.push({ key: 'subtotal', label: 'Subtotal', value: pounds(totals.subtotal), strong: false })
  if (totals.postage) {
    const free = /^0+(\.0+)?$/.test(totals.postage.amount)
    rows.push({ key: 'postage', label: POSTAGE_WORDS[totals.postage.method], value: free ? 'Free' : pounds(totals.postage.amount), strong: false })
  }
  return {
    rows,
    freeOver: totals.postage?.freeOver ? `Free to pick up and on Standard UK Delivery over ${pounds(totals.postage.freeOver)}` : null,
    total: { key: 'total', label: 'Total', value: pounds(totals.total), strong: true },
  }
}

/** Whether Checkout can be pressed: something in the bag, and at least one line the Worker didn't leave out. */
export function canCheckOut(items: readonly BagItem[], quote: BagQuote | null): boolean {
  if (items.length === 0 || !quote) return false
  const kept = [...quote.bookings, ...quote.events, ...quote.products, ...quote.giftCards, ...(quote.membership ? [quote.membership] : []), ...(quote.sessionPass ? [quote.sessionPass] : [])]
  return kept.some((line) => !line.leftOut)
}

/** The products the Worker priced at fewer than the bag holds (fewer left): the bag's own quantity comes down to match. */
export function reducedProducts(items: readonly BagItem[], quote: BagQuote): { lineId: string; quantity: number }[] {
  return quote.products.flatMap((answer) => {
    const item = items.find((one) => one.lineId === answer.lineId)
    return item?.kind === 'product' && answer.problem?.reason === 'quantity_reduced' && answer.quantity >= 1 && answer.quantity < item.quantity ? [{ lineId: item.lineId, quantity: answer.quantity }] : []
  })
}
