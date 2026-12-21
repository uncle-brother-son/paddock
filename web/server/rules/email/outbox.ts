// Brief W89f (the W89a plan's L13, 6.4; WQ137): the emails the Worker owes, through an outbox (migration 040).
//
// A row is written in the same transaction as what owes the email, so an order that rolls back owes nothing:
//  - an order marked paid (T2, finalise-order.ts; or T1 with nothing for Stripe to take, place-order.ts and
//    website-order.ts) owes its order confirmation, each guest's waiver invite (each guest who gave an email and hasn't
//    signed: the event's waiver too), each digital gift card it bought (to its recipient, or the buyer when it is for
//    them), the welcome for a membership it sold, and, for a website order, the staff's "new order to fulfil" when it holds
//    a product or a physical gift card. W103 (WQ315): an order made at the desk owes the same as a website's but the last:
//    the person who made it is at the club. What is sent to the customer is owed only while their record has an email;
//  - a guest's waiver signed by their link owes them the signed copy (waivers/guest-waiver.ts), written only when the
//    guarded statement signed a row;
//  - W90d5 (WQ187): staff pressing Send waiver email on a guest's place owe that guest the invite again
//    (waivers/staff-waiver-email.ts), each press under a key of its own (`queueInviteByHand`);
//  - W92f (the W92 plan's 5.2): a customer's own cancel online owes them `booking_cancelled` or
//    `event_booking_cancelled` (what came back), and each guest with an email on the places it cancelled
//    `guest_booking_cancelled`, written in the cancel's own transaction once it has done everything. Those rows are
//    written by cancel-emails.ts, not here: this file imports events/attendance.ts, which the cancels' modules are
//    reached from (see there). Migration 044 lets the table hold the kinds.
//  - W92g: a customer's own Cancel membership owes them `membership_cancel_scheduled` (the day it ends, the payments
//    still to take), and their Keep my membership `membership_cancel_undone`, written in W40's M1 transaction by
//    membership-emails.ts (not here, for the same reason), each waiting until Stripe has answered the press. Migration
//    044 lets the table hold these two as well.
//  - W92j (Q-A6 / WQ238): a change of a customer's email (their own Change email, or a sign-in that mends a record left
//    behind its login) owes the OLD address `email_changed_notice`, written in the change's own transaction by
//    account-emails.ts (not here, as the two above). The row keeps the old address itself (the record no longer has it)
//    and the new one in `details.emailChange`. Migration 045 lets the table hold the kind.
//  - W92lmn (WQ247): a booking its own customer moves online owes them `booking_moved` and each guest with an email
//    `guest_booking_moved`; a Payment needed booking they pay for online owes them `booking_confirmed`. Written by
//    change-emails.ts (not here, for the same reason) in the transaction that makes the change: the press's own, or the
//    payment's finish. Migration 046 lets the table hold the three.
//  - W92o (L-A9, L-A12, WQ244): a customer closing their account is owed the code they ask for (`account_close_code`) and,
//    once it is closed, `account_closed` (to the address the account had, which the record no longer has, with the passes
//    whose sessions were lost in `details.closed`); one who asks for a copy of their data is owed `data_export`. Written
//    by close-emails.ts. Migration 047 lets the table hold the three.
// W92p (D1, items 2 and 3): a cancel or a move made at the desk owes the same emails as the customer's own
// (cancel-emails.ts, change-emails.ts), so the staff recordings of those presses hold their rows, as (W103) those of every
// order made at the desk hold the order's; other desk changes owe nothing.
//  - W92z2 (N-emails 5; Wayne, 14 Dec): the desk taking a guest off a session booking owes the BOOKER
//    `booking_guest_removed`, and taking some (not all) of an event booking's places off owes them
//    `event_places_removed`: who was taken off and what came back, written by cancel-emails.ts in the transaction that
//    makes the removal final. Migration 050 lets the table hold the two.
//  - W102: a message sent with the Contact page's form owes the club `contact_message` and its sender
//    `contact_message_received`, written by contact-emails.ts in the transaction that saves it. Migration 051 lets the
//    table hold the two, and deletes them with their message after 12 months. W103: closing an account deletes the ones
//    sent from its email at once (migration 052, customer/close.ts).
//  - W103 (WQ315): a membership payment that fails. `booking_payment_needed`: the bookings one failure left to be paid for;
//    `membership_payment_failed`: each try of Stripe's that failed; `membership_ended`: Stripe ended the membership because
//    none was paid. Written by payment-emails.ts. Migration 052 lets the table hold the three.
//  - W104: what the 5-minute schedule finds owed, from dates and from what is on record: the customers' and guests'
//    (due-emails.ts) and the club's own (club-emails.ts: the next day's summary, something that needs a person, a new
//    private hire or event booking). A renewal's receipt (`membership_renewed`) is the webhook's (payment-emails.ts).
//    Migration 053 lets the table hold the eighteen.
//  - W110: the members and pass holders who came from Wix are told so by three of their own (wix-emails.ts, from the same
//    schedule). Those, and every other email about a membership or pass from Wix, wait unclaimed until Wayne turns them on.
//  - W96: a change of plan owes the member one email, written in the change's own transaction (plan-change-emails.ts): made,
//    scheduled, or a scheduled one undone. Migration 056 lets the table hold the three.
//  - W149 (WQ557): credits staff add or remove owe the member `membership_credits_adjusted`, unless staff took the tick off,
//    written in the adjustment's own transaction (credit-emails.ts). Migration 061 lets the table hold the kind.
//
// Each row's key says which email it is (`order_confirmation:<order>`, `guest_waiver:<row>`, ...), unique, so a second
// copy can't be written (ON CONFLICT DO NOTHING: T2 run twice, or a sign pressed twice, owes one email). The row holds
// what to send (the kind, the order, the row it is about, the address), never the email: it is made when it is sent
// (compose.ts), from the database as it is then. A gift card's code is in its own email and nowhere else (L12).
//
// Sending (drain.ts) claims one row at a time (FOR UPDATE SKIP LOCKED, and a short claim, so the drain after commit and
// the 5-minute schedule never take the same row together), sends it with Resend's Idempotency-Key = the key, and records
// how it went: sent; nothing to send (`skipped_reason`: the guest was removed, the booking cancelled...); or a failed try,
// tried again later, and given up after EMAIL_MAX_ATTEMPTS, when it is listed for staff (stuck-list.ts). W92o3 (S6): so is
// one whose sender stopped part way each time, which records nothing: it is given up as it is claimed once more.
import 'server-only'
import type { Queryable, Tx } from '@/server/db'
import { EXTRA_WAIVER_OUTSTANDING_SQL, STANDARD_WAIVER_OUTSTANDING_SQL } from '@/server/rules/events/attendance'
import type { EmailChangeFacts } from './account-emails'
import type { AlertFacts, NewBookingFacts, SummaryFacts } from './club-emails'
import type { CancelledBy, CancelledFacts, RemovedGuestFacts } from './cancel-emails'
import type { ConfirmedFacts, EventMovedFacts, MovedFacts } from './change-emails'
import type { ReminderFacts } from './reminders'
import type { AccountClosedFacts } from './close-emails'
import type { CardExpiringFacts, ExpiryFacts, ExtensionFacts, PaymentDateFacts, PriceChangeFacts, RefundFacts, RenewalSoonFacts, StoreCreditFacts } from './due-emails'
import type { CreditsAdjustedFacts } from './credit-emails'
import type { MembershipCancelFacts } from './membership-emails'
import type { BookingsToPayFacts, PaymentFailedFacts, RenewedFacts } from './payment-emails'
import type { PlanChangeEmailFacts } from './plan-change-emails'
import { EMAIL_GIVEN } from './sql'
import { WIX_HOLD_SQL, type CardReminderFacts } from './wix-emails'

