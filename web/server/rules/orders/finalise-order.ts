// T2 (W03-plan 2.1), new in W10 for the saved card. What it does is what old code did after the money
// came in: createOrder.ts's stages 34 and 35 (marked paid, the address saved) and finaliseReaderOrder.ts's
// checks on the PaymentIntent and its confirming of a pending event booking. W11 adds the reader: what
// finaliseReaderOrder did once the tap had taken the money (the card saved, the method recorded). W13 adds
// the membership: createOrder's and finaliseReaderOrder's customer_memberships row (written, or a buy-new
// row patched), its first credit period, and the exhausted membership marked cancelled (Q8).
// W42a (W42 review S1; W42 report, Noticed 1): with `card_moves` on, a T2 that writes a membership or saves a card
// also runs the one rule for "the memberships follow the customer's saved card" (customers/card-steps.ts): it takes
// the customer's lock (LOCK_ORDER: order, then customer) before it writes anything of theirs, and after its writes
// leaves a card step for every live membership against the customer's saved card as it is then. The caller sends
// them after the commit (`cardSteps` in the answer). W68 (H5; the W45 audit's row 50): off, T2 saves no card and leaves
// no step; the order is still finished (its money is taken), and a `customer.card_not_saved` row says why.
// W42b (W42a review S2): with `card_moves` on, an older tap never takes the place of a newer card. T2 saves the card
// its tap left only when no card has been saved to the customer since that tap (`NEWER_CARD_SAVED_SQL`, under the
// customer's lock). Otherwise the customer's card stays as it is, a `customer.card_not_saved` row says why, and the
// rule above moves every membership (a reader membership order's new one, made on the tapped card, included) to the
// customer's card as it is.
// W42b (W42a report, Noticed 1): a T2 that writes a membership takes the customer's lock first whatever the kind, so
// T2 and the payment date change (memberships/payment-date.ts: customer, then membership) lock in the same order.
// W92e3 (the W92e2 review's S1): every T2 takes the customer's lock straight after the order's, before PAID_SQL takes a
// pending event booking, so T2 and WQ206's rename (the customer, then their event bookings) take turns.
import 'server-only'
import type Stripe from 'stripe'
import { audit, type AuditEntry } from '@/server/audit'
import type { Db, Tx } from '@/server/db'
import { isUuid } from '@/server/rules/admin/locks'
import { followPlanPrice, ORDER_PLAN_SQL, PLAN_PRICES_FOR_SHARE_SQL, type PlanPrices } from '@/server/rules/catalog/plan-stripe'
import { followSavedCard, lockCustomerForCardSteps, type CardStepsLeft } from '@/server/rules/customers/card-steps'
import { cardMovesOn } from '@/server/rules/memberships/membership-switch'
import type { ResolvedCard } from '@/server/stripe/saved-card'
import { londonToday } from '@/server/rules/time/london-time'
import { newsConsentEntries, newsConsentsOn, NO_NEWS_TICKS } from '@/server/rules/customer/news-consents'
import { queueOrderEmails } from '@/server/rules/email/outbox'
import { pence } from './collect-saved-card'
import { LEFT_AT_T2, subscriptionLeftEntry, subscriptionMismatch, type MadeSubscription, type SubscriptionPutBackReason } from './membership'
import { newsTicksOf, type PendingSnapshot } from './pending-order'

export type FinaliseOutcome =
  /** Marked paid by this call, or found already paid with this PaymentIntent (safe twice). */
  | {
      finalised: true
      alreadyPaid: boolean
      cardSaved: boolean
      membershipId?: string | null
      /**
       * W42a: the card steps this T2 left (with `card_moves` on, when it wrote a membership or saved a card), for the
       * caller to send once T2 has committed (customers/card-steps.ts, `sendCardSteps`). Unsent, they are listed and
       * reconcile sends them past the window.
       */
      cardSteps?: CardStepsLeft
      /** W68 (H5): the tap's card was not saved because `card_moves` is off. The caller tells staff (CARD_NOT_SAVED_WARNING). */
      cardSaveOff?: true
    }
  /**
   * Nothing written. `order_gone`: the order was undone, so a charge that succeeded has no order (a
   * person must refund it; T2 records it in audit_log). Any other reason: the PaymentIntent isn't
   * what the order expects, so it stays pending for reconcile or a person (W03-plan 2.5, "amounts don't
   * match").
   */
  | {
      finalised: false
      reason:
        | 'order_gone'
        | 'paid_by_another_payment'
        | 'not_pending'
        | 'payment_not_succeeded'
        | 'amount_mismatch'
        | 'currency_mismatch'
        | 'metadata_mismatch'
        | 'customer_mismatch'
        /** W13: a compensation has started on it (membership.ts): never paid after that. */
        | 'compensating'
        /** W13: a membership order with no subscription given, or no payment where one is due. */
        | 'membership_not_started'
        | 'payment_missing'
        /**
         * W13, definite (a rule the data breaks, W11 review L3): the subscription isn't what the order asked
         * for, the order has no membership line to hang the membership on, or the buy-new row T1 wrote is gone
         * or already has a subscription. The caller compensates.
         */
        | 'subscription_mismatch'
        | 'membership_line_missing'
        | 'membership_row_missing'
      /**
       * W14 (W13d defence): true only when T2 wrote an `order.subscription_left` row for the caller's own
       * subscription in this answer. Callers put the subscription back only then.
       */
      subscriptionLeft?: true
    }

