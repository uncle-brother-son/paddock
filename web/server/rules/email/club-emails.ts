// Brief W104 (items 15 to 17): the club's own emails, written into the outbox (outbox.ts) by the 5-minute schedule
// (scheduled.ts), beside the customers' (due-emails.ts). All go to the club's address (STAFF_ORDERS_EMAIL). compose-club.ts
// says what is in each, from the database as it is when it is sent: a row here keeps ids only, never a name.
//
//  - `staff_daily_summary:<day>`: the next day, from 18:00 London's time the evening before. A run that was missed still
//    owes it, until 09:00 on the day itself. One a day, on a day with nothing booked too.
//  - `staff_alert:<problem>:<what>`: something that needs a person, once; and `...:again`, once more, if it is still so a
//    day later. What is wrong is what the staff app's own lists already find (orders/stuck-list.ts, and the overdue
//    memberships of Overview's payment list). One check is new, because none existed: Stripe's notices not arriving at all
//    (`webhook_quiet`).
//  - `staff_new_booking:<booking>`: each private hire and event booking, from the website and the desk alike, unless the
//    club has turned them off (`email_settings.new_booking_emails`; the staff app's Pricing page). Never one brought from Wix
//    (W110), which the club has had since it was made there. Turned on again, only
//    the ones made from then on.
//
// Nothing from before migration 053 was applied, as due-emails.ts; without it nothing here is read or written.
import 'server-only'
import type { Db, Queryable } from '@/server/db'
import { BOOKING_NOT_UNPAID_SQL, EVENT_BOOKING_NOT_UNPAID_SQL } from '@/server/rules/customer/sign-in'
import { CHANGED_ELSEWHERE } from '@/server/rules/orders/changed-elsewhere'
import { stuckList } from '@/server/rules/orders/stuck-list'
import { emailSettingsThere, faultOf, LOOK_BACK_DAYS, type DueEmails } from './due-emails'
import { KIND_LIVE } from './sql'
import { WIX_TOLD_SQL } from './wix-emails'

/** On a `staff_daily_summary` row: the day it is about ("2026-12-17"). */
export interface SummaryFacts {
  day: string
}

/** What an alert can be about. */
export const CLUB_PROBLEMS = ['membership_overdue', 'order_stuck', 'reader_refund', 'webhook_error', 'webhook_quiet', 'email_given_up'] as const
export type ClubProblem = (typeof CLUB_PROBLEMS)[number]

/** On a `staff_alert` row: the problem, what it is about (an id, or the moment it began), and whether it is the reminder. */
export interface AlertFacts {
  problem: ClubProblem
  id: string
  again: boolean
}

/** On a `staff_new_booking` row: a private hire (a session booking) or an event booking. */
export interface NewBookingFacts {
  of: 'private' | 'event'
}

export const SUMMARY_HOUR = 18
/** The morning hour after which a missed summary is of no use. */
export const SUMMARY_TOO_LATE_HOUR = 9
/** How long an order waits for its payment before the club is told. */
export const ORDER_STUCK_MINUTES = 60
/** How long a problem stays open before the one reminder. */
export const REMIND_AFTER_HOURS = 24

const LONDON = "(now() AT TIME ZONE 'Europe/London')"

const SUMMARY_SQL = `
WITH due AS (
  SELECT CASE WHEN EXTRACT(hour FROM ${LONDON}) >= ${SUMMARY_HOUR} THEN ${LONDON}::date + 1
              WHEN EXTRACT(hour FROM ${LONDON}) < ${SUMMARY_TOO_LATE_HOUR} THEN ${LONDON}::date END AS day
)
INSERT INTO email_outbox (key, kind, details)
SELECT 'staff_daily_summary:' || to_char(d.day, 'YYYY-MM-DD'), 'staff_daily_summary', jsonb_build_object('summary', jsonb_build_object('day', to_char(d.day, 'YYYY-MM-DD')))
  FROM due d
 WHERE d.day IS NOT NULL AND ${KIND_LIVE('staff_daily_summary')}
ON CONFLICT (key) DO NOTHING
RETURNING key`

