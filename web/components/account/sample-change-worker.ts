import { fakeStripe, type FakeStripe, type FakeStripeScript } from '@/components/checkout/sample-payment'
import type { BookingAddOnChoice, BookingAddOnsQuote, BookingChangeOutput, BookingGuestQuote, BookingMoveInput, BookingMoveQuote } from '@/contracts/booking-changes'
import type { BookingChangePayAsk, BookingChangePayInput, BookingChangePayQuote, FinishBookingPaymentOutput } from '@/contracts/booking-payments'
import type { CustomerBookingDetail } from '@/contracts/customer-account'
import type { AccountAsks } from '@/lib/account/api'
import type { ChangePayClock } from '@/lib/account/change-pay'
import type { AccountWrite, AccountWrites } from '@/lib/account/writes'
import type { PaymentSeam } from '@/lib/checkout/payment-seam'

import { UPCOMING_BOOKING } from './sample-bookings'
import {
  ADD_ONS_QUOTE,
  ADD_ONS_QUOTE_CREDIT,
  ADD_ONS_QUOTE_NOTHING,
  AFTER_ADD_ONS,
  CHANGE_AMOUNT_CHANGED,
  GUEST_QUOTE,
  MOVE_CREDIT_CHANGED,
  MOVE_QUOTE,
  MOVE_QUOTE_SAME,
  MOVE_REFUND_CHANGED,
  SETTLE_QUOTE,
  whilePaymentOpen,
} from './sample-booking-changes'
import { CHANGE_PAID, CHANGE_PAY_QUOTES, CHANGE_PAYMENT } from './sample-change-pay'
import { BOOKING_PAID_FOR, BOOKING_TO_PAY } from './sample-dashboard'
import { NO_WRITES } from './sample-writes'

// W92lmn: the Worker and Stripe as the stories of a booking's own changes fake them (Add add-ons, Add Guest, Move, Pay now),
// with a note of what they were asked. Nothing here reaches either. It answers as the real one does: a quote for what is asked; a
// press only for the figures it would quote now (R7); the same press again with what it did the first time, and never a
// second change; the booking's read as the change leaves it. The page under test is the real one.

const done = <Answer>(answer: Answer): AccountWrite<Answer> => ({ kind: 'done', answer })
const NO_ANSWER = { kind: 'no_answer' } as const
type Refused = Extract<AccountWrite<never>, { kind: 'refused' }>

/** What a story says its Worker and Stripe do; each is as things stand unless said. */
export type ChangeScript = {
  /** The booking as its page reads it first (Figma's upcoming one)... */
  booking?: CustomerBookingDetail
  /** ...once the change is made (the booking after Figma's £15 of add-ons)... */
  after?: CustomerBookingDetail
  /** ...and once the Worker has refused a quote or a press (a session now full, a cut-off passed). */
  afterRefusal?: CustomerBookingDetail
  /** W92n: the Dashboard can't be read again, after its first read. */
  dashboardFails?: boolean
  /** The customer is a Herd member with an add-on credit to use. */
  member?: boolean
  /** What one more person on the booking costs, and how it can be paid. */
  guest?: BookingGuestQuote
  /** W92m: what moving to a session comes to, by its id, each time it is asked (the last again): Figma's dearer one and one at the same price, unless said. */
  moves?: Readonly<Record<string, readonly BookingMoveQuote[]>>
  /** What the quotes answer first, in order (`'now'`: as things stand). */
  quote?: readonly (Refused | typeof NO_ANSWER | { kind: 'signed_out' } | 'now')[]
  /** What the presses answer first, in order. `'lost'`: the change was made and the answer never came. */
  press?: readonly (Refused | 'lost')[]
  /** How the payment ended, in order (the last again): paid, unless said. */
  finish?: readonly FinishBookingPaymentOutput[]
  stripe?: FakeStripeScript
  /** The quote of this turn (1 the first), the press, or how the payment ended, waits until the story lets it go (`story.letGo`). */
  hold?: number | 'press' | 'finish'
}