export const EMAIL_KINDS = [
  'order_confirmation',
  'guest_waiver',
  'guest_waiver_signed',
  'gift_card',
  'membership_welcome',
  'staff_new_order',
  // W92f: migration 044 adds these three to the table's CHECK (email_outbox_kind_check).
  'booking_cancelled',
  'event_booking_cancelled',
  'guest_booking_cancelled',
  // W92g: and these two.
  'membership_cancel_scheduled',
  'membership_cancel_undone',
  // W92j: migration 045 adds this one.
  'email_changed_notice',
  // W92lmn: migration 046 adds these three.
  'booking_moved',
  'guest_booking_moved',
  'booking_confirmed',
  // W92o: migration 047 adds these three.
  'account_close_code',
  'account_closed',
  'data_export',
  // W92p: migration 049 adds these four.
  'booking_reminder',
  'guest_booking_reminder',
  'event_moved',
  'guest_event_moved',
  // W92z2 (N-emails 5): migration 050 adds these two, last and in this order.
  'booking_guest_removed',
  'event_places_removed',
  // W102: migration 051 adds these two, last and in this order.
  'contact_message',
  'contact_message_received',
  // W103: migration 052 adds these three, last and in this order.
  'booking_payment_needed',
  'membership_payment_failed',
  'membership_ended',
  // W104: migration 053 adds these eighteen, last and in this order.
  'membership_renewed',
  'membership_renewal_soon',
  'card_expiring',
  'payment_date_changed',
  'membership_price_changed',
  'herd_joined',
  'refund_confirmation',
  'store_credit_added',
  'order_ready',
  'order_posted',
  'pass_expiring',
  'pass_used_up',
  'gift_card_expiring',
  'gift_card_extended',
  'guest_waiver_reminder',
  'staff_daily_summary',
  'staff_alert',
  'staff_new_booking',
  // W110: migration 055 adds these three, last and in this order.
  'wix_membership',
  'wix_card_reminder',
  'wix_pass',
  // W96: migration 056 adds these three, last and in this order.
  'membership_plan_changed',
  'membership_plan_change_scheduled',
  'membership_plan_change_undone',
  // W149: migration 061 adds this one, last.
  'membership_credits_adjusted',
] as const
export type EmailKind = (typeof EMAIL_KINDS)[number]

