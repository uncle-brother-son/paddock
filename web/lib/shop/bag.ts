import { createJSONStorage, persist, type StateStorage } from 'zustand/middleware'
import { createStore } from 'zustand/vanilla'

import type { BagQuoteInput } from '@/contracts/bag'
import type { ChosenSession } from '@/lib/book/book'

// W74: the one place the shop's pages meet the bag: a size in a card's strip and the Product page's "Add to bag", W75
// an Event page's, W76 the Gift Card page's, W77 the booking panel's "Add to bag" and "Book now", W81 a Membership
// card's and a Session Pass card's. W87: the bag itself. It is kept in this browser (zustand, saved in localStorage,
// and in memory where the browser refuses storage), every line with its own `lineId`, which the Worker's bag quote
// (W86e, `contracts/bag.ts`) echoes back on its answer for that line. Nothing here is a price: what a line costs is only
// ever the Worker's answer (lib/shop/bag-quote.ts); the bag keeps what to ask for, and the words and picture the page
// that added it had (`BagShow`), since the quote gives back ids, not names.

/**
 * W76: a gift card (its type's Sanity document id): how it is sent, its amount as money text ("25.00": a preset, or
 * an Other amount W76a's rule let through; the server asks that rule again when the basket is built), and for a
 * digital card sent as a gift who it goes to, with the message (which may be empty). `recipient` is null when the
 * card comes to the buyer, and always for a physical one.
 */
export type GiftCardLine = {
  giftCard: string
  format: 'digital' | 'physical'
  amount: string
  recipient: { name: string; email: string; message: string } | null
}

/**
 * W77: a session booking from the booking panel: the session (W77a's id), how many people from 1 to the most that
 * session allows, and the add-ons chosen, each by its Sanity document id with how many (none: an empty list). No
 * price goes with it: the server prices the basket itself, and asks the online booking rule again (WQ66).
 */
export type BookingLine = { session: string; people: number; addOns: { addOn: string; quantity: number }[] }

/**
 * W81: a membership: the plan chosen on its card (its Sanity document id: Foal - Core) and how it is billed. No
 * price goes with it: the server prices the basket itself.
 */
export type MembershipLine = { membershipPlan: string; billing: 'monthly' | 'yearly' }

/** W81: a session pass: the pass chosen on its card (its Sanity document id: 5 Session - Core). No price goes with it. */
export type SessionPassLine = { sessionPass: string }

/**
 * What is added: a product (its Sanity document id) in one size, `size` null for a product with no sizes; an event
 * (its Sanity document id) with how many places, from 1 to the spaces left (WQ61); a gift card; a session booking; a
 * membership; or a session pass.
 */
export type BagLine = { product: string; size: string | null } | { event: string; quantity: number } | GiftCardLine | BookingLine | MembershipLine | SessionPassLine

/** A line's picture as the page that added it had it: Sanity's CDN address, its widths, and its words. */
export type BagPicture = { src: string; srcSet: string; alt: string }

/** The session a booking line is for, as the booking panel chose it (no people, no price): what "Edit add-ons" opens on. */
export type BookedSession = Omit<ChosenSession, 'people' | 'total'>

/**
 * W87: what a line shows that the bag quote doesn't give back (it answers with ids): the name, the line under it
 * ("Brown - Medium", "Physical", "4 sessions a month"), a muted note ("Valid for 3 months"), the picture, when it
 * starts (a session's or an event's moment, so the line reads before the quote has answered), and for a session the
 * session as the panel chose it. Words and pictures only, from the page that added the line: never a price.
 */
export type BagShow = {
  name: string
  detail: string | null
  note?: string | null
  picture: BagPicture | null
  startsAt?: string
  session?: BookedSession
  /**
   * W88 (WQ125): the page the line's picture and title link to in the bag: a product's colour's page, the event's
   * page, the page with the Memberships and Session Passes cards, the Gift Card page. None for a session booking.
   */
  href?: string | null
}

/** W88 (WQ125): the address of the page a line is added from, as its link in the bag (only ever pressed, in the browser). */
export const thisPage = (): string => (typeof window === 'undefined' ? '/' : window.location.pathname)

