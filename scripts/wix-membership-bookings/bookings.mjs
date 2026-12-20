// Brief W136 (WQ509): the bookings members made on Wix with their membership, made to behave as a membership booking does
// here. The README says what is done to each, and why. This file reads the facts, plans, writes and undoes; index.mjs is
// the command. Counts and ids only: nothing here reads a name, an address or a phone number.
import { randomUUID } from 'node:crypto'
import { FREE_ON_WIX, PAID_WITH_WIX_MEMBERSHIP } from '../import-wix/plan.mjs'

const ACTOR = 'wix-membership-bookings'
export const DONE = 'booking.wix_membership'
export const UNDONE = 'booking.wix_membership_undone'

const LONDON_DAY = "(now() AT TIME ZONE 'Europe/London')::date"
const money = (value) => Math.round(Number(value) * 100)
const pounds = (pence) => (pence / 100).toFixed(2)

/** Nobody else runs an import, or this, at the same time. */
export const holdForWriting = (q) => q.query("SELECT pg_advisory_xact_lock(hashtextextended('wix-import', 0))")

// --- What is there

/** Each place of booking `b`, the booker's first, as the rules read them. */
const SEATS = `(SELECT jsonb_agg(jsonb_build_object('id', g.id, 'price', g.unit_price::text, 'payBy', g.pay_by) ORDER BY g.created_at, g.id) FROM booking_guests g WHERE g.booking_id = b.id)`
const STANDS = `b.id, b.status, b.session_id, b.price_paid::text AS price_paid, b.redemption_source, b.credit_period_id, b.redeemed_membership_id, ${SEATS} AS seats`

/**
 * Every booking from Wix made with a membership or for nothing. `made`: the day it was made on Wix (the import kept it as
 * the day the booker signed). `member`: their membership now, picked as quote_booking picks it (a newest active one with a
 * level, not past its last day). `prices`: each place's price at its session today. The times are London's own digits.
 */
const BOOKINGS_SQL = `
SELECT ${STANDS}, b.customer_id, b.party_size, b.paid_elsewhere, b.refund_owed_amount > 0 AS owed, b.checked_in_at IS NOT NULL AS checked_in,
       b.start_time > (now() AT TIME ZONE 'Europe/London') AT TIME ZONE 'UTC' AS to_come,
       s.type = 'public' AND s.band_id IS NOT NULL AS public,
       (SELECT (g.waiver_accepted_at AT TIME ZONE 'Europe/London')::date::text FROM booking_guests g WHERE g.booking_id = b.id AND g.guest_type = 'account_holder' ORDER BY g.created_at, g.id LIMIT 1) AS made,
       m.id AS member,
       CASE WHEN s.type = 'public' AND s.band_id IS NOT NULL THEN (SELECT jsonb_agg(q.unit_price::text ORDER BY q.seat_no) FROM quote_booking(b.session_id, b.customer_id, b.party_size) q) END AS prices,
       EXISTS (SELECT 1 FROM audit_log a WHERE a.entity_type = 'booking' AND a.entity_id = b.id::text AND a.action = 'booking.cancel' AND a.actor_type = 'customer') AS cancelled_online,
       EXISTS (SELECT 1 FROM order_line_items l WHERE l.booking_id = b.id) OR EXISTS (SELECT 1 FROM addon_order_lines l WHERE l.booking_id = b.id)
         OR EXISTS (SELECT 1 FROM pending_reader_payments p WHERE p.record_id = b.id AND p.status = 'pending') AS paid_here,
       (SELECT a.action FROM audit_log a WHERE a.entity_type = 'booking' AND a.entity_id = b.id::text AND a.action IN ('${DONE}', '${UNDONE}') ORDER BY a.at DESC, a.ctid DESC LIMIT 1) AS last_run
  FROM bookings b
  JOIN sessions s ON s.id = b.session_id
  LEFT JOIN LATERAL (
    SELECT cm.id FROM customer_memberships cm JOIN membership_plans mp ON mp.id = cm.plan_id
     WHERE cm.customer_id = b.customer_id AND cm.subscription_status = 'active' AND (cm.cancel_effective_date IS NULL OR cm.cancel_effective_date >= ${LONDON_DAY}) AND mp.level IS NOT NULL
     ORDER BY cm.created_at DESC LIMIT 1) m ON true
 WHERE b.paid_elsewhere IN ('${PAID_WITH_WIX_MEMBERSHIP}', '${FREE_ON_WIX}')
 ORDER BY b.id`