/** Which kind of row a waiver email (W92f: or a guest's cancel email) is about: a session guest's place, or an event attendee's. */
export type WaiverRowKind = 'guest' | 'attendee'

/** How many tries before a row is given up and listed for staff. */
export const EMAIL_MAX_ATTEMPTS = 6
/** Minutes before the next try after the n-th failed one (n from 1): 5, 10, 20, 40, 80; the sixth gives up (about 2.5 hours in all, well inside Resend's 24 hours for a key). */
export const retryMinutes = (attempts: number): number => 5 * 2 ** Math.max(0, attempts - 1)
/** How long a claim holds a row while it is sent (a send takes seconds); a sender that stopped leaves it for the next. */
export const EMAIL_CLAIM_MINUTES = 5
/** How long a given-up email stays on the staff stuck list. */
export const EMAIL_LISTED_DAYS = 7

/** A row as the sender reads it. */
export interface OutboxRow {
  id: string
  key: string
  kind: EmailKind
  order_id: string | null
  subject_id: string | null
  recipient: string | null
  /**
   * `row`: which kind of row a waiver email is about. `unanswered` (W90b2, the W90b review's S6): an earlier try of
   * this row may have reached Resend with no answer coming back (the send had none, or its sender stopped part way), so
   * Resend may hold this row's key from an email it did send. `cancel` (W92f): what a customer's cancel online gave back.
   * `membership` (W92g): what a customer's own Cancel membership set. `emailChange` (W92j): the address the customer's
   * email was changed to. `move` (W92lmn): where a customer's own move took the booking, and what it cost or gave back.
   * `confirmed` (W92lmn): what they paid for a Payment needed booking. `closed` (W92o): the passes whose sessions were lost
   * when they closed their account. `toPay` and `paymentFailed` (W103): the bookings a failed renewal left to be paid for,
   * and the try that failed.
   */
  details: {
    row?: WaiverRowKind
    /** W92p: on a guest's cancel email, who cancelled (left out when the booker did, online). W92q: on the customer's too. */
    by?: CancelledBy
    /** W92q: on a session guest's cancel email when they were taken off the booking (Remove Guest): their place is gone. */
    removed?: RemovedGuestFacts
    /** W92z2 (N-emails 5): on the booker's `event_places_removed`: the places the desk's press took off their event booking. */
    placesRemoved?: string[]
    unanswered?: boolean
    cancel?: CancelledFacts
    membership?: MembershipCancelFacts
    emailChange?: EmailChangeFacts
    move?: MovedFacts
    /** W92p: the revision an event's new time made (change-emails.ts). */
    eventMove?: EventMovedFacts
    /** W92p: the start a reminder is for (reminders.ts). */
    reminder?: ReminderFacts
    confirmed?: ConfirmedFacts
    closed?: AccountClosedFacts
    toPay?: BookingsToPayFacts
    paymentFailed?: PaymentFailedFacts
    /** W104: what each of its emails is about: ids, days and amounts, never a name or an address (a closed account's rows are kept). */
    renewed?: RenewedFacts
    renewal?: RenewalSoonFacts
    card?: CardExpiringFacts
    paymentDate?: PaymentDateFacts
    price?: PriceChangeFacts
    refund?: RefundFacts
    credit?: StoreCreditFacts
    /** A pass's or a gift card's. */
    expiry?: ExpiryFacts
    extended?: ExtensionFacts
    summary?: SummaryFacts
    alert?: AlertFacts
    newBooking?: NewBookingFacts
    /** W110: the payment day a `wix_card_reminder` is about. */
    cardReminder?: CardReminderFacts
    /** W96: the change of plan one of its three is about. */
    planChange?: PlanChangeEmailFacts
    /** W149: the credits staff added or removed. */
    creditsAdjusted?: CreditsAdjustedFacts
  }
  attempts: number
  created_at: string
}

/** The note on a row's `details` that a try of it went unanswered (S6). */
const UNANSWERED_SQL = `'{"unanswered": true}'::jsonb`

