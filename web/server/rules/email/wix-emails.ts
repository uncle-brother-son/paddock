// Brief W110 (items 7 and 8): the emails to the members and pass holders who came from Wix, written into the outbox by the
// 5-minute schedule (due-emails.ts runs these statements with its own), and what holds every email about an imported
// membership or pass until Wayne has approved the words.
//
// The switch is `email_settings.wix_emails` (migration 055), off by default.
//  - Off: none of the three is written, and whatever else an imported membership or pass owes (a payment that failed, bookings
//    to pay for, a receipt, a pass running out...) waits in the outbox, unsent and untried (WIX_HOLD_SQL, asked as a row is
//    claimed). Held, not lost: turned on, each goes, and one that is no longer so by then sends nothing, as any email does.
//  - On: `wix_membership`, once for each membership still waiting for a card, or ending; `wix_card_reminder`, from 09:00 three
//    days before its payment and on the day itself, while it still has none; `wix_pass`, once for each pass with sessions left.
// compose-wix.ts says what each one is. Nothing is sent to the people with imported gift cards, nor about an imported booking
// but one (W114, WQ387): a booking the import moved to a time the new timetable has is owed `booking_moved`, once, from the
// import's own row for it (`import_rows.details`: `movedFrom`, `to`). It is written only with the switch on, as the three are.
import { EMAIL_GIVEN, KIND_LIVE } from './sql'
import { CARD_BEING_SET_UP_SQL, WAITING_SQL } from '@/server/rules/memberships/waiting-sql'
import { londonIso } from '@/server/rules/shop/events'

/** On a `wix_card_reminder` row: the payment day it is about ("2026-12-30"). */
export interface CardReminderFacts {
  on: string
}

/** How many days before the payment the first reminder goes. The second goes on the day. */
export const CARD_REMINDER_DAYS = 3

const TODAY = "(now() AT TIME ZONE 'Europe/London')::date"
const MORNING = "EXTRACT(hour FROM now() AT TIME ZONE 'Europe/London') >= 9"
/** The switch is on. W110b: the three days a member with no card is given wait for it too (memberships/waiting-for-card.ts). */
export const WIX_EMAILS_ON_SQL = 'COALESCE((SELECT bool_or(s.wix_emails) FROM email_settings s), false)'
const ON_SQL = WIX_EMAILS_ON_SQL
const REACHABLE = `c.closed_at IS NULL AND ${EMAIL_GIVEN('c.email')}`

const FROM_WIX = (subject: string): string => `(EXISTS (SELECT 1 FROM customer_memberships wm WHERE wm.id = ${subject} AND wm.wix_order_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM customer_session_passes wp WHERE wp.id = ${subject} AND wp.wix_order_id IS NOT NULL))`
/** A booking nobody paid for in time after an imported membership's payment failed: the booker's email, and each guest's. */
const LAPSED_WITH_IT = (x: string): string => `(${x}.details->>'by' IS NOT DISTINCT FROM 'lapse' AND EXISTS (
       SELECT 1 FROM bookings wb JOIN customer_memberships wm ON wm.id = wb.redeemed_membership_id AND wm.wix_order_id IS NOT NULL
        WHERE wb.id = ${x}.subject_id OR wb.id = (SELECT wg.booking_id FROM booking_guests wg WHERE wg.id = ${x}.subject_id)))`

/** Whether the outbox row `x` waits for the switch: it is about a membership or a pass from Wix, and the switch is off. */
export const WIX_HOLD_SQL = (x: string): string => `(NOT ${ON_SQL} AND (${x}.kind IN ('wix_membership', 'wix_card_reminder', 'wix_pass') OR ${FROM_WIX(`${x}.subject_id`)} OR ${LAPSED_WITH_IT(x)}))`
/** Whether the club is told of the imported membership `m`'s late payment: not before its member has been told anything. */
export const WIX_TOLD_SQL = (m: string): string => `(${m}.wix_order_id IS NULL OR ${ON_SQL})`

const INSERT = 'INSERT INTO email_outbox (key, kind, order_id, subject_id, recipient, details)'
const ONCE = 'ON CONFLICT (key) DO NOTHING RETURNING key'