type World = {
  booking: CustomerBookingDetail
  /** Each quote asked, in order: the add-ons chosen (none for any other change), the session moved to, and how it would be paid. */
  quotes: { login: string; bookingId: string; addOns: BookingAddOnChoice[] | null; session?: string; pay: BookingChangePayAsk }[]
  /** Each press sent, in order, under its key, whole as it was sent. */
  presses: { key: string; bookingId: string; sent: unknown }[]
  /** The changes made, by their press key. */
  made: Map<string, BookingChangeOutput>
  /** The payments whose end was asked. */
  finishes: string[]
  /** How many times the booking was read, or the Dashboard. */
  reads: number
  stripe: FakeStripe
  letGo: () => void
}

const fresh = (): World => ({ booking: UPCOMING_BOOKING, quotes: [], presses: [], made: new Map(), finishes: [], reads: 0, stripe: fakeStripe(), letGo: () => {} })

/** The story's world as it stands: made afresh before each story (`changeWorld`). */
export const story: World = fresh()
let script: ChangeScript = {}
let gate: Promise<void> = Promise.resolve()
let time = 0

/** Before a story (`beforeEach`): its Worker and Stripe as it says. */
export const changeWorld =
  (says: ChangeScript = {}) =>
  (): void => {
    script = says
    time = 0
    Object.assign(story, fresh(), { booking: says.booking ?? UPCOMING_BOOKING, stripe: fakeStripe(says.stripe) })
    gate = new Promise((resolve) => {
      story.letGo = resolve
    })
  }

// ---------------------------------------------------------------------------------------------------------------------
// What things cost

/** What £15 comes to for the store credit and the gift card chosen (sample-change-pay.ts). */
const fifteenPounds = (ask: BookingChangePayAsk): BookingChangePayQuote => {
  if (ask.giftCard !== null) return ask.storeCredit === null ? CHANGE_PAY_QUOTES.giftCard : CHANGE_PAY_QUOTES.bothCover
  return ask.storeCredit === null ? CHANGE_PAY_QUOTES.addOns : CHANGE_PAY_QUOTES.storeCredit
}

/** An amount a card alone pays, with £12 of store credit offered. */
const ofAmount = (amountDue: string): BookingChangePayQuote => ({ ...CHANGE_PAY_QUOTES.addOns, amountDue, storeCredit: { available: '12.00', used: '0.00', most: amountDue }, toPay: amountDue })

/** Figma's £5 move with store credit ticked, which pays all of it. */
const FIVE_ON_STORE_CREDIT: BookingChangePayQuote = { ...ofAmount('5.00'), storeCredit: { available: '12.00', used: '5.00', most: '5.00' }, toPay: '0.00', cardNeeded: false }

/** The same choice paid for another way: £15 has store credit and gift card figures of its own, and £5 its store credit's. */
const paidBy = (pay: BookingChangePayQuote, ask: BookingChangePayAsk): BookingChangePayQuote =>
  pay.amountDue === '15.00' ? fifteenPounds(ask) : pay.amountDue === '5.00' && ask.storeCredit !== null ? FIVE_ON_STORE_CREDIT : pay

const [TOWEL, SMOOTHIES] = ADD_ONS_QUOTE.addOns as [BookingAddOnsQuote['addOns'][number], BookingAddOnsQuote['addOns'][number]]
const ONE_SMOOTHIE = { ...SMOOTHIES, quantity: 1, price: '6.00' }

/** What each choice the stories make comes to, by its words ("towel-one 1, smoothie-knoll 2": Figma's £15). */
const QUOTES: Readonly<Record<string, BookingAddOnsQuote>> = {
  'towel-one 1': { ...ADD_ONS_QUOTE, addOns: [TOWEL], pay: ofAmount('3.00') },
  'smoothie-knoll 1': { ...ADD_ONS_QUOTE, addOns: [ONE_SMOOTHIE], pay: ofAmount('6.00') },
  'towel-one 1, smoothie-knoll 1': { ...ADD_ONS_QUOTE, addOns: [TOWEL, ONE_SMOOTHIE], pay: ofAmount('9.00') },
  'towel-one 1, smoothie-knoll 2': ADD_ONS_QUOTE,
}
/** The same for a Herd member: the towel on their add-on credit, the smoothies at the member's price. */
const MEMBER_QUOTES: typeof QUOTES = { ...QUOTES, 'towel-one 1': ADD_ONS_QUOTE_NOTHING, 'towel-one 1, smoothie-knoll 2': ADD_ONS_QUOTE_CREDIT }