/**
 * Every email an order owes once paid, one statement. `$1` the order. W103: what goes to the customer's own address only
 * when their record has one (a digital gift card for somebody else goes to them all the same, and so does a guest's
 * waiver), and the staff's new order to fulfil only for a website order. A guest's waiver only for a guest who gave
 * an email and hasn't signed (an attendee: with the event's own waiver outstanding too), on a booking or event booking
 * this order made; never the account holder's own place (they sign at checkout or at the desk). DISTINCT ON the key: a booking with
 * two lines names its guests once. W90d4 (WQ178): an attendee's standard waiver counts only on an event that asks for
 * the Sauna & Cold Plunge Disclaimer (STANDARD_WAIVER_OUTSTANDING_SQL), so an event with its switch off and no waiver
 * of its own owes its guests no waiver email at all.
 */
const QUEUE_ORDER_SQL = `
WITH o AS (
  SELECT o.id, NULLIF(btrim(c.email), '') AS customer_email, o.order_source FROM orders o JOIN customers c ON c.id = o.customer_id WHERE o.id = $1::uuid
),
owed AS (
  SELECT 'order_confirmation:' || o.id AS key, 'order_confirmation' AS kind, o.id AS subject_id, o.customer_email AS recipient, '{}'::jsonb AS details, 0 AS sort
    FROM o
   WHERE o.customer_email IS NOT NULL
  UNION ALL
  SELECT 'guest_waiver:' || bg.id, 'guest_waiver', bg.id, btrim(bg.guest_email), '{"row": "guest"}'::jsonb, 1
    FROM o
    JOIN order_line_items l ON l.order_id = o.id AND l.item_type = 'booking'
    JOIN booking_guests bg ON bg.booking_id = l.booking_id
   WHERE bg.guest_type <> 'account_holder' AND ${EMAIL_GIVEN('bg.guest_email')} AND bg.waiver_accepted IS NOT TRUE
  UNION ALL
  SELECT 'guest_waiver:' || ea.id, 'guest_waiver', ea.id, btrim(ea.email), '{"row": "attendee"}'::jsonb, 2
    FROM o
    JOIN order_line_items l ON l.order_id = o.id AND l.item_type = 'event'
    JOIN event_attendees ea ON ea.event_booking_id = l.event_booking_id
    JOIN event_bookings eb ON eb.id = ea.event_booking_id
    JOIN events e ON e.id = eb.event_id
   WHERE ea.attendee_type <> 'account_holder' AND ${EMAIL_GIVEN('ea.email')} AND ea.cancelled_at IS NULL
     AND (${STANDARD_WAIVER_OUTSTANDING_SQL} OR ${EXTRA_WAIVER_OUTSTANDING_SQL})
  UNION ALL
  SELECT 'gift_card:' || gc.id, 'gift_card', gc.id, CASE WHEN ${EMAIL_GIVEN('gc.recipient_email')} THEN btrim(gc.recipient_email) ELSE o.customer_email END, '{}'::jsonb, 3
    FROM o
    JOIN order_line_items l ON l.order_id = o.id AND l.item_type = 'gift_card'
    JOIN gift_cards gc ON gc.id = l.gift_card_id
   WHERE gc.fulfillment_method = 'digital' AND (${EMAIL_GIVEN('gc.recipient_email')} OR o.customer_email IS NOT NULL)
  UNION ALL
  SELECT 'membership_welcome:' || m.id, 'membership_welcome', m.id, o.customer_email, '{}'::jsonb, 4
    FROM o
    JOIN order_line_items l ON l.order_id = o.id AND l.item_type = 'membership'
    JOIN customer_memberships m ON m.order_line_item_id = l.id
   WHERE o.customer_email IS NOT NULL
  UNION ALL
  SELECT 'staff_new_order:' || o.id, 'staff_new_order', o.id, NULL, '{}'::jsonb, 5
    FROM o
   WHERE o.order_source = 'online'
     AND EXISTS (SELECT 1 FROM order_line_items l LEFT JOIN gift_cards gc ON gc.id = l.gift_card_id
                  WHERE l.order_id = o.id AND (l.item_type = 'product' OR (l.item_type = 'gift_card' AND gc.fulfillment_method IN ('pickup', 'shipping'))))
)
INSERT INTO email_outbox (key, kind, order_id, subject_id, recipient, details)
SELECT DISTINCT ON (key) key, kind, $1::uuid, subject_id, recipient, details FROM owed ORDER BY key, sort
ON CONFLICT (key) DO NOTHING
RETURNING key`

/**
 * W89f: the emails an order owes once paid, written in the caller's transaction (T2, or T1 with nothing to pay),
 * so they exist exactly when the order is paid. Safe twice: a key already written is left as it is. Answers the keys
 * this call wrote.
 */