/** The credit months of those customers' memberships. `remaining` is worked out as everything here works it out. */
const PERIODS_SQL = `
SELECT p.id, p.membership_id, p.period_start::text, p.period_end::text, p.is_unlimited, p.credits_allocated, p.plan_allocated,
       ${LONDON_DAY} BETWEEN p.period_start AND p.period_end AS current,
       p.credits_allocated - (SELECT count(*) FROM bookings b WHERE b.credit_period_id = p.id AND b.redemption_source = 'membership_credit' AND b.status <> 'cancelled')::int AS remaining
  FROM membership_credit_periods p
 WHERE p.membership_id = ANY ($1::uuid[])
 ORDER BY p.membership_id, p.period_start`

/** The whole month before the first one kept that a day falls in, counted back from that month's own first day. */
const EARLIER_MONTH_SQL = `
SELECT (p.period_start - make_interval(months => n))::date::text AS period_start, ((p.period_start - make_interval(months => n - 1))::date - 1)::text AS period_end
  FROM membership_credit_periods p, generate_series(1, 60) n
 WHERE p.id = $1::uuid AND $2::date >= (p.period_start - make_interval(months => n))::date
 ORDER BY n LIMIT 1`

/** Reads it all. With `hold`, no press can change any of it until the run ends (in the rules' own order of locks). */
export async function readFacts(q, { hold = false } = {}) {
  const which = `SELECT id FROM bookings WHERE paid_elsewhere IN ('${PAID_WITH_WIX_MEMBERSHIP}', '${FREE_ON_WIX}')`
  const theirs = `SELECT id FROM customer_memberships WHERE customer_id IN (SELECT customer_id FROM bookings WHERE id IN (${which}))`
  if (hold) {
    await q.query(`${which} ORDER BY id FOR UPDATE`)
    await q.query(`SELECT id FROM membership_credit_periods WHERE membership_id IN (${theirs}) ORDER BY id FOR UPDATE`)
    await q.query(`${theirs} ORDER BY id FOR NO KEY UPDATE`)
  }
  const memberships = (await q.query(theirs)).map((row) => row.id)
  const bookings = await q.query(BOOKINGS_SQL)
  const periods = await q.query(PERIODS_SQL, [memberships])
  /** The earlier months asked for, by "first month kept, day made". */
  const earlier = new Map()
  for (const booking of bookings) {
    const first = periods.find((one) => one.membership_id === booking.member)
    if (!first || booking.made === null || booking.made >= first.period_start) continue
    const key = `${first.id} ${booking.made}`
    if (!earlier.has(key)) earlier.set(key, (await q.query(EARLIER_MONTH_SQL, [first.id, booking.made]))[0] ?? null)
  }
  return { bookings, periods, memberships, earlier }
}

// --- What to do

/** Why a booking is left exactly as it is, in the report's words. */
export const LEFT = {
  done: 'done by an earlier run',
  staff: 'cancelled, but not by the customer online',
  started: 'the session has started',
  private: 'a private session',
  status: 'not confirmed',
  changed: 'money, a credit or an add-on has been put on it here since, or it is checked in',
  guests: 'cancelled online with guests on it',
  no_month: 'no credit month to link it to',
}

const asImported = (booking) =>
  booking.redemption_source === 'paid' && booking.credit_period_id === null && booking.redeemed_membership_id === null && money(booking.price_paid) === 0 && !booking.owed && !booking.checked_in && !booking.paid_here &&
  (booking.seats ?? []).length === booking.party_size && booking.seats.every((seat) => seat.payBy === 'paid' && seat.price !== null && money(seat.price) === 0)

/** One of LEFT, or null when the booking is to be changed. */
function whyLeft(booking) {
  if (booking.last_run === DONE) return 'done'
  const cancelled = booking.status === 'cancelled'
  if (cancelled && !booking.cancelled_online) return 'staff'
  if (!cancelled && !booking.to_come) return 'started'
  if (!booking.public) return 'private'
  if (!cancelled && booking.status !== 'confirmed') return 'status'
  if (!asImported(booking)) return 'changed'
  if (cancelled && booking.party_size > 1) return 'guests'
  return null
}