export type FinaliseMismatch = Extract<FinaliseOutcome, { finalised: false }>['reason']

export interface FinaliseOptions {
  actor: { type: 'staff' | 'customer' | 'system'; id: string | null }
  requestId: string
  /**
   * W11: the reusable card a reader tap left, when the customer agreed to save it and Stripe made one
   * (resolveSavedCard). Saved to the customer in the same statement that marks the order paid.
   */
  saveCard?: ResolvedCard | null
  /** W13: the membership's subscription, made for this order (membership.ts). Required on a membership order. */
  subscription?: MadeSubscription | null
  /**
   * W13c (W13a review S1): the caller's press made `subscription` (the saved card's press, the screen's reader
   * finalise), so if the order is gone or carrying the compensation mark, T2 records it as left live
   * (`order.subscription_left`, `left`) in its own transaction, before anything is put back.
   * W13d (W13c review S-1): likewise when it was paid with another
   * payment, or it is otherwise not pending (SubscriptionPutBackReason): none can be paid with this subscription.
   * W13d (S-2): reconcile's saved-card path passes it too, for the subscription it found, so an order undone by
   * another actor between its list and T2 leaves a row that the next run's retry puts back.
   */
  subscriptionMadeHere?: boolean
  /**
   * W42a: ORDER_SWITCH, for `card_moves` alone. Absent: read from the Worker's environment, as the routes read it.
   * The scheduled run passes its own (OpenNext copies the environment into process.env only inside its fetch
   * handler, which a scheduled run doesn't go through).
   */
  orderSwitch?: string | null
  /**
   * W89c (W89a plan 3.1 step 7): a website order's card, as Stripe's charge gives it (brand, last four, wallet), kept on
   * the order's record for the confirmation and the receipt. `saveCard` is the same card when the customer asked to save
   * it (W89a plan 2.1), saved as a reader tap's is.
   */
  paidWith?: { brand: string | null; last4: string | null; wallet: string | null } | null
}

interface LockedOrder {
  customer_id: string
  payment_status: string
  stripe_payment_intent_id: string | null
  payment_method: string | null
  reader_payment: PendingSnapshot | null
  /** W13: the order's membership line, and whether a buy-new row T1 wrote is still there, this order's, with no subscription. */
  membership_line_id: string | null
  membership_row_ready: boolean | null
}

/** W13: the definite reasons a membership order's T2 gives, which the caller compensates (W11 review L3). */
export const MEMBERSHIP_DEFINITE = new Set<FinaliseMismatch>(['subscription_mismatch', 'membership_line_missing', 'membership_row_missing'])

/**
 * W13: the order's membership line, and whether the buy-new row T1 wrote is still there, this order's customer's,
 * on one of this order's lines, with no subscription. Read by T2 under its lock, and by the pre-check (W13a L1).
 */
const MEMBERSHIP_READY_COLUMNS = `(SELECT l.id FROM order_line_items l WHERE l.order_id = o.id AND l.item_type = 'membership' ORDER BY l.created_at, l.id LIMIT 1) AS membership_line_id,
                (SELECT m.stripe_subscription_id IS NULL FROM customer_memberships m
                 WHERE m.id = (o.reader_payment->'membership'->>'membership_row_id')::uuid AND m.customer_id = o.customer_id
                   AND m.order_line_item_id IN (SELECT l.id FROM order_line_items l WHERE l.order_id = o.id)) AS membership_row_ready`

/** T2's first statement: the order, locked, with its membership's line and row. */
const LOCK_ORDER_SQL = `SELECT o.customer_id, o.payment_status, o.stripe_payment_intent_id, o.payment_method, o.reader_payment,
                ${MEMBERSHIP_READY_COLUMNS}
         FROM orders o WHERE o.id = $1::uuid FOR UPDATE OF o`

/** W13a (L1): the same, read without a lock, before Q8. */
const PRECHECK_SQL = `SELECT o.payment_status, o.reader_payment,
              ${MEMBERSHIP_READY_COLUMNS}
       FROM orders o WHERE o.id = $1::uuid`

/** T2's definite membership checks, on what T2 reads: the reason it would refuse, or null. */
function membershipRefusal(
  subscription: MadeSubscription,
  orderId: string,
  record: PendingSnapshot,
  membership: NonNullable<PendingSnapshot['membership']>,
  ready: { membership_line_id: string | null; membership_row_ready: boolean | null }
): FinaliseMismatch | null {
  if (subscriptionMismatch(subscription, orderId, record.stripe_customer_id ?? '', membership)) return 'subscription_mismatch'
  if (!ready.membership_line_id) return 'membership_line_missing'
  if (membership.membership_row_id && ready.membership_row_ready !== true) return 'membership_row_missing'
  return null
}