const MEMBERSHIP_SQL = `
${INSERT}
SELECT 'wix_membership:' || m.id, 'wix_membership', NULL::uuid, m.id, btrim(c.email), '{}'::jsonb
  FROM customer_memberships m
  JOIN customers c ON c.id = m.customer_id
 WHERE ${ON_SQL} AND (${WAITING_SQL('m')}
        OR (m.wix_order_id IS NOT NULL AND m.stripe_subscription_id IS NULL AND m.subscription_status = 'active' AND m.cancel_effective_date >= ${TODAY}))
   AND ${REACHABLE} AND ${KIND_LIVE('wix_membership')}
${ONCE}`

/** Not on the day the first email went: that one has just said the same. */
const CARD_REMINDER_SQL = `
${INSERT}
SELECT 'wix_card_reminder:' || m.id || ':' || to_char(m.next_renewal_date, 'YYYY-MM-DD') || ':' || (m.next_renewal_date - ${TODAY}), 'wix_card_reminder', NULL::uuid, m.id, btrim(c.email),
       jsonb_build_object('cardReminder', jsonb_build_object('on', to_char(m.next_renewal_date, 'YYYY-MM-DD')))
  FROM customer_memberships m
  JOIN customers c ON c.id = m.customer_id
 WHERE ${ON_SQL} AND ${WAITING_SQL('m')} AND NOT ${CARD_BEING_SET_UP_SQL('m')} AND m.next_renewal_date - ${TODAY} IN (0, ${CARD_REMINDER_DAYS}) AND ${MORNING}
   AND NOT EXISTS (SELECT 1 FROM email_outbox x WHERE x.key = 'wix_membership:' || m.id AND (x.created_at AT TIME ZONE 'Europe/London')::date = ${TODAY})
   AND ${REACHABLE} AND ${KIND_LIVE('wix_card_reminder')}
${ONCE}`

const PASS_SQL = `
${INSERT}
SELECT 'wix_pass:' || p.id, 'wix_pass', NULL::uuid, p.id, btrim(c.email), '{}'::jsonb
  FROM customer_session_passes p
  JOIN customers c ON c.id = p.customer_id
 WHERE ${ON_SQL} AND p.wix_order_id IS NOT NULL AND p.sessions_remaining > 0 AND p.expiry_date >= ${TODAY}
   AND ${REACHABLE} AND ${KIND_LIVE('wix_pass')}
${ONCE}`

/**
 * W114: a booking the import moved, while it is still where the import put it and still to come: one cancelled or moved on
 * since has an email of its own. `from` is null (the time it had was Wix's, with no session here), so `wasAt` says when it
 * was. No guest is written to: Wix gave the import no guest's address, so one with an address was added here, and was
 * invited to the new time.
 */
const MOVED_SQL = `
${INSERT}
SELECT 'booking_moved:' || b.id || ':wix', 'booking_moved', NULL::uuid, b.id, btrim(c.email),
       jsonb_build_object('by', 'wix', 'move', jsonb_build_object('to', b.session_id, 'from', NULL, 'wasAt', ${londonIso("((r.details->>'movedFrom')::timestamp AT TIME ZONE 'UTC')")}, 'paid', '0.00', 'storeCredit', '0.00', 'credit', NULL))
  FROM import_rows r
  JOIN bookings b ON b.id = r.entity_id
  JOIN customers c ON c.id = b.customer_id
 WHERE ${ON_SQL} AND r.kind = 'booking' AND r.details->>'movedFrom' IS NOT NULL AND r.details->>'to' = b.session_id::text
   AND b.status <> 'cancelled' AND (b.start_time AT TIME ZONE 'UTC') > (now() AT TIME ZONE 'Europe/London')
   AND ${REACHABLE} AND ${KIND_LIVE('booking_moved')}
${ONCE}`

/** In this order: the reminder looks for the first email. */
export const WIX_EMAILS: ReadonlyArray<{ kind: string; sql: string }> = [
  { kind: 'wix_membership', sql: MEMBERSHIP_SQL },
  { kind: 'wix_card_reminder', sql: CARD_REMINDER_SQL },
  { kind: 'wix_pass', sql: PASS_SQL },
  { kind: 'booking_moved', sql: MOVED_SQL },
]
