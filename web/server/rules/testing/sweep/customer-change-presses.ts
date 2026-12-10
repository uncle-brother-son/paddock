import type { BookingAddOnsQuote, BookingChangePayAsk, BookingChangePayQuote, BookingChangePayment, BookingGuestQuote, BookingMoveQuote } from '@/contracts'
import { changePaySentOf } from '@/lib/account/change-pay'
import type { Db } from '@/server/db'
import { ID, laterPublicSession, memberCredit, mo, paidSeat, publicOnCard, publicPeakOnCard, sam, seedCorePass, tieredPrivatePrices } from '../replay/scenarios'
import { holdSwitch, pressSwitch } from './booking-presses'
import type { Scenario, ScenarioContext } from './run'
import { LOGIN, minutesLater, signedIn, type Who } from './website-flow-presses'

/*
 * W92lmn: a customer changes a booking they already have on the website, pressed as the website presses it: the change's
 * quote through its route, then the change through its own, signed in, with the figures the quote answered sent back by the
 * website's own code (lib/account/change-pay.ts, `changePaySentOf`). A payment for the browser is then paid, refused or
 * left as website-flow-presses.ts's are, and finished through the page's route, Stripe's notice or the 5-minute check.
 *
 * The live ORDER_SWITCH (worker.ts, LIVE_KINDS_ON) has no `website_flows`, so each quote and press has that kind beside it.
 * Every route is loaded when a scenario first presses it, and the seeds are made when one runs, never while this file
 * loads: worker.ts loads it, and the seed's ids load worker.ts.
 */

const ROUTES = {
  addons: {
    quote: () => import('@/app/api/v1/customer/bookings/[bookingId]/addons/quote/route'),
    press: () => import('@/app/api/v1/customer/bookings/[bookingId]/addons/route'),
  },
  guests: {
    quote: () => import('@/app/api/v1/customer/bookings/[bookingId]/guests/quote/route'),
    press: () => import('@/app/api/v1/customer/bookings/[bookingId]/guests/route'),
  },
  move: {
    quote: () => import('@/app/api/v1/customer/bookings/[bookingId]/move/quote/route'),
    press: () => import('@/app/api/v1/customer/bookings/[bookingId]/move/route'),
  },
} as const
type Change = keyof typeof ROUTES

/** `quoteOnline`: the change's quote; `pressOnline`: the change, under a key of its own. */
export const CUSTOMER_CHANGE_ACTIONS: ReadonlySet<string> = new Set(['quoteOnline', 'pressOnline'])

/** What the page gets back: the answer's data, or the refusal as it was sent. */
export async function changeOnTheWebsite(action: string, params: unknown): Promise<unknown> {
  const { as, change, bookingId, body } = params as { as: Who; change: Change; bookingId: string; body: Record<string, unknown> }
  const quoting = action === 'quoteOnline'
  const { POST } = await ROUTES[change][quoting ? 'quote' : 'press']()
  const putBack = holdSwitch(`${pressSwitch.live ?? ''},website_flows`)
  try {
    const response = await POST(
      new Request(`https://worker.test/api/v1/customer/bookings/${bookingId}/${change}${quoting ? '/quote' : ''}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${LOGIN[as]}`, ...(quoting ? {} : { 'idempotency-key': crypto.randomUUID() }) },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ bookingId }) }
    )
    const answer = (await response.json()) as { ok: true; data: unknown } | { ok: false; error: { code: string; message: string; details?: unknown } }
    return answer.ok ? answer.data : { refused: answer.error }
  } finally {
    putBack()
  }
}

// --- The presses, as the page makes them

const ON_A_CARD: BookingChangePayAsk = { storeCredit: null, giftCard: null }
interface Paying {
  pay?: BookingChangePayAsk
  way?: 'card' | 'saved_card'
}
/** The add-ons' Sanity ids, as the website sends them (the seed's have none). */
const TOWEL = 'addOn-towel'
const ROBE = 'addOn-robe'

