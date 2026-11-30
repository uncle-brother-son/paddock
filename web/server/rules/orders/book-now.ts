// Brief W90a2 (WQ149, Wayne 30 Nov): the booking panel's Book now. It adds the session and goes to /checkout, except
// for a signed-in customer whose order has nothing to pay (credits cover it; no card needed, so no membership or pass
// in it), who holds a date of birth, and who has already accepted the CURRENT Health & Safety version and the Terms on
// an earlier booking: their order is placed at once, their acceptance recorded on the new booking at the same version.
// The Worker decides (the checkout quote's `bookNow`, asked again by the order); the panel never guesses.
//
// Where the acceptance is: the Terms are recorded nowhere per customer. Every website order needs the Terms tick
// (website-order.ts `missingTicks`), and only a website order writes method `checkout` on the account holder's own place
// (a booking's `booking_guests` row, or an event's `event_attendees` row), with the Health & Safety version they ticked.
// So "accepted the current Health & Safety version and the Terms on an earlier booking" is such a place of theirs with
// method `checkout` at today's version. A desk's or an email link's acceptance never counts (no Terms were ticked there).
// A cancelled booking still counts: the acceptance was made. An order that was undone took its rows with it.
import 'server-only'
import type { BagQuoteInput, BagQuoteOutput } from '@/contracts'
import type { Queryable } from '@/server/db'

/** Whether money is nothing ("0.00"). */
const isNothing = (money: string): boolean => Math.round(Number(money) * 100) === 0

/**
 * What the quote alone can say (no database, no Sanity): signed in; only session bookings (one or more), each for the
 * customer alone and kept with no problem; nothing on the bag's own problems; nothing to pay by any means (the amount
 * due, after credits, is nothing, so no store credit or gift card is used either) and no card needed (no membership);
 * a date of birth held.
 */
export function bookNowCandidate(input: BagQuoteInput, quote: BagQuoteOutput, signedIn: boolean, dateOfBirthHeld: boolean): boolean {
  const checkout = quote.checkout
  if (!signedIn || !dateOfBirthHeld || !checkout) return false
  const bookings = input.bookings ?? []
  if (bookings.length === 0) return false
  if ((input.events ?? []).length > 0 || (input.products ?? []).length > 0 || (input.giftCards ?? []).length > 0 || input.membership || input.sessionPass) return false
  if (bookings.some((line) => line.people !== 1 || line.accountHolderAttending === false)) return false
  if (quote.bookings.some((answer) => answer.leftOut || answer.problem !== null)) return false
  if (quote.problems.length > 0) return false
  return isNothing(quote.totals.total) && isNothing(checkout.toPay) && !checkout.cardNeeded
}

/**
 * The customer's record as Book now uses it: their name (their own place on the booking) and whether they accepted the
 * Health & Safety version `$2` at checkout on an earlier place of their own (with the Terms, see above).
 */
const BOOK_NOW_SQL = `
SELECT
  trim(c.first_name || ' ' || c.last_name) AS name,
  (EXISTS (
     SELECT 1 FROM booking_guests bg JOIN bookings b ON b.id = bg.booking_id
     WHERE b.customer_id = c.id AND bg.guest_type = 'account_holder' AND bg.waiver_method = 'checkout' AND bg.waiver_version = $2::text)
   OR EXISTS (
     SELECT 1 FROM event_attendees ea JOIN event_bookings eb ON eb.id = ea.event_booking_id
     WHERE eb.customer_id = c.id AND ea.attendee_type = 'account_holder' AND ea.waiver_method = 'checkout' AND ea.waiver_version = $2::text)
  ) AS accepted
FROM customers c
WHERE c.id = $1::uuid`

export interface BookNowRecord {
  /** "First Last", as their own place on the booking is named. */
  name: string
  /** They accepted this Health & Safety version (and the Terms) at checkout on an earlier place of their own. */
  accepted: boolean
}

/** The customer's name and whether they accepted `version` before; null when there is no such customer. */
export async function readBookNowRecord(db: Queryable, customerId: string, version: string): Promise<BookNowRecord | null> {
  const [row] = await db.query<{ name: string; accepted: boolean }>(BOOK_NOW_SQL, [customerId, version])
  return row ? { name: row.name, accepted: row.accepted === true } : null
}

/**
 * The checkout quote's `bookNow` (WQ149): `direct` when the order is a candidate, today's Health & Safety version can
 * be read, and the customer accepted it (and the Terms) at checkout before; else `checkout`. The version is read only
 * for a candidate (a Sanity read, kept for a minute: waiver-version.ts), and none read is `checkout`.
 */
export async function bookNowWay(
  db: Queryable,
  args: { input: BagQuoteInput; quote: BagQuoteOutput; customer: string | null; dateOfBirthHeld: boolean; waiverVersion: (() => Promise<string | null>) | null }
): Promise<'direct' | 'checkout'> {
  const { input, quote, customer, dateOfBirthHeld, waiverVersion } = args
  if (customer === null || !waiverVersion || !bookNowCandidate(input, quote, true, dateOfBirthHeld)) return 'checkout'
  const version = await waiverVersion()
  if (!version) return 'checkout'
  const record = await readBookNowRecord(db, customer, version)
  return record?.accepted ? 'direct' : 'checkout'
}
