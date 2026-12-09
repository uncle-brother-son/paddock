// Brief W92d (the W92 account plan, 5.2 "W92d" and section 2's Dashboard; lead calls L-A1, L-A14, L-A15; design gap
// G16; backend log 28): the customer account's Dashboard, as one read (contracts/customer-account.ts). Nothing is
// written, here or in Stripe.
//
// Whose: the customer is always the token's (the route passes `customer.customerId`, never anything sent), and every
// read below is limited to that customer's rows.
//
// Made from the account's own reads, so the Dashboard and each section's page always say the same, WQ103 included
// (nothing an unpaid checkout holds is on either): `readMe` (the first name, the menu's sections), `listCustomerBookings`
// (the next visit, the Payment needed bookings), `listCustomerEventBookings` (the next event), `listCustomerMemberships`
// (the membership stats, a failed payment, a cancelling membership; Stripe is read only for a failing one, as the
// Membership page reads it), `listCustomerPasses` (the pass stats, the passes expiring) and `readCustomerDetails` (Your
// info). One statement of its own reads the rest: London's today, the store credit to spend, the saved card's expiry
// (043) and whether today is in or past its last month, the preferences, and the next visit's distance in days.
//
// L-A14: what needs attention, payment problems first: a failed membership payment, a Payment needed booking, the card
// expiring (from the first day of its last month), a pass expiring (from 14 days before its last day, with sessions
// left), a membership cancelling. L-A1: each part names its fields in the contract; nothing here passes on a payment
// method, a Stripe id or the date of birth (only whether there is one, for Birthday treat: G16).
import 'server-only'
import type { CustomerAttention, CustomerDashboardOutput } from '@/contracts'
import type { Queryable } from '@/server/db'
import { listCustomerBookings, listCustomerEventBookings } from './account-bookings'
import { listCustomerMemberships, type MembershipsReadOptions } from './account-memberships'
import { listCustomerPasses } from './account-money'
import { readCustomerDetails } from './details'
import { readMe } from './sign-in'

/** L-A14: a pass expiring soon is listed from this many days before its last day. */
export const PASS_EXPIRING_DAYS = 14

/**
 * The Dashboard's own facts, by London's date (`$1` the customer; `$2` the next visit's start, a real moment, or null):
 * - `fortnight`: the last day a pass can end on and be "expiring soon" (today + 14);
 * - `store_credit`: the balance when there is some to spend, as the Store credit page writes it (null otherwise);
 * - the saved card's expiry (043), `card_expiring` from the first day of its last month and `card_expired` from the
 *   first day after it (null when the expiry isn't known);
 * - the preferences: Email news and offers, Text messages (a consent time kept), Birthday treat (null without a date of
 *   birth, G16), Booking reminders;
 * - `days_away`: London days from today to the next visit's London day.
 */
const FACTS_SQL = `
WITH today AS (SELECT (now() AT TIME ZONE 'Europe/London')::date AS d)
SELECT to_char(t.d + ${PASS_EXPIRING_DAYS}, 'YYYY-MM-DD') AS fortnight,
       CASE WHEN c.store_credit_balance > 0 THEN c.store_credit_balance::numeric(10,2)::text END AS store_credit,
       c.saved_card_exp_month AS exp_month, c.saved_card_exp_year AS exp_year,
       CASE WHEN c.saved_card_exp_month IS NOT NULL AND c.saved_card_exp_year IS NOT NULL
            THEN t.d >= make_date(c.saved_card_exp_year, c.saved_card_exp_month, 1) END AS card_expiring,
       CASE WHEN c.saved_card_exp_month IS NOT NULL AND c.saved_card_exp_year IS NOT NULL
            THEN t.d >= (make_date(c.saved_card_exp_year, c.saved_card_exp_month, 1) + interval '1 month')::date END AS card_expired,
       COALESCE(c.marketing_consent, false) AS email_news,
       c.sms_consent_at IS NOT NULL AS text_messages,
       CASE WHEN c.date_of_birth IS NOT NULL THEN COALESCE(c.birthday_marketing_consent, false) END AS birthday_treat,
       c.booking_reminders,
       (($2::timestamptz AT TIME ZONE 'Europe/London')::date - t.d) AS days_away
  FROM customers c CROSS JOIN today t
 WHERE c.id = $1::uuid`