/**
 * The plan: nothing is written here.
 * - `link`: on the membership's credit. Its month is the one the booking was made in, and that month's allowance goes up by
 *   one with it: Wix's "sessions left" had already left these sessions out, so the allowance and what is used rise together
 *   and nobody's credits left move. A guest's place is priced at its session's band, and counted as paid.
 * - `back`: one cancelled online before this. The same, and as a cancelled booking uses nothing, the member has one more.
 * - `unprice`: nobody's membership covers it now: its places have no price.
 */
export function planOf(facts) {
  /** @type {{ bookings: any[], left: Record<string, number>, months: any[] }} */
  const plan = { bookings: [], left: {}, months: [] }
  for (const booking of facts.bookings) {
    const cancelled = booking.status === 'cancelled'
    const why = whyLeft(booking)
    if (why) {
      plan.left[why] = (plan.left[why] ?? 0) + 1
      continue
    }
    const member = booking.paid_elsewhere === PAID_WITH_WIX_MEMBERSHIP ? booking.member : null
    if (member === null) {
      // Nothing comes back for a cancelled one: it was nobody's credit.
      if (cancelled) plan.left.staff = (plan.left.staff ?? 0) + 1
      else plan.bookings.push({ booking, kind: 'unprice', period: null, seats: booking.seats.map((seat) => ({ ...seat, price: null })), price_paid: booking.price_paid })
      continue
    }
    const period = monthOf(facts, plan, booking)
    if (!period) {
      plan.left.no_month = (plan.left.no_month ?? 0) + 1
      continue
    }
    const seats = booking.seats.map((seat, i) => ({ ...seat, price: pounds(money(booking.prices[i])), payBy: i === 0 ? 'membership_credit' : 'paid' }))
    plan.bookings.push({ booking, kind: cancelled ? 'back' : 'link', period, seats, price_paid: pounds(seats.slice(1).reduce((sum, seat) => sum + money(seat.price), 0)) })
  }
  return plan
}

/** The credit month the booking was made in: one the membership has, or the ended one before them, which is added once. */
function monthOf(facts, plan, booking) {
  if (booking.made === null) return null
  const covers = (one) => one.membership_id === booking.member && booking.made >= one.period_start && booking.made <= one.period_end
  const kept = facts.periods.find(covers) ?? plan.months.find(covers)
  if (kept) return kept
  const first = facts.periods.find((one) => one.membership_id === booking.member)
  const month = first && facts.earlier.get(`${first.id} ${booking.made}`)
  if (!month) return null
  const added = { id: randomUUID(), membership_id: booking.member, ...month, is_unlimited: first.is_unlimited, plan_allocated: null, current: false, added: true }
  plan.months.push(added)
  return added
}

// --- Writing it

const each = async (q, text, rows, ...more) => (rows.length === 0 ? 0 : (await q.query(text, [JSON.stringify(rows), ...more])).length)
const expect = (what, wrote, planned) => {
  if (wrote !== planned) throw new Error(`${what}: ${wrote} written of ${planned}. Nothing was changed.`)
}

const MONTHS_SQL = `
INSERT INTO membership_credit_periods (id, membership_id, period_start, period_end, credits_allocated, is_unlimited)
SELECT r.id, r.membership_id, r.period_start, r.period_end, 0, r.is_unlimited
  FROM jsonb_to_recordset($1::text::jsonb) AS r(id uuid, membership_id uuid, period_start date, period_end date, is_unlimited boolean)
RETURNING id`
const ALLOWANCE_SQL = `
UPDATE membership_credit_periods p SET credits_allocated = p.credits_allocated + r.n
  FROM jsonb_to_recordset($1::text::jsonb) AS r(id uuid, n int)
 WHERE p.id = r.id AND NOT p.is_unlimited
RETURNING p.id`
const BOOKING_SQL = `
UPDATE bookings b SET redemption_source = r.redemption_source, credit_period_id = r.credit_period_id, price_paid = r.price_paid, updated_at = now()
  FROM jsonb_to_recordset($1::text::jsonb) AS r(id uuid, redemption_source text, credit_period_id uuid, price_paid numeric)
 WHERE b.id = r.id
RETURNING b.id`
const SEAT_SQL = `
UPDATE booking_guests g SET unit_price = r.price, pay_by = r."payBy"
  FROM jsonb_to_recordset($1::text::jsonb) AS r(id uuid, price numeric, "payBy" text)
 WHERE g.id = r.id
RETURNING g.id`
const AUDIT_SQL = `
INSERT INTO audit_log (actor_type, actor_id, action, entity_type, entity_id, request_id, details)
SELECT 'system', '${ACTOR}', $3::text, 'booking', r.id, $2::text, r.details FROM jsonb_to_recordset($1::text::jsonb) AS r(id text, details jsonb)
RETURNING id`