/** Quoted, then pressed with the figures and the credits the quote showed. */
async function addsAddOns({ call }: ScenarioContext, as: Who, bookingId: string, addOns: Array<{ addOn: string; quantity: number }>, { pay = ON_A_CARD, way = 'card' }: Paying = {}): Promise<unknown> {
  const quote = (await call('quoteOnline', { as, change: 'addons', bookingId, body: { addOns, pay } })) as BookingAddOnsQuote
  return call('pressOnline', { as, change: 'addons', bookingId, body: { addOns, credits: quote.credits, pay: sent(quote, way) } })
}
async function addsAGuest({ call }: ScenarioContext, as: Who, bookingId: string, { pay = ON_A_CARD, way = 'card' }: Paying = {}): Promise<unknown> {
  const quote = (await call('quoteOnline', { as, change: 'guests', bookingId, body: { pay } })) as BookingGuestQuote
  return call('pressOnline', { as, change: 'guests', bookingId, body: { name: 'Bea Guest', email: 'bea@example.com', over18: true, pay: sent(quote, way) } })
}
/** With what the quote showed besides the price: the store credit back, and what becomes of their session credit. */
async function movesTo({ call }: ScenarioContext, as: Who, bookingId: string, session: string, { pay = ON_A_CARD, way = 'card' }: Paying = {}): Promise<unknown> {
  const quote = (await call('quoteOnline', { as, change: 'move', bookingId, body: { session, pay } })) as BookingMoveQuote
  return call('pressOnline', { as, change: 'move', bookingId, body: { session, storeCreditBack: quote.storeCreditBack, credit: quote.credit, pay: sent(quote, way) } })
}
const sent = (quote: { pay: BookingChangePayQuote }, way: 'card' | 'saved_card') => changePaySentOf(quote.pay, way)

/** The payment a press answered for the browser to confirm. */
export function paymentFor(answer: unknown): BookingChangePayment {
  const payment = (answer as { payment?: BookingChangePayment | null }).payment
  if (!payment) throw new Error(`The press answered no payment: ${JSON.stringify(answer)}`)
  return payment
}

// --- The scenarios

/** The seed signed in, with the two add-ons on the website. Made when a scenario runs (the note above). */
const onTheWebsite =
  (more?: (db: Db) => Promise<unknown>): Scenario['seed'] =>
  (db, stripe) =>
    signedIn(async (signed) => {
      await signed.query('UPDATE addons SET sanity_addon_id = $1::text WHERE id = $2::uuid', [TOWEL, ID.addon])
      await signed.query('UPDATE addons SET sanity_addon_id = $1::text WHERE id = $2::uuid', [ROBE, ID.robe])
      await more?.(signed)
    })(db, stripe)

const bookedBy = async ({ call }: ScenarioContext, order: Record<string, unknown>) => ((await call('createOrder', order)) as { bookingId: string }).bookingId
const samsTwoSeats = (context: ScenarioContext) => bookedBy(context, { customerId: ID.customer, ...publicOnCard })
const mosCreditSeat = (context: ScenarioContext) => bookedBy(context, { customerId: ID.member, booking: { ...paidSeat([mo]), ...memberCredit }, payment: {} })
const samAndAlexPrivately = (context: ScenarioContext) =>
  bookedBy(context, { customerId: ID.customer, booking: { ...paidSeat([sam, { name: 'Alex Guest', email: 'alex@example.com' }]), sessionId: ID.privateSession }, payment: { method: 'card' } })