export type MembershipPrecheck =
  /** T2 will write the membership: cancel the old subscription (Q8), then T2. */
  | { kind: 'ready' }
  /** T2 would refuse it for good: compensate now, with the old subscription left as it is. */
  | { kind: 'refused'; reason: FinaliseMismatch }
  /** The order is gone, paid or marked: no Q8; T2 gives the answer (and the caller acts on it). */
  | { kind: 'not_pending' }

/**
 * W13a (L1): T2's definite membership checks, read before Q8's cancel, so a definite T2 refusal can't follow a
 * confirmed cancel of the customer's old subscription (which would leave them with neither membership). One read,
 * no lock: something outside the order would have to remove its line or row between this read and T2 for T2 to
 * refuse after all, and then the refusal says the old membership was cancelled too.
 *
 * W13c (W13a review S1): in a transaction, so the server's 8 s statement limit bounds it (8.1 s with BEGIN and
 * COMMIT; it was a bare read, bounded only by the client's 10 s). It can start as the last Stripe call answers, so
 * its time is counted after the press's Stripe window, not inside it.
 */
export async function membershipPrecheck(db: Db, orderId: string, subscription: MadeSubscription): Promise<MembershipPrecheck> {
  const order = (
    await db.transaction((tx) =>
      tx.query<{ payment_status: string; reader_payment: PendingSnapshot | null; membership_line_id: string | null; membership_row_ready: boolean | null }>(PRECHECK_SQL, [orderId])
    )
  )[0]
  const record = order?.reader_payment ?? null
  if (!order || order.payment_status !== 'pending' || !record || record.compensation || !record.membership) return { kind: 'not_pending' }
  const reason = membershipRefusal(subscription, orderId, record, record.membership, order)
  return reason ? { kind: 'refused', reason } : { kind: 'ready' }
}

/**
 * What the order must see in the PaymentIntent before it is paid, as finaliseReaderOrder checked, and
 * now to the exact penny (W03-plan 2.7; the old reader check allowed 1p either way). On the reader the
 * amount taken (`amount_received`, what finaliseReaderOrder compared) must be it too. The customer is
 * the one the order's pending record names (W10; on the reader, the one its intent was made for).
 */
export function paymentMismatch(snapshot: PendingSnapshot, orderId: string, paymentIntent: Stripe.PaymentIntent): FinaliseMismatch | null {
  if (paymentIntent.status !== 'succeeded') return 'payment_not_succeeded'
  if (paymentIntent.metadata?.['order_id'] !== orderId) return 'metadata_mismatch'
  if (paymentIntent.currency !== 'gbp') return 'currency_mismatch'
  const expected = pence(snapshot.expected_amount)
  if (paymentIntent.amount !== expected) return 'amount_mismatch'
  // W89c: a website payment is confirmed by the customer in the browser, as a tap is: what it took must be it too.
  if ((snapshot.method === 'reader' || snapshot.method === 'website') && paymentIntent.amount_received !== expected) return 'amount_mismatch'
  const customer = typeof paymentIntent.customer === 'string' ? paymentIntent.customer : (paymentIntent.customer?.id ?? null)
  if (customer === null || customer !== snapshot.stripe_customer_id) return 'customer_mismatch'
  return null
}

/**
 * What orders.payment_method records once a reader order is paid (W03-decisions Q9): the reader, or
 * `split` with a gift card. A reader order's T1 records none, as createOrder's reader branch left it
 * until finaliseReaderOrder wrote 'reader'. A saved-card order's T1 recorded it already, so none here. W86c1: several
 * gift cards used (`gift_card_redemptions`) are `split` too.
 */
export function methodAtFinalise(snapshot: PendingSnapshot): string | null {
  if (snapshot.method === 'card') return null
  const giftCards = Boolean(snapshot.gift_card_redemption) || (snapshot.gift_card_redemptions ?? []).length > 0
  // W89c (W89a plan L1): a website order is a card payment like a saved card's, so every refund treats it as one.
  // W89d (W89a plan L10): one whose card was only saved (a membership with nothing to pay today) took nothing by card:
  // T1 recorded what paid (writeOrder), so it is left as it is.
  if (snapshot.method === 'website') return pence(snapshot.expected_amount) === 0 ? null : giftCards ? 'split' : 'card'
  return giftCards ? 'split' : 'reader'
}

/**
 * Marks paid (and, on the reader, records the method), confirms the event booking T1 left pending
 * (W8-5), and saves to the customer what staff asked for: the delivery address (as createOrder did after
 * the charge, and finaliseReaderOrder after the tap), from the order's own address, and on the reader
 * the card the tap left (as finaliseReaderOrder did through saveCustomerCardOnFile: the card's last
 * four and brand exactly as resolved, even when unknown). One statement: the customer is one UPDATE,
 * as a statement can't update a row twice. Each part waits on the order being marked: a second T2
 * finds it paid already and writes nothing. W92c2a (WQ203): a replaced membership's bonus add-on credits move to the
 * new membership here too (`carried`), so they are never on both rows, nor on neither. W92d (migration 043, L-A15): a
 * card saved here keeps its expiry ($10, $11) with it, none when Stripe gave none, never the old card's.
 */