/** Any number of towels, at £3 each (the stepper's story takes them as far as they go). */
const towels = (quantity: number): BookingAddOnsQuote => ({ ...ADD_ONS_QUOTE, addOns: [{ ...TOWEL, quantity, price: `${quantity * 3}.00` }], pay: ofAmount(`${quantity * 3}.00`) })

const addOnsQuote = (chosen: readonly BookingAddOnChoice[]): BookingAddOnsQuote => {
  const words = chosen.map((one) => `${one.addOn} ${one.quantity}`).join(', ')
  const quote = (script.member ? MEMBER_QUOTES : QUOTES)[words]
  if (quote) return quote
  const [only, ...others] = chosen
  if (only?.addOn === TOWEL.addOn && others.length === 0) return towels(only.quantity)
  throw new Error(`The stories have no price for "${words}".`)
}
const guestQuote = (): BookingGuestQuote => script.guest ?? GUEST_QUOTE

const MOVES: NonNullable<ChangeScript['moves']> = { [MOVE_QUOTE.to.session]: [MOVE_QUOTE], [MOVE_QUOTE_SAME.to.session]: [MOVE_QUOTE_SAME] }

/** What moving to a session comes to, as last asked. */
const moveQuote = (session: string): BookingMoveQuote => {
  const answers = script.moves?.[session] ?? MOVES[session] ?? []
  const turn = story.quotes.filter((asked) => asked.session === session).length
  const quote = answers[Math.min(turn, answers.length) - 1]
  if (!quote) throw new Error(`The stories have no move to "${session}".`)
  return quote
}

/** What a move's press sends of its quote beside how it is paid, held to what it would be told now (the Worker's own order). */
const moveChanged = (sent: BookingMoveInput): Refused | null => {
  const now = moveQuote(sent.session)
  if (JSON.stringify(sent.credit) !== JSON.stringify(now.credit)) return MOVE_CREDIT_CHANGED
  return sent.storeCreditBack === now.storeCreditBack ? null : MOVE_REFUND_CHANGED
}

// ---------------------------------------------------------------------------------------------------------------------
// The Worker's answers

/** What was refused or changed meanwhile is in the booking's next read. */
const refusedWith = (refusal: Refused): Refused => {
  story.booking = script.afterRefusal ?? story.booking
  return refusal
}

async function quoted<Quote>(asked: World['quotes'][number], now: () => Quote): Promise<AccountWrite<Quote>> {
  story.quotes.push(asked)
  const turn = story.quotes.length
  if (script.hold === turn) await gate
  const said = script.quote?.[turn - 1] ?? 'now'
  if (said === 'now') return done(now())
  return said.kind === 'refused' ? refusedWith(said) : said
}

async function pressed(key: string, bookingId: string, sent: { pay: BookingChangePayInput }, quote: BookingChangePayQuote, changed: Refused | null = null): Promise<AccountWrite<BookingChangeOutput>> {
  story.presses.push({ key, bookingId, sent })
  if (script.hold === 'press') await gate
  const before = story.made.get(key)
  if (before) return done(before)
  const said = script.press?.[story.presses.length - 1]
  if (said !== undefined && said !== 'lost') return refusedWith(said)
  if (changed) return changed
  const now = paidBy(quote, { storeCredit: sent.pay.storeCredit, giftCard: sent.pay.giftCard?.code ?? null })
  if (sent.pay.confirmed.amountDue !== now.amountDue || sent.pay.confirmed.toPay !== now.toPay) return CHANGE_AMOUNT_CHANGED
  const answer: BookingChangeOutput = { bookingId, payment: now.cardNeeded ? { ...CHANGE_PAYMENT, amount: now.toPay, savedCard: sent.pay.payWith === 'saved_card' } : null }
  story.made.set(key, answer)
  // With no card to wait for, the change is made; with one, the booking is held as it is until its payment ends.
  story.booking = answer.payment ? whilePaymentOpen(story.booking) : (script.after ?? AFTER_ADD_ONS)
  return said === 'lost' ? NO_ANSWER : done(answer)
}

