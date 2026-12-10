// Brief W92lmn (the W92 account plan's W92l; WQ195; the W92k review's item 3): the emails a customer's own change to a
// booking owes, written into the outbox (outbox.ts) in the transaction that makes the change, so they exist exactly when
// it does, whoever finished it. That transaction is:
//  - the press's own (C1), when nothing was left for a card (bookings/add-guest.ts);
//  - the finish (C2, orders/reader-flow.ts finaliseFlowInTransaction) once the browser's payment has landed, whether the
//    page, Stripe's notice or the 5-minute check finished it. A change that is undone owes nothing.
// The routes then send them at once; any they can't, the 5-minute schedule sends. Never queued by a route: the webhook
// and the 5-minute check finish a payment the page never came back from, and those customers are owed the same emails.
//
// A desk change owes nothing, as before: only a customer's own, online.
//
// Not outbox.ts's `queueOrderEmails`: that invites every guest who hasn't signed on any booking its order names, so a
// change's order would send the booking's earlier guests their link again (or a first one, on a booking made at the desk).
// Only the guest this change added is invited. Kept in a file of its own that imports nothing which can reach back, as
// cancel-emails.ts is and for the same reason.
import 'server-only'
import type { Tx } from '@/server/db'
import { EMAIL_GIVEN } from './sql'

/**
 * Add-ons or a guest added. `$1`: the change's own order, whose confirmation it is (null when nothing was paid: an add-on
 * on a credit, a guest a private hire's price already covers); `$2`: the guest added, or null. The guest's waiver invite
 * is the kind a website order queues (the same key, so one a place ever), with the order that added them, or else the one
 * that made the booking.
 */
const QUEUE_ADDED_SQL = `
WITH owed AS (
  SELECT 'order_confirmation:' || o.id AS key, 'order_confirmation' AS kind, o.id AS order_id, o.id AS subject_id, btrim(c.email) AS recipient, '{}'::jsonb AS details, 0 AS sort
    FROM orders o JOIN customers c ON c.id = o.customer_id
   WHERE o.id = $1::uuid AND ${EMAIL_GIVEN('c.email')}
  UNION ALL
  SELECT 'guest_waiver:' || bg.id, 'guest_waiver',
         COALESCE($1::uuid, (SELECT l.order_id FROM order_line_items l WHERE l.booking_id = bg.booking_id AND l.item_type = 'booking' ORDER BY l.created_at, l.id LIMIT 1)),
         bg.id, btrim(bg.guest_email), '{"row": "guest"}'::jsonb, 1
    FROM booking_guests bg
   WHERE bg.id = $2::uuid AND bg.guest_type <> 'account_holder' AND ${EMAIL_GIVEN('bg.guest_email')} AND bg.waiver_accepted IS NOT TRUE
)
INSERT INTO email_outbox (key, kind, order_id, subject_id, recipient, details)
SELECT key, kind, order_id, subject_id, recipient, details FROM owed ORDER BY sort, key
ON CONFLICT (key) DO NOTHING
RETURNING key`

/** The emails a customer's add-ons or guest owe, in the caller's transaction. Answers the keys this call wrote. */
export async function queueAddedEmails(tx: Tx, added: { orderId: string | null; guestId: string | null }): Promise<string[]> {
  return (await tx.query<{ key: string }>(QUEUE_ADDED_SQL, [added.orderId, added.guestId])).map((row) => row.key)
}
