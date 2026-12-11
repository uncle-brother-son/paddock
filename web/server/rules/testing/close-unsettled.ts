import type { CloseStuckInput } from '@/contracts'
import type { Db } from '@/server/db'
import { listPaidAfterEnd } from '@/server/rules/memberships/paid-after-end'
import { PAYMENT_RETRY_ACTION, PAYMENT_RETRY_ENTITY } from '@/server/rules/memberships/retry-record'
import { closeStuckItem } from '@/server/rules/orders/close-stuck'
import { finaliseOrder } from '@/server/rules/orders/finalise-order'
import { MO_STRIPE } from './close-account'
import { insert } from './database'
import { ID, MO_SUBSCRIPTION } from './replay/scenarios'
import { throughStaffApp, withSwitch } from './sweep/booking-presses'
import { EVENT_CANCEL_KINDS_ON } from './sweep/event-places-presses'

/*
 * W92o3 (the W92o review's S4 and S5): money of Mo's that staff still have to settle, each made the way it comes about, and
 * then settled the way staff settle it. Until then it stops a close (customer/close-blockers.ts), and a closed account keeps
 * its name (customer/closed-accounts.ts). Shared by the tests of both and of the close itself; testing/close-account.ts says
 * who Mo is, and what the clock says.
 */

const SYSTEM = { actor: { type: 'system' as const, id: null }, requestId: 'w92o3' }
const STAFF = { actor: { type: 'staff' as const, id: ID.staff }, requestId: 'w92o3-settled' }

// --- S4: an event the club has called off

const eventPress = async (name: 'cancelEvent' | 'cancelEventPlaces', db: Db, params: Record<string, unknown>): Promise<void> => {
  const answer = (await withSwitch(EVENT_CANCEL_KINDS_ON, () => throughStaffApp(name)(db, params))) as { ok?: boolean } | null
  if (answer?.ok !== true) throw new Error(`${name} was refused: ${JSON.stringify(answer)}`)
}
/** Cancel event, as staff press it: the event is off, and each booking on it is still to be refunded, one press at a time. */
export const callEventOff = (db: Db): Promise<void> => eventPress('cancelEvent', db, { eventId: ID.event, refund: 'credit', reason: 'Storm' })
/** That press for Mo's booking, to store credit. */
export async function refundTheirPlaces(db: Db, refund: number): Promise<void> {
  const [booked] = await db.query<{ id: string }>('SELECT id::text AS id FROM event_bookings WHERE customer_id = $1', [ID.member])
  await eventPress('cancelEventPlaces', db, { eventBookingId: booked?.id, refund: 'credit', reason: 'Storm', wholeEvent: true, confirmed: { refund }, idempotencyKey: crypto.randomUUID() })
}

// --- S5: a membership's payment that staff's list still has a line for

/** Makes it; the answer settles it. */
type ComesUp = (db: Db) => Promise<() => Promise<void>>

/** A line of staff's list settled by hand, as the press beside it does. */
const byHand = (db: Db, item: CloseStuckInput) => async (): Promise<void> => {
  const answer = await closeStuckItem(db, item, STAFF)
  if (!answer.closed) throw new Error(`The line was not settled: ${JSON.stringify(answer)}`)
}
const seconds = (time: string): number => Date.parse(time) / 1000

/** Stripe's own notice of a renewal it took half an hour after the subscription had ended. */
export const paidAfterTheEnd: ComesUp = async (db) => {
  const found = { subscriptionId: MO_SUBSCRIPTION, invoiceId: 'in_late', status: 'canceled', amountPaid: 4000, paidAt: seconds('2026-11-10T08:30:00Z'), endedAt: seconds('2026-11-10T08:00:00Z'), livemode: false }
  const { listed, listing } = await listPaidAfterEnd(db, SYSTEM, 'webhook')(found)
  if (!listed || typeof listing !== 'string') throw new Error('The payment was not listed for staff.')
  return byHand(db, { kind: 'paid_after_end_owed', orderId: listing, reason: 'It was for a month they had' })
}

/** The checkout made the subscription, and the order it was for had been undone meanwhile. */
export const subscriptionLeftAtStripe: ComesUp = async (db) => {
  const orderId = crypto.randomUUID()
  const subscription = { id: 'sub_left', status: 'active', customer: MO_STRIPE, priceId: 'price_seed_monthly', orderId, periodStart: null, periodEnd: null, invoicePaymentIntentId: 'pi_left', amountPaid: 4000, invoiceTotal: 4000, invoiceId: 'in_left' }
  const answer = await finaliseOrder(db, orderId, null, { ...SYSTEM, subscription, subscriptionMadeHere: true })
  if (answer.finalised || !answer.subscriptionLeft) throw new Error(`The subscription was not left: ${JSON.stringify(answer)}`)
  return byHand(db, { kind: 'subscription_left', orderId, subscriptionId: subscription.id, reason: 'Cancelled and refunded in Stripe' })
}

/** The days up to a new payment date, charged for an hour ago with no clear answer, and neither confirmed nor refunded since. */
export const dateChangeNeverConfirmed: ComesUp = async (db) => {
  const change = await insert(db, 'membership_payment_date_changes', { membership_id: ID.membership, old_renewal_date: '2026-11-10', new_renewal_date: '2026-11-20', extra_days: 10, amount_charged: '12.90', created_at: '2026-11-10T08:00:00Z' })
  return byHand(db, { kind: 'held_payment_date', orderId: change, reason: 'Checked in Stripe: it took nothing' })
}

/** Their own press to pay a failed renewal, sent a moment ago: staff's list has no line for it yet. Then Stripe says no. */
export const retryNotAnswered: ComesUp = async (db) => {
  const record = (state: 'started' | 'declined', details: Record<string, unknown> = {}) =>
    insert(db, 'audit_log', { actor_type: 'customer', actor_id: ID.member, action: PAYMENT_RETRY_ACTION, entity_type: PAYMENT_RETRY_ENTITY, entity_id: ID.membership, details: { retryId: 'w92o3-retry', state, ...details } })
  await record('started', { channel: 'customer', customerId: ID.member, subscriptionId: MO_SUBSCRIPTION, stripeCustomerId: MO_STRIPE, invoiceId: 'in_failed', amount: 40, paymentMethodId: 'pm_member', cardBrand: 'visa', cardLast4: '4444', livemode: false })
  return async () => void (await record('declined'))
}

export const PAYMENTS_TO_CHECK: Array<[what: string, comesUp: ComesUp]> = [
  ['a payment Stripe took after their membership had ended', paidAfterTheEnd],
  ['a subscription an undone order left at Stripe', subscriptionLeftAtStripe],
  ['a payment for a new payment date, neither confirmed nor refunded', dateChangeNeverConfirmed],
  ['their own press to pay a failed renewal, not answered yet', retryNotAnswered],
]