/** New bookings are told of from when the club last turned them on, and no further back than any other email looks. */
const NEW_SINCE = `(SELECT GREATEST(s.emails_from, s.new_booking_emails_from, now() - interval '${LOOK_BACK_DAYS} days') FROM email_settings s WHERE s.new_booking_emails)`

const NEW_BOOKINGS_SQL = `
INSERT INTO email_outbox (key, kind, order_id, subject_id, details)
SELECT 'staff_new_booking:' || b.id, 'staff_new_booking', NULL::uuid, b.id, '{"newBooking": {"of": "private"}}'::jsonb
  FROM bookings b
  JOIN sessions s ON s.id = b.session_id
 WHERE s.type = 'private' AND b.wix_booking_id IS NULL AND b.created_at > ${NEW_SINCE} AND b.status NOT IN ('pending', 'cancelled') AND ${BOOKING_NOT_UNPAID_SQL} AND ${KIND_LIVE('staff_new_booking')}
UNION ALL
SELECT 'staff_new_booking:' || eb.id, 'staff_new_booking', NULL::uuid, eb.id, '{"newBooking": {"of": "event"}}'::jsonb
  FROM event_bookings eb
 WHERE eb.created_at > ${NEW_SINCE} AND eb.status NOT IN ('pending', 'cancelled') AND ${EVENT_BOOKING_NOT_UNPAID_SQL} AND ${KIND_LIVE('staff_new_booking')}
ON CONFLICT (key) DO NOTHING
RETURNING key`

/** A membership (`m`) whose payment is more than a day late: it was due the day before yesterday, or earlier. */
export const OVERDUE_SQL = `m.subscription_status = 'past_due' AND m.next_renewal_date < ${LONDON}::date - 1`
const OVERDUE_MEMBERSHIPS_SQL = `SELECT m.id || ':' || m.next_renewal_date AS id FROM customer_memberships m WHERE ${OVERDUE_SQL} AND ${WIX_TOLD_SQL('m')} ORDER BY m.next_renewal_date, m.id`

/**
 * Stripe's notices aren't arriving: a membership's payment day went by more than a day ago with neither a payment nor a
 * failure recorded, and no notice of any kind has come for a day. `since`: when the last one came ("never": none has).
 */
const WEBHOOK_QUIET_SQL = `
SELECT COALESCE(to_char(max(w.received_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), 'never') AS since
  FROM stripe_webhook_events w
HAVING COALESCE(max(w.received_at) < now() - interval '1 day', true)
   AND EXISTS (SELECT 1 FROM customer_memberships m
                WHERE m.subscription_status = 'active' AND m.stripe_subscription_id IS NOT NULL AND m.next_renewal_date < ${LONDON}::date - 1
                  AND (m.cancel_effective_date IS NULL OR m.cancel_effective_date >= m.next_renewal_date))`

/** An email the Worker gave up on, but never an alert of its own: one that can't be sent would owe another for ever. */
const GIVEN_UP_SQL = `
SELECT x.id FROM email_outbox x
 WHERE x.given_up_at > (SELECT GREATEST(s.emails_from, now() - interval '${LOOK_BACK_DAYS} days') FROM email_settings s) AND x.kind <> 'staff_alert'
 ORDER BY x.given_up_at, x.id`

export interface OpenProblem {
  problem: ClubProblem
  id: string
}