/** The page's calls, each the story's Worker (the page under test keeps the same calls for its life). */
export const CHANGE_WRITES: AccountWrites = {
  ...NO_WRITES,
  bookingAddOnsQuote: (login, bookingId, input) => quoted({ login, bookingId, addOns: input.addOns, pay: input.pay }, () => {
    const quote = addOnsQuote(input.addOns)
    return { ...quote, pay: paidBy(quote.pay, input.pay) }
  }),
  bookingAddOns: async (_login, key, bookingId, input) => pressed(key, bookingId, input, addOnsQuote(input.addOns).pay),
  bookingGuestQuote: (login, bookingId, input) => quoted({ login, bookingId, addOns: null, pay: input.pay }, () => ({ ...guestQuote(), pay: paidBy(guestQuote().pay, input.pay) })),
  bookingGuest: async (_login, key, bookingId, input) => pressed(key, bookingId, input, guestQuote().pay),
  bookingMoveQuote: (login, bookingId, input) => quoted({ login, bookingId, addOns: null, session: input.session, pay: input.pay }, () => {
    const quote = moveQuote(input.session)
    return { ...quote, pay: paidBy(quote.pay, input.pay) }
  }),
  bookingMove: async (_login, key, bookingId, input) => pressed(key, bookingId, input, moveQuote(input.session).pay, moveChanged(input)),
  bookingSettleQuote: (login, bookingId, input) => quoted({ login, bookingId, addOns: null, pay: input.pay }, () => ({ ...SETTLE_QUOTE, pay: paidBy(SETTLE_QUOTE.pay, input.pay) })),
  bookingSettle: async (_login, key, bookingId, input) => pressed(key, bookingId, input, SETTLE_QUOTE.pay),
  bookingPaymentFinish: async (_login, pendingId) => {
    story.finishes.push(pendingId)
    if (script.hold === 'finish') await gate
    const ends = script.finish ?? [CHANGE_PAID]
    const end = ends[Math.min(story.finishes.length, ends.length) - 1] ?? CHANGE_PAID
    if (end.status === 'paid') story.booking = script.after ?? AFTER_ADD_ONS
    // Not paid: the change is undone, so the booking is as it was.
    if (end.status === 'not_paid') story.booking = script.booking ?? UPCOMING_BOOKING
    return done(end)
  },
}

export const READ_BOOKING: AccountAsks['booking'] = async () => {
  story.reads += 1
  return { kind: 'answer', answer: story.booking }
}

/** W92n: the Dashboard over the same booking: an item of its own while it waits to be paid for, only the next visit from the press that pays for it on. */
export const READ_DASHBOARD: AccountAsks['dashboard'] = async () => {
  story.reads += 1
  if (script.dashboardFails && story.reads > 1) return { kind: 'fault' }
  return { kind: 'answer', answer: story.booking.tag === 'payment_needed' ? BOOKING_TO_PAY : BOOKING_PAID_FOR }
}

/** Stripe as the step is given it: the story's own fake, whichever story is on. */
export const CHANGE_SEAM: PaymentSeam = {
  ready: () => story.stripe.ready(),
  mountCardField: (field, container, options) => story.stripe.mountCardField(field, container, options),
  confirmCard: (payment, billing) => story.stripe.confirmCard(payment, billing),
  confirmSavedCard: (payment) => story.stripe.confirmSavedCard(payment),
  mountWallet: (container, options) => story.stripe.mountWallet(container, options),
}

/** A wait takes no time, and moves the story's clock on by what was waited. */
export const CHANGE_CLOCK: ChangePayClock = {
  now: () => time,
  wait: async (ms) => {
    time += ms
  },
}

export const CHANGE_TOKEN = async (): Promise<string> => 'story-login'