/** How a booking stands: what the undo puts back, and what it checks nobody has touched since. */
const standing = ({ status, session_id, price_paid, redemption_source, credit_period_id, redeemed_membership_id, seats }) => ({ status, session_id, price_paid, redemption_source, credit_period_id, redeemed_membership_id, seats })

/** Adds up how many of `list` each credit month takes. */
const perMonth = (list, month) => {
  const counts = new Map()
  for (const one of list) counts.set(month(one), (counts.get(month(one)) ?? 0) + 1)
  return counts
}

/** Every credit month's sessions left must have moved by exactly `moved` (a map by month), and no other. */
async function sameCredits(q, facts, moved) {
  const before = new Map(facts.periods.map((one) => [one.id, one.remaining]))
  for (const one of await q.query(PERIODS_SQL, [facts.memberships])) {
    // An Unlimited month counts nothing: no allowance, so "left" only says how many are booked on it.
    if (one.is_unlimited) continue
    if (one.remaining !== (before.get(one.id) ?? 0) + (moved.get(one.id) ?? 0)) throw new Error('Somebody’s credits left would have changed. Nothing was changed.')
  }
}

/** Writes the plan. `q` is inside one transaction, with readFacts' locks held. Answers the run's id, for the undo. */
export async function writePlan(q, facts, plan) {
  const runId = randomUUID()
  const linked = plan.bookings.filter((one) => one.period !== null)
  expect('credit months', await each(q, MONTHS_SQL, plan.months), plan.months.length)
  const counted = linked.filter((one) => !one.period.is_unlimited)
  const allowance = [...perMonth(counted, (one) => one.period.id)].map(([id, n]) => ({ id, n }))
  expect('allowances', await each(q, ALLOWANCE_SQL, allowance), allowance.length)
  const after = (one) => ({ ...one.booking, price_paid: one.price_paid, seats: one.seats, ...(one.period ? { redemption_source: 'membership_credit', credit_period_id: one.period.id } : {}) })
  expect('bookings', await each(q, BOOKING_SQL, linked.map(after)), linked.length)
  const seats = plan.bookings.flatMap((one) => one.seats)
  expect('places', await each(q, SEAT_SQL, seats), seats.length)
  const lines = plan.bookings.map((one) => ({
    id: one.booking.id,
    details: {
      kind: one.kind,
      before: standing(one.booking),
      after: standing(after(one)),
      ...(one.period ? { monthAdded: one.period.added === true, unlimited: one.period.is_unlimited, planAllocated: one.period.plan_allocated } : {}),
    },
  }))
  expect('audit rows', await each(q, AUDIT_SQL, lines, runId, DONE), lines.length)
  await sameCredits(q, facts, perMonth(counted.filter((one) => one.kind === 'back'), (one) => one.period.id))
  return runId
}

// --- The report

const people = (list) => new Set(list.map((one) => one.booking.customer_id)).size

/** Counts only. */
export function reportOf(facts, plan, runId) {
  const of = (kind) => plan.bookings.filter((one) => one.kind === kind)
  const [link, back, unprice] = [of('link'), of('back'), of('unprice')]
  const guests = link.flatMap((one) => one.seats.slice(1))
  const earlier = link.filter((one) => !one.period.current)
  const lines = [
    runId ? `Written. The run’s id, for the undo: ${runId}` : 'A dry run: nothing was written.',
    '',
    `Bookings from Wix made with a membership, or with nothing to pay: ${facts.bookings.length}`,
    `- put on the member’s credits: ${link.length} (${people(link)} people), ${link.filter((one) => one.period.is_unlimited).length} of them Unlimited`,
    `    made in a credit month that has ended, so a cancel gives nothing to use: ${earlier.length} (ended months added: ${plan.months.length})`,
    `    guests’ places priced at their session’s band, as paid: ${guests.length} (£${pounds(guests.reduce((sum, seat) => sum + money(seat.price), 0))} in all)`,
    `- cancelled online already, the credit given back: ${back.length} (${people(back)} people), ${back.filter((one) => one.period.current).length} of them to use now`,
    `- no membership now, so the places have no price: ${unprice.length} (${people(unprice)} people, ${unprice.flatMap((one) => one.seats).length} places)`,
    ...Object.entries(LEFT).filter(([why]) => plan.left[why]).map(([why, words]) => `- left alone, ${words}: ${plan.left[why]}`),
    '',
    `Credits left: the same for every member${back.length ? `, but for the ${back.filter((one) => !one.period.is_unlimited).length} given back` : ''}.`,
    '',
  ]
  return lines.join('\n')
}