const PAID_SQL = `
WITH paid AS (
  UPDATE orders o
  SET payment_status = 'paid', stripe_payment_intent_id = $2::text,
      payment_method = COALESCE($3::text, o.payment_method),
      reader_payment = $7::jsonb,
      updated_at = now()
  WHERE o.id = $1::uuid AND o.payment_status = 'pending'
  RETURNING o.id, o.customer_id, o.shipping_address, o.reader_payment
),
-- W92c2a (WQ203): the replaced membership's bonus add-on credits, which go to the new membership (below) as the
-- replaced part takes them off the old one. Every part of one statement reads the rows as they were when it began, so
-- this is the bonus before that; T2 locked the row before this statement (REPLACED_MEMBERSHIP_LOCK_SQL), so nothing
-- has changed it since. 0 when nothing is replaced. Its month's own don't move: they were that month's.
carried AS (
  SELECT COALESCE((SELECT m.bonus_addon_credits FROM customer_memberships m JOIN paid ON m.customer_id = paid.customer_id WHERE m.id = $9::uuid), 0) AS bonus
),
new_membership AS (
  INSERT INTO customer_memberships
    (customer_id, plan_id, start_date, next_renewal_date, addon_credits_remaining, bonus_addon_credits, subscription_status,
     stripe_subscription_id, order_line_item_id, billing_frequency, is_herd)
  SELECT paid.customer_id, x.plan_id, x.start_date, x.next_renewal_date, x.addons_included, carried.bonus, 'active',
         x.subscription_id, x.line_id, x.billing_frequency, x.billing_frequency = 'yearly'
  FROM paid
  CROSS JOIN carried
  CROSS JOIN jsonb_to_recordset($8::jsonb)
    AS x(row_id uuid, plan_id uuid, start_date date, next_renewal_date date, addons_included int, subscription_id text, line_id uuid, billing_frequency text)
  WHERE x.row_id IS NULL
  RETURNING id
),
patched_membership AS (
  UPDATE customer_memberships m
  SET stripe_subscription_id = x.subscription_id, subscription_status = 'active', start_date = x.start_date,
      next_renewal_date = x.next_renewal_date, bonus_addon_credits = m.bonus_addon_credits + carried.bonus, updated_at = now()
  FROM paid
  CROSS JOIN carried
  CROSS JOIN jsonb_to_recordset($8::jsonb)
    AS x(row_id uuid, start_date date, next_renewal_date date, subscription_id text, line_id uuid)
  WHERE x.row_id IS NOT NULL AND m.id = x.row_id AND m.customer_id = paid.customer_id
    AND m.order_line_item_id = x.line_id AND m.stripe_subscription_id IS NULL
  RETURNING m.id, x.start_date
),
-- W89d (WQ136): a buy-new row finished on a later London day than T1 wrote it (a website tab closed late in the evening,
-- finished by reconcile after midnight) starts on Stripe's day now: the credit period T1 allocated for it, which its
-- booking drew on, moves with it, so the allocation below finds it there and adds none overlapping it (the exclusion
-- constraint would refuse T2 on every try). W89d2 (S3): every order's, not only the website's: a staff reader tap
-- finalised after midnight, or a staff saved-card order reconcile finishes then, met the same refusal since W13. The
-- same day, nothing moves.
moved_period AS (
  UPDATE membership_credit_periods p
  SET period_start = pm.start_date, period_end = (pm.start_date + interval '1 month')::date - 1
  FROM patched_membership pm
  WHERE p.membership_id = pm.id AND p.period_start <> pm.start_date
  RETURNING p.id
),
replaced AS (
  UPDATE customer_memberships m
  SET subscription_status = 'cancelled', addon_credits_remaining = 0, bonus_addon_credits = 0, updated_at = now()
  FROM paid
  WHERE m.id = $9::uuid AND m.customer_id = paid.customer_id
  RETURNING m.id
),
event AS (
  UPDATE event_bookings eb
  SET status = 'confirmed', updated_at = now()
  FROM paid
  JOIN order_line_items l ON l.order_id = paid.id AND l.item_type = 'event'
  WHERE eb.id = l.event_booking_id AND eb.status = 'pending'
  RETURNING eb.id
),
customer AS (
  UPDATE customers c
  SET address_line1 = CASE WHEN x.save_address OR (x.address_if_none AND c.address_line1 IS NULL) THEN paid.shipping_address->>'line1' ELSE c.address_line1 END,
      address_line2 = CASE WHEN x.save_address OR (x.address_if_none AND c.address_line1 IS NULL) THEN paid.shipping_address->>'line2' ELSE c.address_line2 END,
      city = CASE WHEN x.save_address OR (x.address_if_none AND c.address_line1 IS NULL) THEN paid.shipping_address->>'city' ELSE c.city END,
      postcode = CASE WHEN x.save_address OR (x.address_if_none AND c.address_line1 IS NULL) THEN paid.shipping_address->>'postcode' ELSE c.postcode END,
      country = CASE WHEN x.save_address OR (x.address_if_none AND c.address_line1 IS NULL) THEN paid.shipping_address->>'country' ELSE c.country END,
      saved_payment_method_id = CASE WHEN $4::text IS NULL THEN c.saved_payment_method_id ELSE $4::text END,
      saved_card_last4 = CASE WHEN $4::text IS NULL THEN c.saved_card_last4 ELSE $5::text END,
      saved_card_brand = CASE WHEN $4::text IS NULL THEN c.saved_card_brand ELSE $6::text END,
      saved_card_exp_month = CASE WHEN $4::text IS NULL THEN c.saved_card_exp_month ELSE $10::integer END,
      saved_card_exp_year = CASE WHEN $4::text IS NULL THEN c.saved_card_exp_year ELSE $11::integer END,
      -- W89c (W89a plan 2.1, 2.2): a website order saves what the customer gave only where their record holds none (a
      -- date of birth is never written over one held). Nothing for staff. W92e2: its news ticks are turned on after
      -- this statement, each with its audit row (customer/news-consents.ts).
      date_of_birth = COALESCE(c.date_of_birth, (x.details->>'date_of_birth')::date),
      phone = COALESCE(c.phone, x.details->>'phone'),
      updated_at = now()
  FROM paid
  CROSS JOIN LATERAL (
    SELECT paid.shipping_address IS NOT NULL AND (paid.reader_payment->>'save_address_to_customer')::boolean IS TRUE AS save_address,
           paid.shipping_address IS NOT NULL AND (paid.reader_payment->'save_if_none'->>'address')::boolean IS TRUE AS address_if_none,
           paid.reader_payment->'save_if_none' AS details
  ) x
  WHERE c.id = paid.customer_id AND (x.save_address OR $4::text IS NOT NULL OR x.details IS NOT NULL)
  RETURNING c.id, x.save_address AS address_saved, $4::text IS NOT NULL AS card_saved
)
SELECT (SELECT count(*)::int FROM paid) AS paid,
       (SELECT COALESCE((SELECT id FROM new_membership), (SELECT id FROM patched_membership))) AS membership_id,
       (SELECT count(*)::int FROM new_membership) + (SELECT count(*)::int FROM patched_membership) AS memberships_written,
       (SELECT count(*)::int FROM replaced) AS memberships_replaced,
       (SELECT bonus FROM carried) AS bonus_carried,
       (SELECT count(*)::int FROM moved_period) AS periods_moved,
       (SELECT count(*)::int FROM event) AS events_confirmed,
       (SELECT count(*)::int FROM customer WHERE address_saved) AS addresses_saved,
       (SELECT count(*)::int FROM customer WHERE card_saved) AS cards_saved`