export const W92L_SCENARIOS: readonly Scenario[] = [
  {
    // Two towels and a robe, £20 on a card typed in: their own online order, and its confirmation owed once it is paid.
    name: 'w92l-add-ons-on-a-card',
    seed: onTheWebsite(),
    async run(context) {
      const { call, stripe } = context
      const payment = paymentFor(await addsAddOns(context, 'sam', await samsTwoSeats(context), [{ addOn: TOWEL, quantity: 2 }, { addOn: ROBE, quantity: 1 }]))
      stripe.confirmCardPayment(payment.paymentIntentId)
      await call('finishBookingPayment', { as: 'sam', pendingId: payment.pendingId })
      await call('finishBookingPayment', { as: 'sam', pendingId: payment.pendingId })
    },
  },
  {
    // Nothing left for a card: £5 of store credit and £10 on a gift card. Made in the press, and nothing asked of Stripe.
    name: 'w92l-add-ons-on-store-credit-and-a-gift-card',
    seed: onTheWebsite(),
    async run(context) {
      await addsAddOns(context, 'sam', await samsTwoSeats(context), [{ addOn: TOWEL, quantity: 3 }], { pay: { storeCredit: '5.00', giftCard: 'seedcard' } })
    },
  },
  {
    // A Herd member's two add-on credits: nothing to pay, no order, no confirmation.
    name: 'w92l-add-ons-on-add-on-credits',
    seed: onTheWebsite(),
    async run(context) {
      await addsAddOns(context, 'mo', await mosCreditSeat(context), [{ addOn: TOWEL, quantity: 2 }])
    },
  },
  {
    // Two towels on credits, and a robe at the member's £8: £3 of store credit, £5 on a card. Declined: the credits, the
    // money and the booking as they were. Pressed again and paid: each spent once.
    name: 'w92l-add-ons-credits-store-credit-and-a-card-declined-then-paid',
    seed: onTheWebsite((db) => db.query('UPDATE customers SET store_credit_balance = 3 WHERE id = $1', [ID.member])),
    async run(context) {
      const { call, stripe } = context
      const bookingId = await mosCreditSeat(context)
      const adds = () => addsAddOns(context, 'mo', bookingId, [{ addOn: TOWEL, quantity: 2 }, { addOn: ROBE, quantity: 1 }], { pay: { storeCredit: '3.00', giftCard: null } })
      const first = paymentFor(await adds())
      stripe.declineCardPayment(first.paymentIntentId)
      await call('finishBookingPayment', { as: 'mo', pendingId: first.pendingId })
      const second = paymentFor(await adds())
      stripe.confirmCardPayment(second.paymentIntentId)
      await call('finishBookingPayment', { as: 'mo', pendingId: second.pendingId })
    },
  },
  {
    // A guest in a public session, £5 of it store credit, and the page never comes back: Stripe's notice adds them, and
    // owes the confirmation and their waiver link, once, however many times anyone asks after.
    name: 'w92l-guest-paid-the-notice-then-the-page',
    seed: onTheWebsite(),
    async run(context) {
      const { call, stripe } = context
      const payment = paymentFor(await addsAGuest(context, 'sam', await samsTwoSeats(context), { pay: { storeCredit: '5.00', giftCard: null } }))
      stripe.confirmCardPayment(payment.paymentIntentId, { wallet: 'apple_pay' })
      await call('stripeNotice', { paymentIntentId: payment.paymentIntentId, eventId: 'evt_w92l_guest' })
      await call('finishBookingPayment', { as: 'sam', pendingId: payment.pendingId })
    },
  },
  {
    // A private hire for two becomes three: the next price, £50 more, on the saved card. A fourth then costs nothing.
    name: 'w92l-guest-private-hire-the-next-price-then-inside-it',
    seed: onTheWebsite((db) => tieredPrivatePrices(db)),
    async run(context) {
      const { call, stripe } = context
      const bookingId = await samAndAlexPrivately(context)
      const payment = paymentFor(await addsAGuest(context, 'sam', bookingId, { way: 'saved_card' }))
      stripe.confirmCardPayment(payment.paymentIntentId)
      await call('finishBookingPayment', { as: 'sam', pendingId: payment.pendingId })
      await addsAGuest(context, 'sam', bookingId)
    },
  },
  {
    // The tab closed with a guest's place held: the 5-minute check cancels the payment and gives the place back. No email.
    name: 'w92l-guest-abandoned-the-check-undoes-it',
    seed: onTheWebsite(),
    async run(context) {
      const { call } = context
      paymentFor(await addsAGuest(context, 'sam', await samsTwoSeats(context)))
      minutesLater(20)
      await call('fiveMinuteCheck', {})
    },
  },
]

const samsTwoPeakSeats = (context: ScenarioContext) => bookedBy(context, { customerId: ID.customer, ...publicPeakOnCard })
const samsPassSeat = (context: ScenarioContext) =>
  bookedBy(context, { customerId: ID.customer, booking: { ...paidSeat([sam]), redemptionSource: 'session_pass_credit', sessionPassId: ID.ownedCorePass }, payment: {} })

