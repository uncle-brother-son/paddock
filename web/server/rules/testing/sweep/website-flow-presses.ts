import Stripe from 'stripe'
import { vi } from 'vitest'
import type { Db } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import type { FakeStripe } from '@/server/stripe/fake'
import { bea, ID, lapsedSeat, memberCredit, mo, paidSeat, publicOnCard, sam, seed, seedCorePass, timetableMade } from '../replay/scenarios'
import type { Scenario, ScenarioContext } from './run'

/*
 * W92k: a customer pays in the browser for a change to a booking they already have (Settle, Move, Add Guest), a scenario
 * for each way it ends. Every press is made as the website will make it:
 *
 * - the change itself by its rule, the customer as the actor, as its route calls it (each change through its own route:
 *   customer-change-presses.ts, W92lmn);
 * - the finish through its own route, signed in as the customer;
 * - Stripe's notice through the webhook's own route, signed;
 * - the 5-minute check by reconcile, as the schedule runs it.
 *
 * The live ORDER_SWITCH (worker.ts, LIVE_KINDS_ON) has no `website_flows`, so each change is pressed with that kind beside
 * it, and everything after it without: a payment in hand is finished with the kind off.
 *
 * Each route and rule is loaded when a scenario first presses it, so a test that only sets up through the Worker's side
 * loads none of them. The file that sweeps these mocks the sign-in (sweep-website-flows.test.ts: the token is the login's id).
 */

export type Who = 'sam' | 'mo'
export const LOGIN: Readonly<Record<Who, string>> = { sam: '33000000-0000-4000-8000-00000000e301', mo: '33000000-0000-4000-8000-00000000e302' }
/** Asked when a press or a scenario runs, never while this file loads: worker.ts loads it, and the seed's ids load worker.ts. */
const recordOf = (who: Who): string => (who === 'sam' ? ID.customer : ID.member)
const WEBHOOK_SECRET = 'whsec_w92k_sweep'

/** The answer a page gets to a refused press: its code, its words and its details, as the route would send them. */
const refusal = (err: ApiError) => ({ refused: { code: err.code, message: err.message, details: err.details } })

/** The customer's press on their booking, as its route makes it. */
async function pressTheChange(db: Db, stripe: FakeStripe, action: string, params: Record<string, unknown>): Promise<unknown> {
  const { as, bookingId, payWith, switchedOff, ...input } = params as { as: Who; bookingId: string; payWith?: 'card' | 'saved_card'; switchedOff?: boolean } & Record<string, unknown>
  const options = {
    actor: { type: 'customer' as const, id: recordOf(as) },
    requestId: crypto.randomUUID(),
    switchValue: switchedOff ? process.env.ORDER_SWITCH : `${process.env.ORDER_SWITCH},website_flows`,
    stripe: () => stripe,
    ...(payWith ? { payWith } : {}),
  }
  try {
    if (action === 'websiteSettle') return await (await import('@/server/rules/bookings/settle')).settleBooking(db, bookingId, input, options)
    if (action === 'websiteMove') return await (await import('@/server/rules/bookings/move')).moveBooking(db, bookingId, input as never, { ...options, canIssueRefunds: false })
    return await (await import('@/server/rules/bookings/add-guest')).addGuestToBooking(db, bookingId, input, { ...options, canManagePricing: false })
  } catch (err) {
    if (err instanceof ApiError) return refusal(err)
    throw err
  }
}