/**
 * W92c2a (WQ203; the W92c2 review's must-fix 1): the membership a buy-new replaces, locked before PAID_SQL, straight
 * after the customer (LOCK_ORDER: customer, then membership; T2 holds nothing later at that point). PAID_SQL moves its
 * bonus add-on credits to the new membership from the statement's own snapshot, and an UPDATE that waited on a row
 * follows the row's newest version while the statement's reads keep the snapshot: without this lock a staff change
 * committed between the two would be lost (the old row zeroed as it now stands, the new one given the bonus from
 * before the change). With it, a staff change (CREDIT_ADJUSTMENT_LOCK_SQL takes the same row) is either all before
 * T2's snapshot or waits for T2's commit.
 */
export const REPLACED_MEMBERSHIP_LOCK_SQL = 'SELECT id FROM customer_memberships WHERE id = $1::uuid AND customer_id = $2::uuid FOR NO KEY UPDATE'

/** W42b: T2's row for a tap's card it did not save: a newer card is on file, or (W68) `card_moves` is off (`details.reason`). */
export const CARD_NOT_SAVED_ACTION = 'customer.card_not_saved'

/**
 * W42b (W42a review S2): whether a card has been saved to the customer (`$1`) since the tap. Every writer of a
 * customer's saved card writes a `customer.card_saved` row in the same transaction (the replace press,
 * customers/saved-card.ts; T2 here), so a row later than
 * the tap is a card later than the tap's. The tap's time is Stripe's (`$2`, whole seconds: the charge's `created`);
 * with none, the order's own start (`$3`), which is earlier, so a card saved since then counts as newer. Asked under
 * the customer's lock, which every one of those writers holds.
 */
const NEWER_CARD_SAVED_SQL = `
SELECT 1 FROM audit_log a
WHERE a.action = 'customer.card_saved' AND a.entity_type = 'customer' AND a.entity_id = $1::text
  AND a.at > COALESCE(to_timestamp($2::double precision), (SELECT o.created_at FROM orders o WHERE o.id = $3::uuid))
LIMIT 1`

/*
 * Its audit row is stamped from the clock (audit.recordAll), as T1's are: T1 stamps its rows a
 * millisecond or two ahead, so a row stamped now() could sort before them when T2 or the undo follows
 * within that time (seen on real Postgres with an instant fake Stripe; not live, where the charge takes far longer).
 */

/** The London date of a Stripe time (seconds), as createOrder and finaliseReaderOrder stored the period. */
const londonDateOf = (seconds: number): string => londonToday(new Date(seconds * 1000))