/** A product's line under its name: its colour and its size, "Brown - Medium" (either alone; null with neither). */
export const productDetail = (colour: string | null | undefined, size: string | null): string | null => [colour, size].filter((part): part is string => Boolean(part)).join(' - ') || null

/** A picture as a line keeps it, from a card's or a gallery's sized picture (its first width and the rest). */
export const bagPicture = (picture: { src: string; srcSet: string; alt: string } | null | undefined): BagPicture | null =>
  picture ? { src: picture.src, srcSet: picture.srcSet, alt: picture.alt } : null

/** A page's gallery's first picture as a line keeps it (the desktop cut: the bag draws it 96px wide on every screen). */
export const galleryPicture = (gallery: readonly { picture: { desktop: { src: string; srcSet: string }; alt: string } }[]): BagPicture | null => {
  const first = gallery[0]
  return first ? { src: first.picture.desktop.src, srcSet: first.picture.desktop.srcSet, alt: first.picture.alt } : null
}

/**
 * W90d3 (WQ181): a membership or pass that was chosen in the checkout's own "Add a membership or pass" (`chooseOffer`),
 * not added from its page. The checkout tells the Worker (lib/checkout/form.ts), which then keeps that section on show
 * for it; one added from its own page never brings the section up.
 */
type FromOffer = { fromOffer?: true }

/** A line in the bag, as kept: its id, what it is, and what it shows. */
export type BagItem = { lineId: string; show: BagShow } & (
  | { kind: 'product'; product: string; size: string | null; quantity: number }
  | { kind: 'event'; event: string; places: number }
  | ({ kind: 'gift_card' } & GiftCardLine)
  | ({ kind: 'booking' } & BookingLine)
  | ({ kind: 'membership' } & MembershipLine & FromOffer)
  | ({ kind: 'session_pass' } & SessionPassLine & FromOffer)
)

export type BagKind = BagItem['kind']

/**
 * The most the Worker's bag quote takes (W86a lead call L1, `contracts/bag.ts`): lines of each kind, and the count on
 * one line. A bag is never let past them, so a quote is never refused for its size.
 */
export const BAG_LIMITS = {
  lines: { booking: 10, event: 10, product: 30, gift_card: 10 },
  people: 10,
  places: 50,
  quantity: 99,
} as const

/** The most a line's own stepper goes to, by what it counts. */
export function mostOf(item: BagItem): number {
  if (item.kind === 'booking') return BAG_LIMITS.people
  if (item.kind === 'event') return BAG_LIMITS.places
  return BAG_LIMITS.quantity
}

/** How many a line counts for in the header's "Bag (7)": its people, its places, its quantity; 1 for anything else. */
export function countOf(item: BagItem): number {
  if (item.kind === 'booking') return item.people
  if (item.kind === 'event') return item.places
  if (item.kind === 'product') return item.quantity
  return 1
}

/** The bag's count, as the header and the drawer's title show it. */
export const bagCount = (items: readonly BagItem[]): number => items.reduce((sum, item) => sum + countOf(item), 0)

// --- Kept in the browser.

/** Where the bag is kept in localStorage. */
export const BAG_STORAGE_KEY = 'paddock-bag'

/**
 * localStorage where the browser allows it, and memory where it doesn't (private windows that refuse storage, storage
 * switched off, a full disc, the server): the bag then lasts as long as the page, and adding to it still works.
 */
const inMemory = new Map<string, string>()
export const SAFE_STORAGE: StateStorage = {
  getItem: (name) => {
    try {
      return window.localStorage.getItem(name) ?? inMemory.get(name) ?? null
    } catch {
      return inMemory.get(name) ?? null
    }
  },
  setItem: (name, value) => {
    inMemory.set(name, value)
    try {
      window.localStorage.setItem(name, value)
    } catch {
      // Kept in memory only.
    }
  },
  removeItem: (name) => {
    inMemory.delete(name)
    try {
      window.localStorage.removeItem(name)
    } catch {
      // Nothing kept there.
    }
  },
}

type Fields = Record<string, unknown>
const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value)
const isText = (value: unknown): value is string => typeof value === 'string'
const isCount = (value: unknown, most: number): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= most