export async function queueOrderEmails(tx: Tx, orderId: string): Promise<string[]> {
  return (await tx.query<{ key: string }>(QUEUE_ORDER_SQL, [orderId])).map((row) => row.key)
}

/** The signed copy for a session guest's place: to the address their invite went to, with the order that made the booking. */
const QUEUE_SIGNED_GUEST_SQL = `
INSERT INTO email_outbox (key, kind, order_id, subject_id, recipient, details)
SELECT 'guest_waiver_signed:' || bg.id, 'guest_waiver_signed',
       (SELECT l.order_id FROM order_line_items l WHERE l.booking_id = bg.booking_id AND l.item_type = 'booking' ORDER BY l.created_at, l.id LIMIT 1),
       bg.id, btrim(bg.guest_email), '{"row": "guest"}'::jsonb
  FROM booking_guests bg
 WHERE bg.id = $1::uuid AND ${EMAIL_GIVEN('bg.guest_email')}
ON CONFLICT (key) DO NOTHING
RETURNING key`

/** The same for an event attendee's place. */
const QUEUE_SIGNED_ATTENDEE_SQL = `
INSERT INTO email_outbox (key, kind, order_id, subject_id, recipient, details)
SELECT 'guest_waiver_signed:' || ea.id, 'guest_waiver_signed',
       (SELECT l.order_id FROM order_line_items l WHERE l.event_booking_id = ea.event_booking_id AND l.item_type = 'event' ORDER BY l.created_at, l.id LIMIT 1),
       ea.id, btrim(ea.email), '{"row": "attendee"}'::jsonb
  FROM event_attendees ea
 WHERE ea.id = $1::uuid AND ${EMAIL_GIVEN('ea.email')}
ON CONFLICT (key) DO NOTHING
RETURNING key`

/**
 * W89f (W89e report, Noticed 1): the signed copy, written in Sign's own transaction and only when its guarded statement
 * signed the row. Answers the key written (none when the place has no email, or it was written already).
 */
export async function queueSignedWaiverEmail(tx: Tx, kind: WaiverRowKind, rowId: string): Promise<string | null> {
  const [row] = await tx.query<{ key: string }>(kind === 'guest' ? QUEUE_SIGNED_GUEST_SQL : QUEUE_SIGNED_ATTENDEE_SQL, [rowId])
  return row?.key ?? null
}

/**
 * W90d5 (WQ187): the key of a waiver invite staff send by hand: the order's own invite key and the press's key, so each
 * press is an email of its own (Resend sends nothing twice under one key) and the same press sent again is not.
 */
export const inviteByHandKey = (rowId: string, pressKey: string): string => `guest_waiver:${rowId}:${pressKey}`

/** The invite by hand for a session guest's place: `$2` the key, `$3` the place's own address; the order that made the booking, as the signed copy has. */
const QUEUE_BY_HAND_GUEST_SQL = `
INSERT INTO email_outbox (key, kind, order_id, subject_id, recipient, details)
SELECT $2::text, 'guest_waiver',
       (SELECT l.order_id FROM order_line_items l WHERE l.booking_id = bg.booking_id AND l.item_type = 'booking' ORDER BY l.created_at, l.id LIMIT 1),
       bg.id, $3::text, '{"row": "guest"}'::jsonb
  FROM booking_guests bg
 WHERE bg.id = $1::uuid
ON CONFLICT (key) DO NOTHING
RETURNING key`

/** The same for an event attendee's place. */
const QUEUE_BY_HAND_ATTENDEE_SQL = `
INSERT INTO email_outbox (key, kind, order_id, subject_id, recipient, details)
SELECT $2::text, 'guest_waiver',
       (SELECT l.order_id FROM order_line_items l WHERE l.event_booking_id = ea.event_booking_id AND l.item_type = 'event' ORDER BY l.created_at, l.id LIMIT 1),
       ea.id, $3::text, '{"row": "attendee"}'::jsonb
  FROM event_attendees ea
 WHERE ea.id = $1::uuid
ON CONFLICT (key) DO NOTHING
RETURNING key`

/**
 * W90d5 (WQ187): the invite a website order queues for a guest (kind `guest_waiver`, the same row and `details`, so the
 * same email and the same waiver page: compose.ts makes it as it is sent, and sends nothing to a place that has signed
 * by then), queued by staff by hand (waivers/staff-waiver-email.ts decides whether), under the press's own key. Written
 * in the caller's transaction. Answers the key written, or null when this press's row was written already.
 */
export async function queueInviteByHand(tx: Tx, kind: WaiverRowKind, rowId: string, pressKey: string, recipient: string): Promise<string | null> {
  const [row] = await tx.query<{ key: string }>(kind === 'guest' ? QUEUE_BY_HAND_GUEST_SQL : QUEUE_BY_HAND_ATTENDEE_SQL, [rowId, inviteByHandKey(rowId, pressKey), recipient])
  return row?.key ?? null
}