/**
 * T2, in one transaction: locks the order (LOCK_ORDER's first row), re-checks it is still pending,
 * checks the PaymentIntent, marks it paid, confirms its event booking, saves the address and (on the
 * reader) the card, and records `order.paid` (and `customer.card_saved`). Safe to call twice: the second
 * call finds it paid with the same PaymentIntent and writes nothing. An undo racing it holds the same
 * lock, so one of them goes first and the other sees what it did.
 *
 * W13, a membership order: `options.subscription` is the subscription Stripe made for it, checked again
 * here (active, this order's, this customer's, this price, the first invoice's amount). The same statement
 * writes the membership row (or patches the buy-new row T1 wrote, which must still be this order's with no
 * subscription), marks the exhausted membership cancelled with no add-on credits (createOrder's local
 * cancel, once the old subscription is cancelled in Stripe, Q8), and records the subscription on the
 * pending record; then the membership's first credit period is allocated, as createOrder did. A saved-card
 * membership order with nothing on the card has no PaymentIntent of its own: `paymentIntent` is null, and
 * the order records the first invoice's, as createOrder did (none when the coupon covered all of it). An
 * order carrying the compensation mark is never paid.
 *
 * A database failure here throws, and the transaction rolls back: the order stays pending with its
 * charge taken, for reconcile to finalise (W12). The caller never refunds a good sale for it (W6-3).
 */