const isPicture = (value: unknown): value is BagPicture => isFields(value) && isText(value.src) && isText(value.srcSet) && isText(value.alt)
const isShow = (value: unknown): value is BagShow =>
  isFields(value) &&
  isText(value.name) &&
  (value.detail === null || isText(value.detail)) &&
  (value.picture === null || isPicture(value.picture)) &&
  (value.href === undefined || value.href === null || (isText(value.href) && value.href.startsWith('/') && !value.href.startsWith('//')))
const isAddOns = (value: unknown): value is BookingLine['addOns'] =>
  Array.isArray(value) && value.every((one) => isFields(one) && isText(one.addOn) && isCount(one.quantity, 20))

/** A line kept by an earlier visit, as it must be to be asked for: anything else (an older shape, a hand-edited one) is dropped. */
export function isBagItem(value: unknown): value is BagItem {
  if (!isFields(value) || !isText(value.lineId) || value.lineId.length === 0 || value.lineId.length > 64 || !isShow(value.show)) return false
  switch (value.kind) {
    case 'product':
      return isText(value.product) && (value.size === null || isText(value.size)) && isCount(value.quantity, BAG_LIMITS.quantity)
    case 'event':
      return isText(value.event) && isCount(value.places, BAG_LIMITS.places)
    case 'gift_card':
      return (
        isText(value.giftCard) &&
        (value.format === 'digital' || value.format === 'physical') &&
        isText(value.amount) &&
        (value.recipient === null || (isFields(value.recipient) && isText(value.recipient.name) && isText(value.recipient.email) && isText(value.recipient.message)))
      )
    case 'booking':
      return isText(value.session) && isCount(value.people, BAG_LIMITS.people) && isAddOns(value.addOns)
    case 'membership':
      return isText(value.membershipPlan) && (value.billing === 'monthly' || value.billing === 'yearly') && (value.fromOffer === undefined || value.fromOffer === true)
    case 'session_pass':
      return isText(value.sessionPass) && (value.fromOffer === undefined || value.fromOffer === true)
    default:
      return false
  }
}

/**
 * W88 (WQ124): the line the last add went to (a new line, or the one whose quantity or places went up), and a count
 * that tells one add from the next. Never kept in storage: the frame opens the bag on it, showing that line.
 */
export type BagAdded = { lineId: string; turn: number }

type BagState = { items: BagItem[]; added: BagAdded | null }

/**
 * The bag. It is read from storage only once the page has been drawn (`skipHydration`; the frame calls
 * `bagStore.persist.rehydrate()`), so the server's page and the browser's first drawing agree (an empty bag) and the
 * header's count then follows.
 */
export const bagStore = createStore<BagState>()(
  persist(() => ({ items: [] as BagItem[], added: null as BagAdded | null }), {
    name: BAG_STORAGE_KEY,
    version: 1,
    storage: createJSONStorage(() => SAFE_STORAGE),
    skipHydration: true,
    partialize: (state) => ({ items: state.items }),
    merge: (kept, now) => ({ ...now, items: isFields(kept) && Array.isArray(kept.items) ? kept.items.filter(isBagItem) : now.items }),
  }),
)

const items = (): BagItem[] => bagStore.getState().items
const save = (next: BagItem[]) => bagStore.setState({ items: next })
/** W88 (WQ124): the bag after an add, and the line the add went to, together. */
const saveAdded = (next: BagItem[], lineId: string): true => {
  bagStore.setState((state) => ({ items: next, added: { lineId, turn: (state.added?.turn ?? 0) + 1 } }))
  return true
}

let made = 0
/** A new line's own id: unique in the bag, at most 64 characters. */
function newLineId(): string {
  made += 1
  const random = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : Math.random().toString(36).slice(2)
  return `${Date.now().toString(36)}-${made}-${random}`.slice(0, 64)
}

function itemOf(line: BagLine, show: BagShow, lineId: string): BagItem {
  if ('product' in line) return { lineId, show, kind: 'product', product: line.product, size: line.size, quantity: 1 }
  if ('event' in line) return { lineId, show, kind: 'event', event: line.event, places: Math.min(Math.max(1, line.quantity), BAG_LIMITS.places) }
  if ('giftCard' in line) return { lineId, show, kind: 'gift_card', ...line }
  if ('session' in line) return { lineId, show, kind: 'booking', ...line }
  if ('membershipPlan' in line) return { lineId, show, kind: 'membership', ...line }
  return { lineId, show, kind: 'session_pass', ...line }
}