/**
 * W92e (the account's Resend gift card; L-A10): the key of a gift card's email sent again: the order's own key and the
 * press's key, so each press is an email of its own and the same press sent again is not.
 */
export const giftCardByHandKey = (giftCardId: string, pressKey: string): string => `gift_card:${giftCardId}:${pressKey}`

/** `$1` the key, `$2` the order, `$3` the gift card, `$4` the address on file (customer/gift-card-email.ts reads it). */
const QUEUE_GIFT_CARD_BY_HAND_SQL = `
INSERT INTO email_outbox (key, kind, order_id, subject_id, recipient, details)
VALUES ($1::text, 'gift_card', $2::uuid, $3::uuid, $4::text, '{}'::jsonb)
ON CONFLICT (key) DO NOTHING
RETURNING key`

/**
 * W92e: a digital gift card's email again (kind `gift_card`, the same row and `details` as the order's own: the same
 * email, made as it is sent, so a card voided by then is sent nothing), queued from the customer's account under the
 * press's own key. Written in the caller's transaction. Answers the key written, or null when this press's row was
 * written already.
 */
export async function queueGiftCardByHand(tx: Tx, giftCardId: string, orderId: string, pressKey: string, recipient: string): Promise<string | null> {
  const [row] = await tx.query<{ key: string }>(QUEUE_GIFT_CARD_BY_HAND_SQL, [giftCardByHandKey(giftCardId, pressKey), orderId, giftCardId, recipient])
  return row?.key ?? null
}

/**
 * Which rows a drain may take: those of one order, or one key, or (W92f) the keys one press wrote (a cancel's email
 * and its guests'), or (the schedule) any.
 */
export type OutboxFilter = { orderId: string } | { key: string } | { keys: readonly string[] } | { all: true }

/** W92o3 (S6): every try used, and the last never said how it went: one that fails at its last try is given up there (FAILED_SQL). */
const OUT_OF_TRIES_SQL = `x.attempts >= ${EMAIL_MAX_ATTEMPTS}`
/** What such a row's last try said, in staff's line (emailNotSentWords). */
const STOPPED_WORDS = 'nothing, because it stopped part way. The email may or may not have gone'

/**
 * Claims the next owed row that is due and not claimed by another sender, for EMAIL_CLAIM_MINUTES, counting the try now
 * (so a sender that stops mid-send has used one). FOR UPDATE SKIP LOCKED: two senders at once never take the same row; the
 * claim keeps it from the other until this one has recorded how it went.
 *
 * W90b2 (S6): every try that records how it went clears its claim. So a row found with a claim that has run out is one
 * whose last sender stopped part way: it may have sent its request and never heard. That is noted on the row
 * (`details.unanswered`) as it is claimed again.
 *
 * W92o3 (the W92o review's S6): an email that stops its sender every time, as one too big for the Worker's memory does,
 * never records a failed try. So it is given up here, as it would be claimed a seventh time, and staff's list has it. And
 * it holds nothing else up: one row is claimed at a time, so the rows behind it lose no try to it, and a row whose last
 * sender stopped comes after all the others.
 */
const CLAIM_SQL = `
UPDATE email_outbox x
   SET claimed_until = CASE WHEN ${OUT_OF_TRIES_SQL} THEN NULL ELSE now() + make_interval(mins => ${EMAIL_CLAIM_MINUTES}) END,
       attempts = CASE WHEN ${OUT_OF_TRIES_SQL} THEN x.attempts ELSE x.attempts + 1 END,
       given_up_at = CASE WHEN ${OUT_OF_TRIES_SQL} THEN now() END,
       last_error = CASE WHEN ${OUT_OF_TRIES_SQL} THEN '${STOPPED_WORDS}' ELSE x.last_error END,
       details = CASE WHEN x.claimed_until IS NOT NULL THEN x.details || ${UNANSWERED_SQL} ELSE x.details END
 WHERE x.id = (
   SELECT id FROM email_outbox q
    WHERE sent_at IS NULL AND skipped_reason IS NULL AND given_up_at IS NULL
      AND next_attempt_at <= now() AND (claimed_until IS NULL OR claimed_until <= now())
      AND ($1::uuid IS NULL OR order_id = $1::uuid) AND ($2::text[] IS NULL OR key = ANY($2::text[]))
      AND NOT ${WIX_HOLD_SQL('q')}
    ORDER BY claimed_until IS NOT NULL, next_attempt_at, created_at, key
    LIMIT 1
    FOR UPDATE SKIP LOCKED)
RETURNING x.id, x.key, x.kind, x.order_id, x.subject_id, x.recipient, x.details, x.attempts,
          to_char(x.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at, x.given_up_at IS NOT NULL AS given_up`