export async function finaliseOrder(db: Db, orderId: string, paymentIntent: Stripe.PaymentIntent | null, options: FinaliseOptions): Promise<FinaliseOutcome> {
  return db.transaction(async (tx: Tx) => {
    // W57 (brief item 3): a membership order takes its plan's lock FOR SHARE first, so a plan price change's D2 and
    // this T2 take turns (plan-stripe.ts, followPlanPrice). Before the order's lock: LOCK_ORDER's admin_row first.
    const [ordered] = options.subscription ? await tx.query<{ plan_id: string | null }>(ORDER_PLAN_SQL, [orderId]) : []
    const planPrices = ordered?.plan_id && isUuid(ordered.plan_id) ? ((await tx.query<PlanPrices>(PLAN_PRICES_FOR_SHARE_SQL, [ordered.plan_id]))[0] ?? null) : null
    const order = (
      await tx.query<LockedOrder>(LOCK_ORDER_SQL, [orderId])
    )[0]
    const entry = { actorType: options.actor.type, actorId: options.actor.id, entityType: 'order', entityId: orderId, requestId: options.requestId }
    const subscription = options.subscription ?? null
    // What the order records as its payment: the charge or the tap, else (W13) the first invoice's.
    const recordedIntent = paymentIntent?.id ?? subscription?.invoicePaymentIntentId ?? null
    // W13c (S1b): the caller's own subscription, for an order gone or being put back, recorded as left live here,
    // in the same statement as the rest of this branch's rows, so nothing need be written after T2. W13d (S-1): and
    // for an order paid with another payment, or not pending.
    const leftHere = (found: SubscriptionPutBackReason): AuditEntry[] =>
      subscription && options.subscriptionMadeHere ? [subscriptionLeftEntry(options.actor, options.requestId, orderId, subscription, found, [], [LEFT_AT_T2])] : []

    if (!order) {
      // The money is on its way to nobody: kept where a person (and reconcile, W12) will find it. The subscription's
      // row first: recordAll stamps rows a millisecond apart in the order given, and a later put-back's row (stamped
      // from its own clock reading, plus one) must never sort before it.
      const left = leftHere('order_gone')
      await audit.recordAll(tx, [
        ...left,
        ...(paymentIntent
          ? [{
              ...entry,
              action: 'order.charge_without_order',
              details: { paymentIntentId: paymentIntent.id, amount: paymentIntent.amount, status: paymentIntent.status },
            }]
          : []),
      ])
      return { finalised: false, reason: 'order_gone', ...(left.length > 0 ? { subscriptionLeft: true as const } : {}) }
    }
    // W14: the answer for a branch that may record the caller's subscription as left, saying whether it did.
    const leaving = async (reason: SubscriptionPutBackReason, entries: AuditEntry[] = leftHere(reason)) => {
      await audit.recordAll(tx, entries)
      return { finalised: false as const, reason, ...(entries.length > 0 ? { subscriptionLeft: true as const } : {}) }
    }
    if (order.payment_status === 'paid') {
      if (order.stripe_payment_intent_id === recordedIntent) return { finalised: true, alreadyPaid: true, cardSaved: false }
      // W14 (W13d defence): a paid order whose record names this very subscription holds it: never left, never put back.
      const holdsIt = subscription !== null && order.reader_payment?.membership?.subscription_id === subscription.id
      return leaving('paid_by_another_payment', holdsIt ? [] : undefined)
    }
    if (order.payment_status !== 'pending' || !order.reader_payment) {
      return leaving('not_pending')
    }
    const record = order.reader_payment
    // W13: money is being put back: a refunded payment still reads succeeded, so it is never paid now.
    if (record.compensation) return leaving('compensating')

    const membership = record.membership ?? null
    if (membership && !subscription) return { finalised: false, reason: 'membership_not_started' }
    if (paymentIntent) {
      const wrong = paymentMismatch(record, orderId, paymentIntent)
      if (wrong) return { finalised: false, reason: wrong }
    } else if (!(membership && (record.method === 'card' || (record.method === 'website' && Boolean(record.setup_intent_id))) && pence(record.expected_amount) === 0)) {
      // W89d (W89a plan L10): a website membership with nothing to pay today has no payment either: its card was saved
      // by a SetupIntent, which the caller read succeeded (website-settle.ts).
      return { finalised: false, reason: 'payment_missing' }
    }
    if (membership && subscription) {
      const refused = membershipRefusal(subscription, orderId, record, membership, order)
      if (refused) return { finalised: false, reason: refused }
    }

    const method = methodAtFinalise(record)
    // The reusable card the tap left, when the customer agreed to save it. Whether it is saved is settled below.
    // W89c: a website payment's card the same way, when the customer ticked "Save this card".
    const tapCard = (record.method === 'reader' || record.method === 'website') && record.save_card && options.saveCard?.reusable ? options.saveCard : null
    const newRecord: PendingSnapshot =
      record.method === 'card'
        ? { ...record, charge_payment_intent_id: paymentIntent?.id ?? null }
        : record.method === 'website'
          ? // W89c (W89a plan 3.1 step 7): the card that paid, for the confirmation and the receipt.
            { ...record, card: options.paidWith ?? { brand: null, last4: null, wallet: null } }
          : record
    const withSubscription: PendingSnapshot =
      membership && subscription
        ? { ...newRecord, membership: { ...membership, subscription_id: subscription.id, subscription_payment_intent_id: subscription.invoicePaymentIntentId } }
        : newRecord
    const membershipWrite =
      membership && subscription && order.membership_line_id
        ? [{
            row_id: membership.membership_row_id ?? null,
            plan_id: membership.plan_id,
            start_date: londonDateOf(subscription.periodStart as number),
            next_renewal_date: londonDateOf(subscription.periodEnd as number),
            addons_included: membership.addons_included,
            subscription_id: subscription.id,
            line_id: order.membership_line_id,
            billing_frequency: membership.billing_frequency,
          }]
        : []
    const replaced = membership && record.replaces_membership_id ? record.replaces_membership_id : null
    // W42a: this T2 changes which card a membership should renew on (a new membership, or a new saved card), so it
    // takes the customer's lock first, before it writes their membership or their card: a card replace
    // (customers/saved-card.ts, K1) holds the same lock, so one of the two goes first and the other sees what it did.
    const movesOn = cardMovesOn(options.orderSwitch === undefined ? process.env.ORDER_SWITCH : options.orderSwitch)
    const followsCard = (membershipWrite.length > 0 || tapCard !== null) && movesOn
    // W68 (H5; the W45 audit's row 50): with the kind off the tap's card is not saved (until W68 it was, the old way).
    const cardSaveOff = tapCard !== null && !movesOn
    // W42b (W42a report, Noticed 1): and whatever the kind, a T2 that writes a membership takes the customer's lock
    // before the membership's, as the payment date change does, so the two can't each hold what the other waits for.
    // W92e3 (the W92e2 review's S1): every T2 takes it, here, straight after the order's (LOCK_ORDER: the order, then the
    // customer), before anything else is locked or written. PAID_SQL's `event` part takes a pending event booking and its
    // `customer` part may write the customer's row (an address, a card, a website record's where-none save, then the news
    // ticks), so a T2 without it took an event booking and then the customer's row: the reverse of WQ206's rename
    // (customer/account-details.ts: the customer, then their event bookings), a deadlock. Every time rather than only when
    // PAID_SQL's customer part can write: one rule, which can't fall behind that part. Safe: T2 holds no booking, and
    // nothing takes an order, or the plan T2 holds first, after a customer's row; another press for the same customer
    // waits a moment while T2 commits.
    await lockCustomerForCardSteps(tx, order.customer_id)
    // W92c2a (WQ203): the membership this one replaces, next (LOCK_ORDER), so PAID_SQL carries its bonus as it stands.
    if (replaced) await tx.query(REPLACED_MEMBERSHIP_LOCK_SQL, [replaced, order.customer_id])
    // W42b (W42a review S2), with `card_moves` on: a card saved to the customer since this tap is their newer
    // instruction (a replace made while this order was held, say), so the tap's card is not saved over it.
    const newerOnFile =
      followsCard && tapCard !== null && (await tx.query(NEWER_CARD_SAVED_SQL, [order.customer_id, tapCard.tappedAt ?? paymentIntent?.created ?? null, orderId])).length > 0
    const card = newerOnFile || cardSaveOff ? null : tapCard
    const written = (
      await tx.query<{
        paid: number
        membership_id: string | null
        memberships_written: number
        memberships_replaced: number
        bonus_carried: number
        periods_moved: number
        events_confirmed: number
        addresses_saved: number
        cards_saved: number
      }>(PAID_SQL, [
        orderId,
        recordedIntent,
        method,
        card?.paymentMethodId ?? null,
        card?.last4 ?? null,
        card?.brand ?? null,
        withSubscription,
        membershipWrite,
        replaced,
        card?.expMonth ?? null,
        card?.expYear ?? null,
      ])
    )[0]
    if (written?.paid !== 1) throw new Error('The order was not marked paid.')
    if (card && written.cards_saved !== 1) throw new Error('The card was not saved to the customer.')
    if (written.memberships_written !== membershipWrite.length) throw new Error(`The membership was not written: ${written.memberships_written} of ${membershipWrite.length}.`)
    if (replaced && written.memberships_replaced !== 1) throw new Error('The exhausted membership was not marked cancelled.')
    // W92e2 (the W92e report's 8.1): a website order's news ticks, turned on now, each with its audit row below, under the
    // customer's lock T2 took after the order's (W92e3).
    const consentsOn = record.method === 'website' ? await newsConsentsOn(tx, order.customer_id, newsTicksOf(record.save_if_none)) : NO_NEWS_TICKS
    // createOrder and finaliseReaderOrder allocated the new membership's first credit period at once.
    if (membershipWrite.length > 0) await tx.query('SELECT public.allocate_membership_credit_periods()')
    // W57 (brief item 3; invariant 11): a subscription made on a price a plan price change has since replaced (its
    // order read the plan before the change's D2) is moved to the plan's price from its next renewal, as every other
    // member on the plan is: a `price` step, which reconcile sends past its window.
    if (membership && subscription && written.membership_id && planPrices) {
      await followPlanPrice(
        tx,
        { planId: membership.plan_id, membershipId: written.membership_id, subscriptionId: subscription.id, frequency: membership.billing_frequency, madeOn: subscription.priceId, orderId },
        planPrices,
        { actor: options.actor, requestId: options.requestId }
      )
    }
    await audit.recordAll(tx, [
      {
        ...entry,
        action: 'order.paid',
        details: {
          method: method ?? order.payment_method,
          collected: record.expected_amount,
          paymentIntentId: recordedIntent,
          eventBookingConfirmed: written.events_confirmed > 0,
          addressSaved: written.addresses_saved > 0,
          ...(record.method === 'reader' || record.method === 'website' ? { cardSaved: written.cards_saved > 0 } : {}),
          ...(membership && subscription
            ? {
                membership: {
                  membershipId: written.membership_id,
                  subscriptionId: subscription.id,
                  firstInvoice: subscription.amountPaid,
                  replaced,
                  // W89d: its T1 credit period moved to Stripe's later start (moved_period; website orders only).
                  ...(written.periods_moved > 0 ? { periodMoved: true } : {}),
                  // W92c2a (WQ203): the replaced membership's bonus add-on credits, now the new one's (only when some).
                  ...(written.bonus_carried > 0 ? { bonusCarried: written.bonus_carried } : {}),
                },
              }
            : {}),
        },
      },
      ...(card
        ? [{
            ...entry,
            action: 'customer.card_saved',
            entityType: 'customer',
            entityId: order.customer_id,
            details: { paymentMethodId: card.paymentMethodId, last4: card.last4, brand: card.brand, fromPaymentIntent: paymentIntent?.id ?? null, orderId },
          }]
        : []),
      // W42b: the tap's card was left unsaved for a newer one. The memberships follow the customer's card as it is (below).
      // W68: or because `card_moves` is off.
      ...(tapCard && (newerOnFile || cardSaveOff)
        ? [{
            ...entry,
            action: CARD_NOT_SAVED_ACTION,
            entityType: 'customer',
            entityId: order.customer_id,
            details: { reason: cardSaveOff ? 'card_moves_off' : 'newer_card_on_file', paymentMethodId: tapCard.paymentMethodId, last4: tapCard.last4, brand: tapCard.brand, tappedAt: tapCard.tappedAt, fromPaymentIntent: paymentIntent?.id ?? null, orderId },
          }]
        : []),
      // W92e2: the consents the checkout's ticks turned on (the customer's own choice, whoever settles the order).
      ...newsConsentEntries(order.customer_id, options.requestId, consentsOn, 'checkout', orderId),
    ])
    // W89f (L13): a website order's emails (its confirmation, each guest's waiver invite, a gift card, a membership's
    // welcome, the staff's new order to fulfil) are owed from here, in this transaction: an order that rolls back owes
    // none. Staff orders owe none (WQ137 is the website's checkout).
    if (record.method === 'website') await queueOrderEmails(tx, orderId)
    // W42a: every live membership of the customer's, the one just written included, is to renew on their saved card
    // as it is now (read under the locks: a card replaced since the order was placed is the one that counts).
    const cardSteps = followsCard ? await followSavedCard(tx, order.customer_id, { actor: options.actor, requestId: options.requestId }) : null
    return {
      finalised: true,
      alreadyPaid: false,
      cardSaved: written.cards_saved > 0,
      ...(membership ? { membershipId: written.membership_id } : {}),
      ...(cardSteps ? { cardSteps } : {}),
      ...(cardSaveOff ? { cardSaveOff: true as const } : {}),
    }
  })
}