/**
 * Adds a line to the bag (W87), and says whether it did:
 * - the same product in the same size adds one to that line's quantity;
 * - the same event adds its places to that event's line (one line per event, W86a lead call L2);
 * - a session is a line of its own (the booking panel keeps a second session off a day that has one, WQ116);
 * - a membership or a pass takes the place of any membership or pass already in the bag (one per order);
 * - anything else is a line of its own.
 * W88 (WQ124): an add notes the line it went to (`added`), and the frame opens the bag on it. False only when the
 * line would take the bag past what the Worker's bag quote takes (`BAG_LIMITS`): then nothing
 * changes.
 */
export function addToBag(line: BagLine, show: BagShow): boolean {
  const now = items()
  const item = itemOf(line, show, newLineId())

  if (item.kind === 'product') {
    const same = now.find((one) => one.kind === 'product' && one.product === item.product && one.size === item.size)
    if (same?.kind === 'product') {
      if (same.quantity >= BAG_LIMITS.quantity) return false
      return saveAdded(
        now.map((one) => (one === same ? { ...same, quantity: same.quantity + 1 } : one)),
        same.lineId,
      )
    }
  }
  if (item.kind === 'event') {
    const same = now.find((one) => one.kind === 'event' && one.event === item.event)
    if (same?.kind === 'event') {
      if (same.places + item.places > BAG_LIMITS.places) return false
      return saveAdded(
        now.map((one) => (one === same ? { ...same, places: same.places + item.places } : one)),
        same.lineId,
      )
    }
  }
  if (item.kind === 'membership' || item.kind === 'session_pass') {
    return saveAdded([...now.filter((one) => one.kind !== 'membership' && one.kind !== 'session_pass'), item], item.lineId)
  }
  if (now.filter((one) => one.kind === item.kind).length >= BAG_LIMITS.lines[item.kind]) return false
  return saveAdded([...now, item], item.lineId)
}

/**
 * W90a2 (WQ149): the booking panel's Book now going to the checkout: the session is added as Add to bag adds it (a line
 * of its own, within `BAG_LIMITS`), but nothing opens (no `added`): the panel goes on to the checkout instead.
 */
export function addBookingForCheckout(line: BookingLine, show: BagShow): boolean {
  const now = items()
  if (now.filter((one) => one.kind === 'booking').length >= BAG_LIMITS.lines.booking) return false
  save([...now, itemOf(line, show, newLineId())])
  return true
}

/** W87: a booking line saved back from the booking panel ("Edit add-ons", "Choose another time"): the same line, in its place. */
export function replaceBooking(lineId: string, line: BookingLine, show: BagShow): boolean {
  const now = items()
  if (!now.some((item) => item.lineId === lineId && item.kind === 'booking')) return false
  save(now.map((item): BagItem => (item.lineId === lineId ? { lineId, show, kind: 'booking', ...line } : item)))
  return true
}

/** A line's own count: a session's people, an event's places, a product's quantity (within what each takes). */
export function setCount(lineId: string, count: number): void {
  save(
    items().map((item): BagItem => {
      if (item.lineId !== lineId || !Number.isInteger(count) || count < 1 || count > mostOf(item)) return item
      if (item.kind === 'booking') return { ...item, people: count }
      if (item.kind === 'event') return { ...item, places: count }
      if (item.kind === 'product') return { ...item, quantity: count }
      return item
    }),
  )
}

/** Takes a line out of the bag. */
export function removeFromBag(lineId: string): void {
  save(items().filter((item) => item.lineId !== lineId))
}

/**
 * W90b (W89a plan 3.1 step 8, backend log 18): what a paid order held is taken out of the bag, and the header's count
 * follows. Only ever called when an order is paid (lib/checkout/place-order.ts): a payment that failed, or one still
 * being confirmed, keeps the bag.
 *
 * W90b2 (item 15): only the lines the order held, by their ids. A line the checkout left out as unavailable stays, and
 * so does one added in another tab after the order was placed: the bag is read from this browser's storage again
 * first, so what is taken from is the bag as it is now, not as this page last knew it.
 */