/** POST /api/v1/customer/booking-payments/:pendingId/finish, signed in. */
async function pressTheFinish({ as, pendingId }: { as: Who; pendingId: string }): Promise<unknown> {
  const { POST } = await import('@/app/api/v1/customer/booking-payments/[pendingId]/finish/route')
  const response = await POST(
    new Request(`https://worker.test/api/v1/customer/booking-payments/${pendingId}/finish`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${LOGIN[as]}` },
      body: JSON.stringify({}),
    }),
    { params: Promise.resolve({ pendingId }) }
  )
  const body = (await response.json()) as { ok: true; data: unknown } | { ok: false; error: { code: string; message: string; details?: unknown } }
  return body.ok ? body.data : { refused: body.error }
}

/** Stripe's `payment_intent.succeeded` for a payment. */
const postTheNotice = async (stripe: FakeStripe, { paymentIntentId, eventId }: { paymentIntentId: string; eventId: string }): Promise<unknown> =>
  postToTheWebhook({ id: eventId, object: 'event', type: 'payment_intent.succeeded', livemode: false, data: { object: await stripe.paymentIntents.retrieve(paymentIntentId) } })

/** An event of Stripe's, posted to the webhook signed with its secret. */
export async function postToTheWebhook(event: object): Promise<unknown> {
  const { POST } = await import('@/app/api/stripe/webhook/route')
  const { NextRequest } = await import('next/server')
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_w92k_sweep')
  vi.stubEnv('STRIPE_WEBHOOK_SECRET', WEBHOOK_SECRET)
  const payload = JSON.stringify(event)
  const signature = new Stripe('sk_test_w92k_sweep').webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET })
  const response = await POST(new NextRequest('https://worker.test/api/stripe/webhook', { method: 'POST', body: payload, headers: { 'stripe-signature': signature } }))
  return { status: response.status, body: await response.json() }
}

export const WEBSITE_FLOW_ACTIONS: ReadonlySet<string> = new Set(['websiteSettle', 'websiteMove', 'websiteAddGuest', 'finishBookingPayment', 'stripeNotice', 'fiveMinuteCheck'])

/** How the all-Worker side (worker.ts) presses each of them. */
export async function pressOnTheWebsite(db: Db, stripe: FakeStripe, action: string, params: unknown): Promise<unknown> {
  if (action === 'finishBookingPayment') return pressTheFinish(params as { as: Who; pendingId: string })
  if (action === 'stripeNotice') return postTheNotice(stripe, params as { paymentIntentId: string; eventId: string })
  if (action === 'fiveMinuteCheck') {
    const { reconcile } = await import('@/server/rules/orders/reconcile')
    return reconcile(db, stripe, { actor: { type: 'system', id: null }, requestId: crypto.randomUUID(), maxItems: 50, budgetMs: 60_000, orderSwitch: process.env.ORDER_SWITCH ?? null })
  }
  return pressTheChange(db, stripe, action, params as Record<string, unknown>)
}

// --- The scenarios

interface Held {
  pendingId: string
  paymentIntentId: string
}
/** The payment a press answered for the browser to confirm. */
function held(answer: unknown): Held {
  const payment = (answer as { websitePayment?: Held }).websitePayment
  if (!payment) throw new Error(`The press answered no payment: ${JSON.stringify(answer)}`)
  return payment
}
export const minutesLater = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60_000)

/**
 * The seed, with Sam's and Mo's website logins and the timetable made, so a customer has sessions to move to (W92lmn).
 * `auth.users` is Supabase's own: the replay's truncate leaves it.
 */
export const signedIn =
  (more?: (db: Db) => Promise<unknown>): Scenario['seed'] =>
  async (db, stripe) => {
    await seed(db, stripe)
    await db.query('RESET ROLE')
    for (const login of Object.values(LOGIN)) await db.query('INSERT INTO auth.users (id) VALUES ($1::uuid) ON CONFLICT DO NOTHING', [login])
    await db.query('SET ROLE paddock_worker')
    for (const who of ['sam', 'mo'] as const) await db.query('UPDATE customers SET auth_user_id = $1::uuid WHERE id = $2::uuid', [LOGIN[who], recordOf(who)])
    await timetableMade(db)
    await more?.(db)
  }
const moWithTenPounds = signedIn((db) => db.query('UPDATE customers SET store_credit_balance = 10 WHERE id = $1', [ID.member]))

/** Mo's lapsed £20 seat: £5 of store credit, £15 in the browser. */
const settlesInTheBrowser = { as: 'mo', payment: { method: 'website', storeCredit: { amount: 5 } }, figures: { amountDue: 20, toCollect: 15 } }
async function settling({ call, db }: ScenarioContext): Promise<{ bookingId: string } & Held> {
  const bookingId = await lapsedSeat(call, db)
  return { bookingId, ...held(await call('websiteSettle', { bookingId, ...settlesInTheBrowser })) }
}
const samsTwoSeats = async ({ call }: ScenarioContext) => ((await call('createOrder', { customerId: ID.customer, ...publicOnCard })) as { bookingId: string }).bookingId
/** Sam's two £20 seats to the £25.50 Peak session: £5 of store credit, £6 in the browser. */
const movesInTheBrowser = (bookingId: string) => ({ as: 'sam', bookingId, newSessionId: ID.peakSession, confirmed: true, payment: { method: 'website', storeCredit: { amount: 5 } }, figures: { amountDue: 11, toCollect: 6 } })

export const W92K_SCENARIOS: readonly Scenario[] = [
  {
    // Paid, and finished twice: the page first, then Stripe's notice, then the page again (a reload).
    name: 'w92k-settle-paid-the-page-then-the-notice',
    seed: moWithTenPounds,
    async run(context) {
      const { call, stripe } = context
      const flow = await settling(context)
      stripe.confirmCardPayment(flow.paymentIntentId, { wallet: 'apple_pay' })
      await call('finishBookingPayment', { as: 'mo', pendingId: flow.pendingId })
      await call('stripeNotice', { paymentIntentId: flow.paymentIntentId, eventId: 'evt_w92k_settle' })
      await call('finishBookingPayment', { as: 'mo', pendingId: flow.pendingId })
      minutesLater(20)
      await call('fiveMinuteCheck', {})
    },
  },
  {
    // Paid, and the page never comes back: Stripe's notice makes the change, then the page finds it made.
    name: 'w92k-move-paid-the-notice-then-the-page',
    seed: signedIn(),
    async run(context) {
      const { call, stripe } = context
      const bookingId = await samsTwoSeats(context)
      const flow = held(await call('websiteMove', movesInTheBrowser(bookingId)))
      stripe.confirmCardPayment(flow.paymentIntentId)
      await call('stripeNotice', { paymentIntentId: flow.paymentIntentId, eventId: 'evt_w92k_move' })
      await call('stripeNotice', { paymentIntentId: flow.paymentIntentId, eventId: 'evt_w92k_move' })
      await call('finishBookingPayment', { as: 'sam', pendingId: flow.pendingId })
    },
  },
  {
    // The saved card, offered on-session (L-A7): a guest at £20 and a £5 towel.
    name: 'w92k-add-guest-and-a-towel-on-the-saved-card',
    seed: signedIn(),
    async run(context) {
      const { call, stripe } = context
      const bookingId = await samsTwoSeats(context)
      const flow = held(
        await call('websiteAddGuest', { as: 'sam', bookingId, ...bea, addons: [{ addonId: ID.addon, quantity: 1 }], payWith: 'saved_card', payment: { method: 'website' }, figures: { amountDue: 25, toCollect: 25 } })
      )
      stripe.confirmCardPayment(flow.paymentIntentId)
      await call('finishBookingPayment', { as: 'sam', pendingId: flow.pendingId })
    },
  },
  {
    // Declined: the guest, her place, the robe's add-on credit all go back.
    name: 'w92k-add-guest-addon-credit-declined',
    seed: signedIn(),
    async run({ call, stripe }) {
      const { bookingId } = (await call('createOrder', { customerId: ID.member, booking: { ...paidSeat([mo]), ...memberCredit }, payment: {} })) as { bookingId: string }
      const robe = { addonId: ID.robe, quantity: 1, redemptionSource: 'membership_credit', membershipId: ID.membership }
      const flow = held(await call('websiteAddGuest', { as: 'mo', bookingId, ...bea, addons: [robe], payment: { method: 'website' }, figures: { amountDue: 20, toCollect: 20 } }))
      stripe.declineCardPayment(flow.paymentIntentId)
      await call('finishBookingPayment', { as: 'mo', pendingId: flow.pendingId })
    },
  },
  {
    // Declined, then pressed again with another card: a payment of its own, and the store credit taken once in the end.
    name: 'w92k-settle-declined-then-paid',
    seed: moWithTenPounds,
    async run(context) {
      const { call, stripe } = context
      const first = await settling(context)
      stripe.declineCardPayment(first.paymentIntentId)
      await call('finishBookingPayment', { as: 'mo', pendingId: first.pendingId })
      const second = held(await call('websiteSettle', { bookingId: first.bookingId, ...settlesInTheBrowser }))
      stripe.confirmCardPayment(second.paymentIntentId)
      await call('finishBookingPayment', { as: 'mo', pendingId: second.pendingId })
    },
  },
  {
    // A Core pass seat into Peak, which the pass can't cover, and 3D Secure left: the pass seat is as it was.
    name: 'w92k-move-core-pass-into-peak-3d-secure-left',
    seed: signedIn((db) => seedCorePass(db)),
    async run({ call, stripe }) {
      const booking = { ...paidSeat([sam]), redemptionSource: 'session_pass_credit', sessionPassId: ID.ownedCorePass }
      const { bookingId } = (await call('createOrder', { customerId: ID.customer, booking, payment: {} })) as { bookingId: string }
      const flow = held(await call('websiteMove', { as: 'sam', bookingId, newSessionId: ID.peakSession, confirmed: true, payment: { method: 'website' }, figures: { amountDue: 25.5, toCollect: 25.5 } }))
      stripe.markRequiresAction(flow.paymentIntentId)
      await call('finishBookingPayment', { as: 'sam', pendingId: flow.pendingId })
    },
  },
  {
    // Abandoned (the tab closed): held 15 minutes, then the check cancels the payment and undoes the move.
    name: 'w92k-move-abandoned-the-check-undoes-it',
    seed: signedIn(),
    async run(context) {
      const { call } = context
      const bookingId = await samsTwoSeats(context)
      const flow = held(await call('websiteMove', movesInTheBrowser(bookingId)))
      minutesLater(10)
      await call('fiveMinuteCheck', {})
      minutesLater(10)
      await call('fiveMinuteCheck', {})
      await call('finishBookingPayment', { as: 'sam', pendingId: flow.pendingId })
    },
  },
  {
    // Unclear at the start (Stripe made the payment, and neither answer came back): held, and the check undoes it.
    name: 'w92k-add-guest-no-answer-at-the-start-the-check-undoes-it',
    seed: signedIn(),
    async run(context) {
      const { call, stripe } = context
      const bookingId = await samsTwoSeats(context)
      stripe.failNext('paymentIntents.create', { kind: 'lost_response' })
      stripe.failNext('paymentIntents.create', { kind: 'unreachable' })
      await call('websiteAddGuest', { as: 'sam', bookingId, ...bea, payment: { method: 'website' }, figures: { amountDue: 20, toCollect: 20 } })
      minutesLater(20)
      await call('fiveMinuteCheck', {})
    },
  },
  {
    // Unclear at the finish (Stripe doesn't answer the read): nothing is done, and the check finishes a payment that went through.
    name: 'w92k-settle-no-answer-at-the-finish-the-check-finishes-it',
    seed: moWithTenPounds,
    async run(context) {
      const { call, stripe } = context
      const flow = await settling(context)
      stripe.confirmCardPayment(flow.paymentIntentId)
      stripe.failNext('paymentIntents.retrieve', { kind: 'unreachable' })
      await call('finishBookingPayment', { as: 'mo', pendingId: flow.pendingId })
      minutesLater(20)
      await call('fiveMinuteCheck', {})
    },
  },
  {
    // Paid after an undo (R6), as it happens: a day with the bank, closed by hand, then the bank's yes. Refunded in full, once.
    name: 'w92k-settle-closed-by-hand-then-paid-refunded',
    seed: moWithTenPounds,
    async run(context) {
      const { call, stripe } = context
      const flow = await settling(context)
      stripe.markProcessing(flow.paymentIntentId)
      minutesLater(20)
      await call('fiveMinuteCheck', {})
      minutesLater(25 * 60)
      await call('closeStuckOrder', { kind: 'held_flow', orderId: flow.pendingId, reason: 'Still with the bank after a day' })
      stripe.confirmCardPayment(flow.paymentIntentId)
      await call('stripeNotice', { paymentIntentId: flow.paymentIntentId, eventId: 'evt_w92k_late' })
      await call('fiveMinuteCheck', {})
      await call('fiveMinuteCheck', {})
      await call('finishBookingPayment', { as: 'mo', pendingId: flow.pendingId })
    },
  },
  {
    // Another customer's booking, and another customer's payment: not found, and Sam's own goes on as it was.
    name: 'w92k-move-another-customers-is-not-found',
    seed: signedIn(),
    async run(context) {
      const { call, stripe } = context
      const bookingId = await samsTwoSeats(context)
      await call('websiteMove', { ...movesInTheBrowser(bookingId), as: 'mo' })
      const flow = held(await call('websiteMove', movesInTheBrowser(bookingId)))
      await call('finishBookingPayment', { as: 'mo', pendingId: flow.pendingId })
      stripe.confirmCardPayment(flow.paymentIntentId)
      await call('finishBookingPayment', { as: 'sam', pendingId: flow.pendingId })
    },
  },
  {
    // `website_flows` off: refused before anything is read. The one in hand when it went off is finished all the same.
    name: 'w92k-settle-switched-off-refused-the-one-in-hand-finished',
    seed: moWithTenPounds,
    async run(context) {
      const { call, db, stripe } = context
      const bookingId = await lapsedSeat(call, db)
      await call('websiteSettle', { bookingId, ...settlesInTheBrowser, switchedOff: true })
      const flow = held(await call('websiteSettle', { bookingId, ...settlesInTheBrowser }))
      await call('websiteSettle', { bookingId, ...settlesInTheBrowser, switchedOff: true })
      stripe.confirmCardPayment(flow.paymentIntentId)
      await call('finishBookingPayment', { as: 'mo', pendingId: flow.pendingId })
    },
  },
  {
    // L-A5: a cheaper move gives the difference to their store credit; a refund to the card is refused.
    name: 'w92k-move-cheaper-all-of-it-to-store-credit',
    seed: signedIn(),
    async run({ call }) {
      const { bookingId } = (await call('createOrder', { customerId: ID.customer, booking: { ...paidSeat([sam]), sessionId: ID.peakSession }, payment: { method: 'card' } })) as { bookingId: string }
      const cheaper = { as: 'sam', bookingId, newSessionId: ID.session, confirmed: true, figures: { amountDue: -5.5 } }
      await call('websiteMove', { as: 'sam', bookingId, newSessionId: ID.session })
      await call('websiteMove', { ...cheaper, refundMethod: 'card' })
      await call('websiteMove', cheaper)
    },
  },
  {
    // Nothing left for a card: the change goes through with the press, and nothing is asked of Stripe.
    name: 'w92k-move-all-of-it-on-store-credit',
    seed: signedIn(),
    async run(context) {
      const { call } = context
      const bookingId = await samsTwoSeats(context)
      await call('websiteMove', { as: 'sam', bookingId, newSessionId: ID.peakSession, confirmed: true, payment: { method: 'website', storeCredit: { amount: 11 } }, figures: { amountDue: 11, toCollect: 0 } })
    },
  },
  {
    // W92k review item 6: a gift card's last £8 and £2 of store credit, £10 in the browser. Declined: all of it back, and
    // the card in use again. Pressed again and paid: spent once, in the card's own history against the booking.
    name: 'w92l-settle-part-on-a-gift-card-declined-then-paid',
    seed: signedIn(async (db) => {
      await db.query('UPDATE customers SET store_credit_balance = 10 WHERE id = $1', [ID.member])
      await db.query('UPDATE gift_cards SET remaining_balance = 8 WHERE id = $1', [ID.giftCard])
    }),
    async run({ call, db, stripe }) {
      const press = {
        as: 'mo',
        bookingId: await lapsedSeat(call, db),
        payment: { method: 'website', giftCard: { giftCardId: ID.giftCard, amount: 8 }, storeCredit: { amount: 2 } },
        figures: { amountDue: 20, toCollect: 10 },
      }
      const first = held(await call('websiteSettle', press))
      stripe.declineCardPayment(first.paymentIntentId)
      await call('finishBookingPayment', { as: 'mo', pendingId: first.pendingId })
      const second = held(await call('websiteSettle', press))
      stripe.confirmCardPayment(second.paymentIntentId)
      await call('finishBookingPayment', { as: 'mo', pendingId: second.pendingId })
    },
  },
]
