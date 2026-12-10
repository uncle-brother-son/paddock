// Brief W92k (the W92 account plan's L-A2, L-A5, L-A6, L-A7): what is different when a change to a booking is its own
// customer's, on the website, in the three rules the desk's press runs (settle.ts, move.ts, add-guest.ts). Written once,
// so the three can't drift apart, and W92l to W92n's routes call the rules, never a copy:
// - the switch (`website_flows` and `booking_changes`), asked of every customer's press before anything is read;
// - whose booking it is: anyone else's is refused exactly as one that doesn't exist, before C1 and again under its lock;
// - how it is paid: their store credit, a gift card, and the rest in the browser (`website`). Cash, the desk's charge of a
//   saved card (made with nobody there to agree to it) and the reader are refused;
// - what they confirmed: a press that says no amount due confirmed £0, so nothing they weren't shown is taken;
// - the rows: the customer as the actor, `channel: 'customer'`, no staff member named.
//
// The customer is the one the caller's options name: a route takes them from the sign-in's token, never from a body.
// What belongs to the slices, not here: the cut-offs (L-A3), a booking already checked in (L-A4), the customer's words for
// the desk's refusals, and their emails.
import 'server-only'
import type { ApiErrorCode } from '@/contracts'
import type { Queryable } from '@/server/db'
import type { ApiError } from '@/server/http/errors'
import { websiteFlowsPathOff } from '@/server/rules/customer/account-switch'
import { FAILURE_MESSAGES as ORDER_WORDS } from '@/server/rules/orders/failure-messages'
import type { ClaimActor } from '@/server/rules/refunds/pipeline'
import type { WebsiteFlowSnapshot } from './flow'

/** What a rule's options carry for a customer's press, beside the actor. A staff press needs none of it. */
export interface CustomerPressOptions {
  /** ORDER_SWITCH as the route read it. Asked of a customer's press only: one that brings none is refused as off. */
  switchValue?: string | undefined
  /**
   * How the card's part is paid in the browser (L-A7): their saved card, offered on-session, or a card or wallet used
   * there (the default). The route's own option, never read from a rule's input, so a staff body can't set it.
   */
  payWith?: 'card' | 'saved_card' | undefined
}

export const isCustomer = (actor: ClaimActor): boolean => actor.type === 'customer'

/** False only for a customer pressing on someone else's booking. */
export const theirBooking = (actor: ClaimActor, customerId: string): boolean => actor.type !== 'customer' || actor.id === customerId

/** A rule's own refusal builder (its reason, its words, its details). */
type Refuse = (code: ApiErrorCode, reason: string, message: string | undefined, extras?: { field?: string }) => ApiError

/**
 * Before C1, a customer's press only: the switch, whose booking it is, then how they mean to pay, with nothing held,
 * written or asked of Stripe. C1 asks whose it is again under the booking's lock (`theirBooking`).
 */
export async function checkCustomersPress(
  db: Queryable,
  bookingId: string,
  method: string | undefined,
  options: CustomerPressOptions & { actor: ClaimActor },
  refuse: Refuse
): Promise<void> {
  if (!isCustomer(options.actor)) return
  const off = websiteFlowsPathOff(options.switchValue)
  if (off) throw off
  const theirs = await db.query('SELECT 1 FROM bookings WHERE id = $1::uuid AND customer_id = $2::uuid', [bookingId, options.actor.id])
  if (theirs.length === 0) throw refuse('NOT_FOUND', 'booking_not_found', undefined)
  if (method !== undefined && method !== 'website') throw refuse('VALIDATION', 'invalid_payment_method', ORDER_WORDS['invalid_payment_method'], { field: 'payment.method' })
}

/** What the press confirmed: a customer's that says no amount due confirmed £0, so any other amount is refused as changed. */
export const confirmedBy = <Figures extends { amountDue?: number | undefined; toCollect?: number | undefined }>(
  actor: ClaimActor,
  figures: Figures | undefined
): { amountDue?: number | undefined; toCollect?: number | undefined } => (isCustomer(actor) ? { ...figures, amountDue: figures?.amountDue ?? 0 } : { ...figures })

/** What a customer's change adds to its audit row's details. The desk's rows are as they were. */
export const changeChannel = (actor: ClaimActor): { channel?: 'customer' } => (isCustomer(actor) ? { channel: 'customer' } : {})

/** The website flow's marks on its record, beside what the change itself keeps for its undo. */
export const websiteFlowMarks = (
  requestId: string,
  livemode: boolean,
  card: { stripeCustomerId: string | null; savedCard: string | null }
): Pick<WebsiteFlowSnapshot, 'method' | 'channel' | 'request_id' | 'livemode' | 'stripe_customer_id' | 'payment_method_id'> => ({
  method: 'website',
  channel: 'customer',
  request_id: requestId,
  livemode,
  stripe_customer_id: card.stripeCustomerId,
  ...(card.savedCard ? { payment_method_id: card.savedCard } : {}),
})