export async function removePaid(lineIds: readonly string[]): Promise<void> {
  await bagStore.persist.rehydrate()
  const paid = new Set(lineIds)
  bagStore.setState({ items: items().filter((item) => !paid.has(item.lineId)), added: null })
}

/** The London days of the sessions in the bag (WQ116: one booking a day), but the line being changed. */
export function bookingDaysInBag(bag: readonly BagItem[], londonDay: (startsAt: string) => string | null, but: string | null = null): Set<string> {
  const days = new Set<string>()
  for (const item of bag) {
    if (item.kind !== 'booking' || item.lineId === but || !item.show.startsAt) continue
    const day = londonDay(item.show.startsAt)
    if (day) days.add(day)
  }
  return days
}

/**
 * What the Worker's bag quote is asked (`contracts/bag.ts`, mode `bag`): exactly what the bag holds, each line with
 * its own id, never a price. The account holder is counted as one of an event's places, as the order counts them.
 */
export function quoteInput(bag: readonly BagItem[]): BagQuoteInput {
  const bookings: NonNullable<BagQuoteInput['bookings']> = []
  const events: NonNullable<BagQuoteInput['events']> = []
  const products: NonNullable<BagQuoteInput['products']> = []
  const giftCards: NonNullable<BagQuoteInput['giftCards']> = []
  let membership: BagQuoteInput['membership'] = null
  let sessionPass: BagQuoteInput['sessionPass'] = null
  for (const item of bag) {
    if (item.kind === 'booking') bookings.push({ lineId: item.lineId, session: item.session, people: item.people, addOns: item.addOns })
    else if (item.kind === 'event') events.push({ lineId: item.lineId, event: item.event, places: item.places, accountHolderAttending: true })
    // WQ96: the bag assumes Standard UK Delivery, so a product that can be posted or picked up is asked for as posted
    // (the drawer's "Standard UK Delivery" row and its free-over line, as drawn). The Worker reads this only for such
    // a product: one that is collect-only stays unposted. The checkout's own choice is its brief's.
    else if (item.kind === 'product') products.push({ lineId: item.lineId, product: item.product, size: item.size, quantity: item.quantity, fulfillment: 'shipping' })
    else if (item.kind === 'gift_card') giftCards.push({ lineId: item.lineId, giftCard: item.giftCard, format: item.format, amount: item.amount, recipient: item.recipient })
    else if (item.kind === 'membership') membership = { membershipPlan: item.membershipPlan, billing: item.billing }
    else sessionPass = { sessionPass: item.sessionPass }
  }
  return { mode: 'bag', bookings, events, products, giftCards, membership, sessionPass }
}

/** W90a: the checkout's address, where the bag's Checkout goes (BagPanel follows it with the page transition). */
export const CHECKOUT_PAGE = '/checkout'

/**
 * W90a: the checkout's "Add a membership or pass" (MembershipOfferSection): the membership or pass chosen takes the place
 * of any in the bag, as `addToBag` does, but opens nothing (the customer is at the checkout, which quotes again);
 * null takes the one there out ("No Selection"). W90d3 (WQ181): the line is marked as chosen there (`fromOffer`), which
 * is what keeps the section on show for it; one added from its own page (`addToBag`) has no mark.
 */
export function chooseOffer(line: MembershipLine | SessionPassLine | null, show: BagShow | null): void {
  const others = items().filter((one) => one.kind !== 'membership' && one.kind !== 'session_pass')
  if (!line || !show) {
    save(others)
    return
  }
  const lineId = newLineId()
  const chosen: BagItem = 'membershipPlan' in line ? { lineId, show, kind: 'membership', ...line, fromOffer: true } : { lineId, show, kind: 'session_pass', ...line, fromOffer: true }
  save([...others, chosen])
}

/** W90d3 (WQ181): whether the bag's membership or pass was chosen in the checkout's own offer (`chooseOffer`). */
export const offerChosenIn = (bag: readonly BagItem[]): boolean => bag.some((item) => (item.kind === 'membership' || item.kind === 'session_pass') && item.fromOffer === true)