/** The sessions: Core on 12 Nov (£20 a seat), Peak on 14 Nov (£25.50), and a later Core one on 20 Nov. */
export const W92M_SCENARIOS: readonly Scenario[] = [
  {
    // Two £20 seats to the Peak session: £5 of store credit and £6 on a card typed in, paid; the page asks twice. Everyone
    // with an email is owed the new time, once.
    name: 'w92m-move-dearer-store-credit-and-a-card',
    seed: onTheWebsite(),
    async run(context) {
      const { call, stripe } = context
      const payment = paymentFor(await movesTo(context, 'sam', await samsTwoSeats(context), ID.peakSession, { pay: { storeCredit: '5.00', giftCard: null } }))
      stripe.confirmCardPayment(payment.paymentIntentId)
      await call('finishBookingPayment', { as: 'sam', pendingId: payment.pendingId })
      await call('finishBookingPayment', { as: 'sam', pendingId: payment.pendingId })
    },
  },
  {
    // A credit that can't cover a Peak session goes back to the member, and the place is paid for at their own price, on
    // the saved card. The page never comes back: Stripe's notice makes the move, and the page then finds it made.
    name: 'w92m-move-the-credit-given-back-the-notice-then-the-page',
    seed: onTheWebsite(),
    async run(context) {
      const { call, stripe } = context
      const payment = paymentFor(await movesTo(context, 'mo', await mosCreditSeat(context), ID.peakSession, { way: 'saved_card' }))
      stripe.confirmCardPayment(payment.paymentIntentId)
      await call('stripeNotice', { paymentIntentId: payment.paymentIntentId, eventId: 'evt_w92m_credit' })
      await call('finishBookingPayment', { as: 'mo', pendingId: payment.pendingId })
    },
  },
  {
    // A pass that covers Core and not Peak. Declined: its session still used, on the old session. Pressed again and paid:
    // given back, once.
    name: 'w92m-move-the-pass-given-back-declined-then-paid',
    seed: onTheWebsite((db) => seedCorePass(db)),
    async run(context) {
      const { call, stripe } = context
      const bookingId = await samsPassSeat(context)
      const first = paymentFor(await movesTo(context, 'sam', bookingId, ID.peakSession))
      stripe.declineCardPayment(first.paymentIntentId)
      await call('finishBookingPayment', { as: 'sam', pendingId: first.pendingId })
      const second = paymentFor(await movesTo(context, 'sam', bookingId, ID.peakSession))
      stripe.confirmCardPayment(second.paymentIntentId)
      await call('finishBookingPayment', { as: 'sam', pendingId: second.pendingId })
    },
  },
  {
    // £5 of store credit, £3 left on a gift card and £3 on a card, and the tab closed with the new places held: the
    // 5-minute check cancels the payment and puts the money and the booking back. No email.
    name: 'w92m-move-abandoned-the-check-undoes-it',
    seed: onTheWebsite((db) => db.query('UPDATE gift_cards SET remaining_balance = 3 WHERE id = $1', [ID.giftCard])),
    async run(context) {
      const { call } = context
      paymentFor(await movesTo(context, 'sam', await samsTwoSeats(context), ID.peakSession, { pay: { storeCredit: '5.00', giftCard: 'seedcard' } }))
      minutesLater(20)
      await call('fiveMinuteCheck', {})
    },
  },
  {
    // Nothing left for a card: £5 of store credit and £6 on a gift card, moved in the press with no order (Wayne's Q36).
    // The club then cancels: the £40 the card paid goes back to it, and the rest to store credit.
    name: 'w92m-move-on-store-credit-and-a-gift-card-then-the-club-cancels',
    seed: onTheWebsite(),
    async run(context) {
      const bookingId = await samsTwoSeats(context)
      await movesTo(context, 'sam', bookingId, ID.peakSession, { pay: { storeCredit: '5.00', giftCard: 'seedcard' } })
      await context.call('refundBooking', { bookingId, refundMethod: 'card' })
    },
  },
  {
    // Two Peak seats to a Core session: £11 to their store credit, never to the card that paid (L-A5).
    name: 'w92m-move-cheaper-to-store-credit',
    seed: onTheWebsite((db) => laterPublicSession(db)),
    async run(context) {
      await movesTo(context, 'sam', await samsTwoPeakSeats(context), ID.laterPublicSession)
    },
  },
  {
    // The credit covers the later Core session too: nothing to pay, and it goes with the booking.
    name: 'w92m-move-the-credit-kept',
    seed: onTheWebsite((db) => laterPublicSession(db)),
    async run(context) {
      await movesTo(context, 'mo', await mosCreditSeat(context), ID.laterPublicSession)
    },
  },
]