/** Everything wrong now that the club is told of. Each read on its own, so one that fails hides only itself. */
export async function openProblems(db: Queryable): Promise<{ problems: OpenProblem[]; failed: DueEmails['failed'] }> {
  const problems: OpenProblem[] = []
  const failed: DueEmails['failed'] = []
  const read = async (what: string, find: () => Promise<OpenProblem[]>): Promise<void> => {
    try {
      problems.push(...(await find()))
    } catch (err) {
      failed.push(faultOf(`staff_alert (${what})`, err))
    }
  }
  await read('memberships', async () => (await db.query<{ id: string }>(OVERDUE_MEMBERSHIPS_SQL)).map((row) => ({ problem: 'membership_overdue', id: row.id })))
  await read('stuck list', async () => {
    const list = await stuckList(db, { olderThanMinutes: ORDER_STUCK_MINUTES })
    return [
      // An order changed in Stripe or by hand since has a line of its own on the Orders page, and isn't waiting.
      ...list.checkout.filter((item) => item.reason !== CHANGED_ELSEWHERE).map((item): OpenProblem => ({ problem: 'order_stuck', id: item.orderId })),
      ...list.refunds.filter((item) => item.state === 'failed').map((item): OpenProblem => ({ problem: 'reader_refund', id: item.paymentIntentId })),
      ...(list.webhook && list.webhook.oldestAt ? [{ problem: 'webhook_error' as const, id: list.webhook.oldestAt }] : []),
    ]
  })
  await read('webhook quiet', async () => (await db.query<{ since: string }>(WEBHOOK_QUIET_SQL)).map((row) => ({ problem: 'webhook_quiet', id: row.since })))
  await read('emails', async () => (await db.query<{ id: string }>(GIVEN_UP_SQL)).map((row) => ({ problem: 'email_given_up', id: row.id })))
  return { problems, failed }
}

/**
 * One alert: `$1` the problem, `$2` what it is about, `$3` whether it can be told of again (an email given up can't: it
 * never stops being so). The first time, its own row; a day after that one, the reminder; after that, nothing.
 * A webhook in error is one problem however its oldest notice changes (`$4`): no second within a day of any other.
 */
const ALERT_SQL = `
WITH told AS (
  SELECT x.created_at FROM email_outbox x WHERE x.key = 'staff_alert:' || $1::text || ':' || $2::text
), next AS (
  SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM told) THEN ''
              WHEN $3::boolean AND EXISTS (SELECT 1 FROM told WHERE created_at <= now() - interval '${REMIND_AFTER_HOURS} hours') THEN ':again' END AS suffix
)
INSERT INTO email_outbox (key, kind, details)
SELECT 'staff_alert:' || $1::text || ':' || $2::text || n.suffix, 'staff_alert',
       jsonb_build_object('alert', jsonb_build_object('problem', $1::text, 'id', $2::text, 'again', n.suffix = ':again'))
  FROM next n
 WHERE n.suffix IS NOT NULL AND ${KIND_LIVE('staff_alert')}
   AND NOT ($4::boolean AND n.suffix = '' AND EXISTS (SELECT 1 FROM email_outbox x WHERE x.kind = 'staff_alert' AND x.details->'alert'->>'problem' = $1::text AND x.created_at > now() - interval '${REMIND_AFTER_HOURS} hours'))
ON CONFLICT (key) DO NOTHING
RETURNING key`

/** The 5-minute schedule's emails to the club: every one owed now, written into the outbox. */
export async function queueClubEmails(db: Db): Promise<DueEmails> {
  if (!(await emailSettingsThere(db))) return { ran: false, keys: [], failed: [] }
  const run: DueEmails = { ran: true, keys: [], failed: [] }
  for (const [kind, sql] of [
    ['staff_daily_summary', SUMMARY_SQL],
    ['staff_new_booking', NEW_BOOKINGS_SQL],
  ] as const) {
    try {
      run.keys.push(...(await db.query<{ key: string }>(sql)).map((row) => row.key))
    } catch (err) {
      run.failed.push(faultOf(kind, err))
    }
  }
  const { problems, failed } = await openProblems(db)
  run.failed.push(...failed)
  for (const { problem, id } of problems) {
    try {
      run.keys.push(...(await db.query<{ key: string }>(ALERT_SQL, [problem, id, problem !== 'email_given_up', problem === 'webhook_error'])).map((row) => row.key))
    } catch (err) {
      run.failed.push(faultOf('staff_alert', err))
    }
  }
  return run
}