/** The next owed row, to send now; or, `given_up`, one that has just been given up instead. Null: none is due. */
export async function claimOwedEmail(db: Queryable, filter: OutboxFilter): Promise<(OutboxRow & { given_up: boolean }) | null> {
  const orderId = 'orderId' in filter ? filter.orderId : null
  // One key is a list of one (W92f: the claim takes a list of keys).
  const keys = 'key' in filter ? [filter.key] : 'keys' in filter ? [...filter.keys] : null
  const [row] = await db.query<OutboxRow & { given_up: boolean }>(CLAIM_SQL, [orderId, keys])
  return row ?? null
}

/** Sent (Resend's id when it gave one: none when it answered that the key had sent already). Only while still claimed by this try. */
const SENT_SQL = `
UPDATE email_outbox SET sent_at = now(), provider_id = $2, claimed_until = NULL, last_error = $3
 WHERE id = $1::uuid AND sent_at IS NULL AND skipped_reason IS NULL AND given_up_at IS NULL`

export async function markEmailSent(db: Queryable, id: string, providerId: string | null, note: string | null = null): Promise<void> {
  await db.query(SENT_SQL, [id, providerId, note])
}

/** Nothing to send (the guest removed, the booking cancelled, the order not paid): ended, never listed. */
const SKIPPED_SQL = `
UPDATE email_outbox SET skipped_reason = $2, claimed_until = NULL
 WHERE id = $1::uuid AND sent_at IS NULL AND skipped_reason IS NULL AND given_up_at IS NULL`

export async function markEmailSkipped(db: Queryable, id: string, reason: string): Promise<void> {
  await db.query(SKIPPED_SQL, [id, reason])
}

/**
 * A failed try: its error kept, the next try later (retryMinutes), or, at EMAIL_MAX_ATTEMPTS tries, given up (listed for
 * staff). `retry: false` gives up at once (an email that can never be made, as a removed address). `unanswered` (W90b2,
 * S6): the send had no answer, so Resend may have taken it: noted on the row, for the day Resend says its key was used.
 */
const FAILED_SQL = `
UPDATE email_outbox
   SET last_error = left($2, 1000), claimed_until = NULL,
       given_up_at = CASE WHEN $3::boolean OR attempts >= ${EMAIL_MAX_ATTEMPTS} THEN now() END,
       next_attempt_at = now() + make_interval(mins => $4::int),
       details = CASE WHEN $5::boolean THEN details || ${UNANSWERED_SQL} ELSE details END
 WHERE id = $1::uuid AND sent_at IS NULL AND skipped_reason IS NULL AND given_up_at IS NULL
RETURNING given_up_at IS NOT NULL AS given_up`

export async function markEmailFailed(db: Queryable, row: Pick<OutboxRow, 'id' | 'attempts'>, error: string, options: { retry?: boolean; unanswered?: boolean } = {}): Promise<{ givenUp: boolean }> {
  const [written] = await db.query<{ given_up: boolean }>(FAILED_SQL, [row.id, error, options.retry === false, retryMinutes(row.attempts), options.unanswered === true])
  return { givenUp: written?.given_up === true }
}

/** A try that couldn't tell (Resend busy with the same key, or no answer): let go, not counted, tried again soon. */
const RELEASE_SQL = `
UPDATE email_outbox SET claimed_until = NULL, attempts = GREATEST(attempts - 1, 0), last_error = left($2, 1000), next_attempt_at = now() + make_interval(mins => 1)
 WHERE id = $1::uuid AND sent_at IS NULL AND skipped_reason IS NULL AND given_up_at IS NULL`

export async function releaseEmail(db: Queryable, id: string, why: string): Promise<void> {
  await db.query(RELEASE_SQL, [id, why])
}

/** A given-up email, for the stuck list: what it was, to whom, its order, and why. */
export interface GivenUpEmail {
  key: string
  kind: EmailKind
  order_id: string | null
  recipient: string | null
  attempts: number
  last_error: string | null
  given_up_at: unknown
}

/** Emails given up in the last EMAIL_LISTED_DAYS, newest first. */
export const GIVEN_UP_LISTED_SQL = `
SELECT key, kind, order_id, recipient, attempts, last_error, given_up_at
  FROM email_outbox
 WHERE given_up_at IS NOT NULL AND given_up_at > now() - make_interval(days => ${EMAIL_LISTED_DAYS})
 ORDER BY given_up_at DESC, key`

export async function givenUpEmails(db: Queryable): Promise<GivenUpEmail[]> {
  return db.query<GivenUpEmail>(GIVEN_UP_LISTED_SQL)
}