interface FactsRow {
  fortnight: string
  store_credit: string | null
  exp_month: number | null
  exp_year: number | null
  card_expiring: boolean | null
  card_expired: boolean | null
  email_news: boolean
  text_messages: boolean
  birthday_treat: boolean | null
  booking_reminders: boolean
  days_away: number | null
}

/**
 * GET /api/v1/customer/dashboard: the Dashboard (see the header). `options`: the Membership read's, for a failed
 * payment's next try (Stripe is made, and read, only for a membership whose payment failed).
 */
export async function readCustomerDashboard(db: Queryable, customerId: string, options: MembershipsReadOptions): Promise<CustomerDashboardOutput> {
  const me = await readMe(db, customerId)
  // W92j2: no sign-in address: the Dashboard doesn't say whether an email change is stuck (Personal info does).
  const details = await readCustomerDetails(db, customerId, null)
  const bookings = await listCustomerBookings(db, customerId)
  const events = await listCustomerEventBookings(db, customerId)
  const { memberships } = await listCustomerMemberships(db, customerId, options)
  const { passes } = await listCustomerPasses(db, customerId)
  const next = bookings.upcoming[0] ?? null
  const [facts] = await db.query<FactsRow>(FACTS_SQL, [customerId, next?.startsAt ?? null])
  if (!facts) throw new Error(`The signed-in customer ${customerId} was not found.`)

  const running = memberships.filter((membership) => membership.status !== 'ended')
  const active = passes.filter((pass) => pass.state === 'active')
  const card = details.savedCard
  const attention: CustomerAttention[] = [
    ...running.flatMap((m): CustomerAttention[] =>
      m.status === 'payment_failed' && m.paymentFailed ? [{ kind: 'payment_failed', membershipId: m.membershipId, name: m.name, billing: m.billing, card: m.card, paymentFailed: m.paymentFailed }] : []
    ),
    ...bookings.upcoming.flatMap((b): CustomerAttention[] => (b.tag === 'payment_needed' ? [{ kind: 'payment_needed', bookingId: b.bookingId, name: b.name, startsAt: b.startsAt, payBy: b.payBy }] : [])),
    ...(card && facts.card_expiring && facts.exp_month !== null && facts.exp_year !== null
      ? [{ kind: 'card_expiring' as const, brand: card.brand, last4: card.last4, expMonth: facts.exp_month, expYear: facts.exp_year, expired: facts.card_expired === true }]
      : []),
    // Active: sessions left, and its last day not gone by (account-money.ts); soonest to expire first, as listed.
    ...active.flatMap((p): CustomerAttention[] =>
      p.expiresOn <= facts.fortnight ? [{ kind: 'pass_expiring', passId: p.passId, name: p.name, expiresOn: p.expiresOn, sessionsLeft: p.sessionsLeft, sessions: p.sessions }] : []
    ),
    ...running.flatMap((m): CustomerAttention[] => (m.status === 'cancelling' && m.endsOn ? [{ kind: 'membership_cancelling', membershipId: m.membershipId, name: m.name, billing: m.billing, endsOn: m.endsOn }] : [])),
  ]

  return {
    firstName: me.firstName,
    sections: me.sections,
    storeCredit: facts.store_credit,
    memberships: running,
    passes: active,
    attention,
    nextVisit: next && facts.days_away !== null ? { ...next, daysAway: facts.days_away } : null,
    nextEvent: events.upcoming[0] ?? null,
    // Field by field (L-A1): the details read also gives the card's expiry (W92e, for Personal info); Your info shows
    // the brand and last four only, its expiry being the attention item's.
    info: { firstName: details.firstName, lastName: details.lastName, email: details.email, phone: details.phone, address: details.address, card: card ? { brand: card.brand, last4: card.last4 } : null },
    preferences: { emailNews: facts.email_news, textMessages: facts.text_messages, birthdayTreat: facts.birthday_treat, bookingReminders: facts.booking_reminders },
  }
}