// --- The undo

const DONE_SQL = `SELECT a.entity_id AS id, a.details FROM audit_log a WHERE a.action = '${DONE}' AND a.request_id = $1::text ORDER BY a.entity_id`
const STANDS_SQL = `SELECT ${STANDS}, b.customer_id,
       (SELECT a.action FROM audit_log a WHERE a.entity_type = 'booking' AND a.entity_id = b.id::text AND a.action IN ('${DONE}', '${UNDONE}') ORDER BY a.at DESC, a.ctid DESC LIMIT 1) AS last_run
  FROM bookings b WHERE b.id = ANY ($1::uuid[])`
const same = (one, other) => JSON.stringify(sorted(one)) === JSON.stringify(sorted(other))
const sorted = (value) =>
  Array.isArray(value) ? value.map(sorted) : value !== null && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])])) : value

/** Why the undo leaves a booking as it is now, in the report's words. */
export const KEPT = {
  undone: 'undone already',
  changed: 'moved, cancelled or changed since, so it stays as it is now',
  plan: 'its credit month has changed plan since',
  spent: 'the credit given back has been used',
}

/**
 * Puts every booking of a run back as it was, but for one somebody has changed since: that one stays, its credit with it.
 * `q` is inside one transaction, with readFacts' locks held when writing.
 */
export async function undoRun(q, facts, runId, { write }) {
  const run = await q.query(DONE_SQL, [runId])
  if (run.length === 0) throw new Error('No run has that id.')
  const now = new Map((await q.query(STANDS_SQL, [run.map((one) => one.id)])).map((row) => [row.id, row]))
  const months = new Map(facts.periods.map((one) => [one.id, { ...one }]))
  const kept = {}
  const back = []
  for (const one of run) {
    const { kind, after, unlimited, planAllocated } = one.details
    const row = now.get(one.id)
    const month = after.credit_period_id === null ? null : months.get(after.credit_period_id)
    const counts = kind === 'back' && month && !month.is_unlimited
    const why =
      row?.last_run === UNDONE ? 'undone'
      : !row || !same(standing(row), after) ? 'changed'
      : month === undefined || (month && (month.is_unlimited !== unlimited || month.plan_allocated !== planAllocated)) ? 'plan'
      : counts && month.remaining < 1 ? 'spent'
      : null
    if (why) {
      kept[why] = (kept[why] ?? 0) + 1
      continue
    }
    if (counts) month.remaining -= 1
    back.push({ ...one, month })
  }
  if (write && back.length > 0) {
    const restored = back.map((one) => ({ id: one.id, ...one.details.before }))
    expect('bookings', await each(q, BOOKING_SQL, restored), back.length)
    const seats = restored.flatMap((one) => one.seats)
    expect('places', await each(q, SEAT_SQL, seats), seats.length)
    const counted = back.filter((one) => one.month && !one.month.is_unlimited)
    const allowance = [...perMonth(counted, (one) => one.month.id)].map(([id, n]) => ({ id, n: -n }))
    expect('allowances', await each(q, ALLOWANCE_SQL, allowance), allowance.length)
    const given = perMonth(counted.filter((one) => one.details.kind === 'back'), (one) => one.month.id)
    await sameCredits(q, facts, new Map([...given].map(([id, n]) => [id, -n])))
    const added = [...new Set(run.filter((one) => one.details.monthAdded).map((one) => one.details.after.credit_period_id))]
    await q.query('DELETE FROM membership_credit_periods p WHERE p.id = ANY ($1::uuid[]) AND p.credits_allocated = 0 AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.credit_period_id = p.id)', [added])
    expect('audit rows', await each(q, AUDIT_SQL, back.map((one) => ({ id: one.id, details: { run: runId } })), runId, UNDONE), back.length)
  }
  return [
    write ? 'Undone.' : 'A dry run of the undo: nothing was written.',
    '',
    `Bookings the run changed: ${run.length}`,
    `- put back as they were: ${back.length}`,
    ...Object.entries(KEPT).filter(([why]) => kept[why]).map(([why, words]) => `- left, ${words}: ${kept[why]}`),
    '',
  ].join('\n')
}