/** What each kind of email is, in the stuck list's words. */
export const EMAIL_KIND_WORDS: Readonly<Record<EmailKind, string>> = {
  order_confirmation: 'the order confirmation',
  guest_waiver: "a guest's waiver email",
  guest_waiver_signed: "a guest's signed waiver copy",
  gift_card: 'a digital gift card',
  membership_welcome: 'the membership welcome',
  staff_new_order: 'the club’s new order to fulfil email',
  booking_cancelled: 'the customer’s booking cancelled email',
  event_booking_cancelled: 'the customer’s event booking cancelled email',
  guest_booking_cancelled: 'a guest’s booking cancelled email',
  membership_cancel_scheduled: 'the customer’s membership ending email',
  membership_cancel_undone: 'the customer’s membership kept email',
  email_changed_notice: 'the notice that a customer’s email was changed',
  booking_moved: 'the customer’s booking moved email',
  guest_booking_moved: 'a guest’s booking moved email',
  booking_confirmed: 'the customer’s booking confirmed email',
  account_close_code: 'the code a customer closes their account with',
  account_closed: 'the customer’s account closed email',
  data_export: 'the copy of their data a customer asked for',
  booking_reminder: 'the customer’s booking reminder',
  guest_booking_reminder: 'a guest’s booking reminder',
  event_moved: 'the customer’s event moved email',
  guest_event_moved: 'a guest’s event moved email',
  booking_guest_removed: 'the customer’s guest taken off email',
  event_places_removed: 'the customer’s event places taken off email',
  contact_message: 'a message from the website’s contact form',
  contact_message_received: 'the “We’ve got your message” email',
  booking_payment_needed: 'the customer’s booking needs paying for email',
  membership_payment_failed: 'the customer’s membership payment failed email',
  membership_ended: 'the customer’s membership ended email',
  membership_renewed: 'the customer’s membership renewal receipt',
  membership_renewal_soon: 'the customer’s membership renews soon email',
  card_expiring: 'the customer’s saved card expiring email',
  payment_date_changed: 'the customer’s payment date changed email',
  membership_price_changed: 'the customer’s membership price change email',
  herd_joined: 'the customer’s joined the Herd email',
  refund_confirmation: 'the customer’s refund email',
  store_credit_added: 'the customer’s store credit added email',
  order_ready: 'the customer’s order ready to collect email',
  order_posted: 'the customer’s order posted email',
  pass_expiring: 'the customer’s pass expiring email',
  pass_used_up: 'the customer’s pass used up email',
  gift_card_expiring: 'a gift card expiring email',
  gift_card_extended: 'a gift card extended email',
  guest_waiver_reminder: 'a guest’s waiver reminder',
  staff_daily_summary: 'the club’s daily summary',
  staff_alert: 'the club’s needs attention email',
  staff_new_booking: 'the club’s new booking email',
  wix_membership: 'the “Your membership has moved” email',
  wix_card_reminder: 'the reminder to add a card for a membership',
  wix_pass: 'the “Your sessions have moved” email',
  membership_plan_changed: 'the customer’s change of plan email',
  membership_plan_change_scheduled: 'the customer’s change of plan is booked in email',
  membership_plan_change_undone: 'the customer’s change of plan is off email',
  membership_credits_adjusted: 'the customer’s credits updated email',
}

/** The stuck list's line for an email given up: what, to whom, how many tries, Resend's last words, what to do. */
export function emailNotSentWords(row: Pick<GivenUpEmail, 'kind' | 'recipient' | 'attempts' | 'last_error'>): string {
  const to = row.recipient ? ` to ${row.recipient}` : ''
  const why = row.last_error ? ` The last try said: ${row.last_error.replace(/[.\s]+$/, '')}.` : ''
  const resend = row.kind === 'gift_card' ? ' To send a gift card again, its code is on the Gift cards page: never read it out to anyone but the person it is for.' : ''
  const what = `We couldn't send ${EMAIL_KIND_WORDS[row.kind]}${to} after ${row.attempts} ${row.attempts === 1 ? 'try' : 'tries'}.${why}`
  // W102: the club's own email. There is no customer's address to check; what matters is that someone wrote and hasn't been read.
  if (row.kind === 'contact_message') return `${what} The message is saved, but nobody at the club has seen it: tell a manager, so it can be found and answered.`
  // W104: the club's own again: what it would have said is in the staff app.
  if (row.kind === 'staff_daily_summary' || row.kind === 'staff_alert' || row.kind === 'staff_new_booking') return `${what} It was for the club: look in the staff app for what it would have told you, and tell a manager if it happens again.`
  return `${what} Check the address with the customer and send them what they need by hand, or tell a manager.${resend}`
}
