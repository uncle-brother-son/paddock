// Brief W110: what the import reads from the database, what it writes, and the undo. Every function takes something with
// `query(sql, params)` (the tool's own connection, or a test's), inside a transaction the caller opened: the import is all
// there or not there at all, and so is its undo.
//
// It never calls Stripe, Klaviyo or the email sender, and writes nothing into either outbox that could be sent. W114: a
// booking it moves to a new time is owed the "booking moved" email. Its row here says so (`movedFrom`, `to`), and the Worker
// writes the email from that once `email_settings.wix_emails` is on (email/wix-emails.ts), as it does the other Wix emails.
import { codeKey } from './files.mjs'
import { NINETY, NINETY_IN_REHEARSAL, startsOf } from './plan.mjs'

const CHUNK = 400
const chunks = (rows) => Array.from({ length: Math.ceil(rows.length / CHUNK) }, (_, i) => rows.slice(i * CHUNK, (i + 1) * CHUNK))
/** A statement over rows sent as one JSON document, a few hundred at a time; answers how many rows it wrote. */
async function each(q, sql, rows, ...more) {
  let written = 0
  for (const part of chunks(rows)) written += (await q.query(sql, [JSON.stringify(part), ...more])).length
  return written
}
function expect(what, written, wanted) {
  if (written !== wanted) throw new Error(`${what}: ${written} written, not ${wanted}. Nothing has been kept.`)
}

const LONDON_TODAY = "(now() AT TIME ZONE 'Europe/London')::date"
/** Now as the sessions store their times: London's wall clock, labelled UTC. */
const WALL_NOW = "((now() AT TIME ZONE 'Europe/London') AT TIME ZONE 'UTC')"
export const DIGITS = (column) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`
const LIVE_BOOKING = "('pending', 'confirmed', 'payment_needed')"
/** Whether the session `s` has somebody on it: what Block Session refuses for (sessions/admin.ts), or places counted on it. */
const IN_USE_SESSION = `(s.total_booked > 0 OR EXISTS (SELECT 1 FROM bookings b WHERE b.session_id = s.id AND b.status <> 'cancelled')
  OR EXISTS (SELECT 1 FROM pending_reader_payments p WHERE p.status = 'pending' AND p.flow = 'move' AND p.snapshot->>'old_session_id' = s.id::text))`

/** Whether migration 055 is applied: without it there is nothing to write into, and a dry run still works. */
export async function migrationApplied(q) {
  const [row] = await q.query("SELECT to_regclass('public.import_rows') IS NOT NULL AS there")
  return row.there === true
}

/** One import, or undo, at a time; and no session, band window or booking changed under it while it works. */
export async function holdForWriting(q) {
  await q.query("SELECT pg_advisory_xact_lock(hashtextextended('wix-import', 0))")
  await q.query('SELECT 1 FROM session_bands ORDER BY id FOR SHARE')
  await q.query(`SELECT id FROM sessions WHERE start_time > ${WALL_NOW} ORDER BY id FOR UPDATE`)
}

/** Everything the planner needs to know of the database, as it is now. */
export async function readFacts(q, files) {
  const there = await migrationApplied(q)
  const [clock] = await q.query(`SELECT (extract(epoch FROM now()) * 1000)::bigint::text AS now, ${LONDON_TODAY}::text AS today`)
  const imported = new Map()
  if (there) for (const row of await q.query('SELECT kind, wix_id, entity_id FROM import_rows')) imported.set(`${row.kind}:${row.wix_id}`, row.entity_id)
  const customers = await q.query('SELECT id, lower(btrim(email)) AS email FROM customers WHERE closed_at IS NULL')
  const members = await q.query(`SELECT DISTINCT customer_id FROM customer_memberships WHERE subscription_status IN ('active', 'past_due', 'paused') OR cancel_effective_date >= ${LONDON_TODAY}`)
  const plans = await q.query('SELECT id, name, sessions_included, addons_included, is_unlimited FROM membership_plans WHERE active')
  const passTypes = await q.query('SELECT id, name FROM session_pass_types WHERE active')
  const types = await q.query("SELECT id, name, duration, capacity, booking_type FROM service_types WHERE active AND duration = 60 AND booking_type IN ('public', 'private')")
  const service = (type) => {
    const found = types.filter((one) => one.booking_type === type)
    if (found.length !== 1) throw new Error(`The database has ${found.length} ${type} services of 60 minutes, not one.`)
    return found[0]
  }
  const services = { public: service('public'), private: service('private') }
  const sessions = await q.query(
    `SELECT id, service_type_id, ${DIGITS('start_time')} AS start_time, ${DIGITS('end_time')} AS end_time, capacity, total_booked, status, band_id
       FROM sessions WHERE service_type_id = ANY ($1::uuid[]) AND start_time > ${WALL_NOW}`,
    [[services.public.id, services.private.id]]
  )
  const liveBookings = await q.query(
    `SELECT b.id AS booking_id, b.customer_id, b.session_id, ${DIGITS('s.start_time')} AS start_time, ${DIGITS('s.end_time')} AS end_time
       FROM bookings b JOIN sessions s ON s.id = b.session_id WHERE b.status IN ${LIVE_BOOKING} AND s.end_time > ${WALL_NOW}`
  )
  // W114: every session, of any type and length, on the days of the 90-minute bookings: what those may have to close.
  // `in_use`: somebody is on it, or a move off it is still being paid for and could put them back.
  const days = [...new Set([...NINETY.keys(), ...NINETY_IN_REHEARSAL.keys()].map((key) => key.split(' ')[1].slice(0, 10)))]
  const daySessions = await q.query(
    `SELECT s.id, st.name AS service, ${DIGITS('s.start_time')} AS start_time, ${DIGITS('s.end_time')} AS end_time, s.status, ${IN_USE_SESSION} AS in_use
       FROM sessions s JOIN service_types st ON st.id = s.service_type_id
      WHERE (s.start_time AT TIME ZONE 'UTC')::date = ANY ($1::text[]::date[]) AND s.start_time > ${WALL_NOW} ORDER BY s.start_time, st.name, s.id`,
    [days]
  )
  // The band of each time a booking asks for, as the database's own trigger would give a session made there.
  const [made] = await q.query('SELECT made_up_to::text AS day FROM sessions_made_up_to')
  const madeUpTo = made?.day ?? null
  const starts = startsOf(files, madeUpTo)
  const bandAt = new Map((await q.query('SELECT t AS start, band_for_session_start(t::timestamptz) AS band_id FROM unnest($1::text[]) AS t', [starts])).map((row) => [row.start, row.band_id]))
  const pence = (text) => (text === null ? null : Math.round(Number(text) * 100))
  const bands = new Map((await q.query('SELECT id, price::text AS price FROM session_bands')).map((row) => [row.id, pence(row.price)]))
  const tiers = await q.query('SELECT band_id, min_people, max_people, price::text AS price FROM service_type_price_tiers WHERE service_type_id = $1::uuid', [services.private.id])
  const closed = await q.query('SELECT closed_on::text AS day FROM closed_dates')
  const cards = await q.query('SELECT code FROM gift_cards')
  const [settings] = await q.query('SELECT addon_credit_wait_months AS months FROM membership_settings WHERE id')
  return {
    migrationApplied: there,
    now: Number(clock.now),
    today: clock.today,
    /** The last day our sessions are made to, or null when none are. */
    madeUpTo,
    imported,
    customersByEmail: new Map(customers.map((row) => [row.email, { id: row.id }])),
    liveMembers: new Set(members.map((row) => row.customer_id)),
    plansByName: new Map(plans.map((row) => [row.name, row])),
    passTypesByName: new Map(passTypes.map((row) => [row.name, row])),
    services,
    sessions,
    daySessions,
    liveBookings,
    bandAt: (start) => bandAt.get(start) ?? null,
    bandPrice: (bandId) => bands.get(bandId) ?? null,
    privatePrice: (bandId, size) => pence(tiers.find((tier) => tier.band_id === bandId && tier.min_people <= size && tier.max_people >= size)?.price ?? null),
    closedDates: new Set(closed.map((row) => row.day)),
    codesHere: new Set(cards.map((row) => codeKey(row.code))),
    herdWaitMonths: settings?.months ?? 6,
  }
}

const CUSTOMERS_SQL = `
INSERT INTO customers (id, first_name, last_name, email, phone, marketing_consent, sms_consent_at)
SELECT r.id, r.first_name, r.last_name, r.email, r.phone, r.news, CASE WHEN r.texts THEN now() END
  FROM jsonb_to_recordset($1::text::jsonb) AS r(id uuid, first_name text, last_name text, email text, phone text, news boolean, texts boolean)
RETURNING id`
// What Klaviyo is taken to know of each already: the lead loads its list by hand, so the 5-minute run has nothing to tell
// it and nobody to ask about (klaviyo/people.ts). A tick changed here later differs from this row, and goes as usual.
const KLAVIYO_SQL = `
INSERT INTO klaviyo_people (customer_id, email, subscribed, told_at)
SELECT r.id, r.email, r.news, now() FROM jsonb_to_recordset($1::text::jsonb) AS r(id uuid, email text, news boolean)
RETURNING customer_id`
const MEMBERSHIPS_SQL = `
INSERT INTO customer_memberships
  (id, customer_id, plan_id, subscription_status, billing_frequency, start_date, next_renewal_date, cancel_effective_date, credits_from, is_herd, addon_credits_remaining, addon_credits_period_id, wix_order_id)
SELECT r.id, r.customer_id, r.plan_id, 'active', 'monthly', r.start_date, r.next_renewal_date, r.cancel_effective_date, r.credits_from, r.is_herd, r.addon_credits_remaining, r.period_id, r.wix
  FROM jsonb_to_recordset($1::text::jsonb) AS r(id uuid, wix text, customer_id uuid, plan_id uuid, start_date date, next_renewal_date date, cancel_effective_date date, credits_from date, is_herd boolean, addon_credits_remaining int, period_id uuid)
RETURNING id`
const PERIODS_SQL = `
INSERT INTO membership_credit_periods (id, membership_id, period_start, period_end, credits_allocated, is_unlimited)
SELECT r.period_id, r.id, r.period_start, r.period_end, r.credits_allocated, r.is_unlimited
  FROM jsonb_to_recordset($1::text::jsonb) AS r(id uuid, period_id uuid, period_start date, period_end date, credits_allocated int, is_unlimited boolean)
RETURNING id`
const PASSES_SQL = `
INSERT INTO customer_session_passes (id, customer_id, pass_type_id, purchase_date, sessions_remaining, expiry_date, wix_order_id)
SELECT r.id, r.customer_id, r.pass_type_id, r.purchase_date, r.sessions_remaining, r.expiry_date, r.wix
  FROM jsonb_to_recordset($1::text::jsonb) AS r(id uuid, wix text, customer_id uuid, pass_type_id uuid, purchase_date date, sessions_remaining int, expiry_date date)
RETURNING id`
// As createOneOffSession writes one (sessions/admin.ts): its band given by the database's own trigger.
const SESSIONS_SQL = `
INSERT INTO sessions (id, service_type_id, start_time, end_time, type, capacity, status)
SELECT r.id, r.service_type_id, r.start_time, r.end_time, r.type, r.capacity, 'open'
  FROM jsonb_to_recordset($1::text::jsonb) AS r(id uuid, service_type_id uuid, start_time timestamptz, end_time timestamptz, type text, capacity int)
RETURNING id`
// W114: the club's own session at a 90-minute one's time, made into it; and the ones it runs into, closed as Block Session
// closes one. Each is checked again as it is written: nobody on it.
const LENGTHEN_SQL = `
UPDATE sessions s SET end_time = r.end_time, capacity = r.capacity, updated_at = now()
  FROM jsonb_to_recordset($1::text::jsonb) AS r(id uuid, end_time timestamptz, capacity int)
 WHERE s.id = r.id AND NOT ${IN_USE_SESSION}
RETURNING s.id`
const CLOSE_SQL = `
UPDATE sessions s SET status = 'blocked', blocked_reason = r.reason, blocked_by = NULL, updated_at = now()
  FROM jsonb_to_recordset($1::text::jsonb) AS r(id uuid, reason text)
 WHERE s.id = r.id AND s.status = 'open' AND NOT ${IN_USE_SESSION}
RETURNING s.id`
const BOOKINGS_SQL = `
INSERT INTO bookings (id, session_id, customer_id, party_size, status, price_paid, redemption_source, start_time, end_time, band_id, wix_booking_id, paid_elsewhere, wix_overlap)
SELECT r.id, r.session_id, r.customer_id, r.party_size, r.status, r.price_paid, 'paid', r.start_time, r.end_time, r.band_id, r.wix, r.paid_elsewhere, r.wix_overlap
  FROM jsonb_to_recordset($1::text::jsonb) AS r(id uuid, wix text, session_id uuid, customer_id uuid, party_size int, status text, price_paid numeric, start_time timestamptz, end_time timestamptz, band_id uuid, paid_elsewhere text, wix_overlap boolean)
RETURNING id`
// The places a millisecond apart, the booker's first, as write-booking.ts writes them. All signed: they signed on Wix.
const SEATS_SQL = `
INSERT INTO booking_guests (booking_id, guest_type, guest_name, waiver_accepted, waiver_version, waiver_accepted_at, unit_price, pay_by, created_at)
SELECT r.booking_id, r.guest_type, COALESCE(r.guest_name, NULLIF(btrim(c.first_name || ' ' || c.last_name), ''), 'No name on Wix'), true, 'Wix', COALESCE(r.signed_at, now()), r.unit_price, 'paid',
       clock_timestamp() + r.no * interval '1 millisecond'
  FROM jsonb_to_recordset($1::text::jsonb) AS r(booking_id uuid, customer_id uuid, no int, guest_type text, guest_name text, unit_price numeric, signed_at timestamptz)
  JOIN customers c ON c.id = r.customer_id
RETURNING id`
const PLACES_SQL = `
UPDATE sessions s SET total_booked = CASE WHEN r.private THEN GREATEST(s.capacity, s.total_booked) ELSE s.total_booked + r.people END, updated_at = now()
  FROM jsonb_to_recordset($1::text::jsonb) AS r(id uuid, private boolean, people int)
 WHERE s.id = r.id
RETURNING s.id`
const GIFT_CARDS_SQL = `
INSERT INTO gift_cards (id, code, type, original_value, remaining_balance, purchaser_id, recipient_name, recipient_email, origin, issue_date, expiry_date, fulfillment_method, redeemed_at)
SELECT r.id, r.code, 'monetary', r.original_value, r.remaining_balance, r.purchaser_id, r.recipient_name, r.recipient_email, 'customer_purchase', r.issue_date, r.expiry_date, 'digital', CASE WHEN r.remaining_balance <= 0 THEN now() END
  FROM jsonb_to_recordset($1::text::jsonb) AS r(id uuid, code text, original_value numeric, remaining_balance numeric, purchaser_id uuid, recipient_name text, recipient_email text, issue_date date, expiry_date date)
RETURNING id`
const LEDGER_SQL = `
INSERT INTO import_rows (batch_id, kind, wix_id, entity_id, made, details)
SELECT $2::uuid, r.kind, r.wix, r.id, r.made, r.details
  FROM jsonb_to_recordset($1::text::jsonb) AS r(kind text, wix text, id uuid, made boolean, details jsonb)
RETURNING id`
const AUDIT_SQL = `
INSERT INTO audit_log (actor_type, actor_id, action, entity_type, entity_id, request_id, details)
SELECT 'system', 'wix-import', r.action, r.entity_type, r.entity_id, $2::text, r.details
  FROM jsonb_to_recordset($1::text::jsonb) AS r(action text, entity_type text, entity_id text, details jsonb)
RETURNING id`
// Emails this site would owe for how an imported row already stands, ended before they are owed (as migration 053 did for
// the Herd it found): they joined the Herd, used a pass up and had a card near its date on Wix, not here.
const ENDED_SQL = `
INSERT INTO email_outbox (key, kind, subject_id, skipped_reason)
SELECT r.key, r.kind, r.id, 'so_on_wix' FROM jsonb_to_recordset($1::text::jsonb) AS r(key text, kind text, id uuid)
ON CONFLICT (key) DO NOTHING
RETURNING id`

/** Writes a plan as one batch. Answers the batch's id, and how many rows of each kind it made. Null when there is nothing new. */
export async function writePlan(q, plan, { source, today }) {
  const rows = [plan.customers, plan.matched, plan.memberships, plan.passes, plan.sessions, plan.bookings, plan.giftCards]
  if (rows.every((list) => list.length === 0)) return null
  const [batch] = await q.query('INSERT INTO import_batches (source) VALUES ($1) RETURNING id', [source])

  expect('customers', await each(q, CUSTOMERS_SQL, plan.customers), plan.customers.length)
  expect('what Klaviyo knows', await each(q, KLAVIYO_SQL, plan.customers.map(({ id, email, news }) => ({ id, email, news }))), plan.customers.length)
  expect('memberships', await each(q, MEMBERSHIPS_SQL, plan.memberships), plan.memberships.length)
  expect('credit periods', await each(q, PERIODS_SQL, plan.memberships), plan.memberships.length)
  expect('passes', await each(q, PASSES_SQL, plan.passes), plan.passes.length)
  expect('sessions', await each(q, SESSIONS_SQL, plan.sessions), plan.sessions.length)
  expect('sessions made longer', await each(q, LENGTHEN_SQL, plan.lengthened.map(({ session }) => session)), plan.lengthened.length)
  expect('sessions closed', await each(q, CLOSE_SQL, plan.closing), plan.closing.length)
  expect('bookings', await each(q, BOOKINGS_SQL, plan.bookings), plan.bookings.length)
  const seats = plan.bookings.flatMap((booking) => booking.seats.map((seat) => ({ ...seat, booking_id: booking.id, customer_id: booking.customer_id, signed_at: booking.signed_at })))
  expect('places', await each(q, SEATS_SQL, seats), seats.length)
  const places = new Map()
  for (const booking of plan.bookings) {
    const one = places.get(booking.session_id) ?? { id: booking.session_id, private: booking.type === 'private', people: 0 }
    one.people += booking.party_size
    places.set(booking.session_id, one)
  }
  expect('sessions filled', await each(q, PLACES_SQL, [...places.values()]), places.size)
  expect('gift cards', await each(q, GIFT_CARDS_SQL, plan.giftCards), plan.giftCards.length)

  const made = (kind, list, details = () => ({})) => list.map((row) => ({ kind, wix: row.wix ?? row.key, id: row.id, made: true, details: details(row) }))
  const ledger = [
    ...made('customer', plan.customers),
    ...plan.matched.map((row) => ({ kind: 'customer', wix: row.key, id: row.id, made: false, details: {} })),
    ...made('membership', plan.memberships),
    ...made('pass', plan.passes, (row) => ({ sessions: row.sessions_remaining })),
    ...plan.sessions.map((row) => ({ kind: 'session', wix: `${row.service_type_id} ${row.start_time}`, id: row.id, made: true, details: {} })),
    ...plan.lengthened.map(({ session, was }) => ({ kind: 'session', wix: `lengthened ${session.id}`, id: session.id, made: false, details: { was, made: { end_time: session.end_time, capacity: session.capacity } } })),
    ...plan.closing.map((row) => ({ kind: 'session', wix: `closed ${row.id} for ${row.for_session}`, id: row.id, made: false, details: { closed: row.reason, for: row.for_session } })),
    ...made('booking', plan.bookings, (row) => (row.moved_from ? { movedFrom: row.moved_from, to: row.session_id } : {})),
    ...made('gift_card', plan.giftCards, (row) => ({ balance: row.remaining_balance })),
  ]
  expect('the import’s own rows', await each(q, LEDGER_SQL, ledger, batch.id), ledger.length)

  const line = (action, entity_type, entity_id, details) => ({ action, entity_type, entity_id, details: { how: 'wix_import', ...details } })
  const audit = [
    ...plan.customers.flatMap((row) => [
      line('customer.created', 'customer', row.id, {}),
      ...(row.news ? [line('customer.marketing_consent', 'customer', row.id, { marketingConsent: true, note: 'Imported from Wix: subscribed' })] : []),
      ...(row.texts ? [line('customer.sms_consent', 'customer', row.id, { smsConsent: true, note: 'Imported from Wix: subscribed' })] : []),
    ]),
    ...plan.memberships.map((row) => line('membership.imported', 'membership', row.id, { wixOrderId: row.wix, renewal: row.next_renewal_date, lastDay: row.cancel_effective_date })),
    ...plan.passes.map((row) => line('pass.imported', 'session_pass', row.id, { wixOrderId: row.wix, sessions: row.sessions_remaining })),
    ...plan.sessions.map((row) => line('session.created', 'session', row.id, { start: row.start_time })),
    ...plan.lengthened.map(({ session, was }) => line('session.lengthened', 'session', session.id, { start: session.start_time, end: session.end_time, was: was.end_time })),
    ...plan.closing.map((row) => line('session.blocked', 'session', row.id, { reason: row.reason })),
    ...plan.bookings.map((row) => line('booking.imported', 'booking', row.id, { wixBookingId: row.wix, status: row.status, paid: row.paid_elsewhere, ...(row.moved_from ? { movedFrom: row.moved_from } : {}) })),
    ...plan.giftCards.map((row) => line('gift_card.imported', 'gift_card', row.id, { balance: row.remaining_balance })),
  ]
  expect('audit rows', await each(q, AUDIT_SQL, audit, batch.id), audit.length)

  const soon = new Date(`${today}T00:00:00Z`)
  soon.setUTCDate(soon.getUTCDate() + 30)
  const near = soon.toISOString().slice(0, 10)
  await each(q, ENDED_SQL, [
    ...plan.memberships.filter((row) => row.is_herd).map((row) => ({ key: `herd_joined:${row.id}`, kind: 'herd_joined', id: row.id })),
    ...plan.passes.filter((row) => row.sessions_remaining === 0).map((row) => ({ key: `pass_used_up:${row.id}`, kind: 'pass_used_up', id: row.id })),
    ...plan.giftCards.filter((row) => row.expiry_date <= near).map((row) => ({ key: `gift_card_expiring:${row.id}:${row.expiry_date}`, kind: 'gift_card_expiring', id: row.id })),
  ])
  return { batchId: batch.id, made: countKinds(ledger.filter((row) => row.made)), matched: plan.matched.length }
}

const countKinds = (rows) => rows.reduce((into, row) => ({ ...into, [row.kind]: (into[row.kind] ?? 0) + 1 }), {})

// --- The undo

/**
 * What has happened to a row since it was imported that must not be thrown away: money taken or given here, a Stripe
 * subscription, a change of plan (W96), or (a real person's) sign-in. `b`, `m`, `p`, `g`, `s`, `c` the row itself.
 */
export const IN_USE = {
  booking: `
    (EXISTS (SELECT 1 FROM order_line_items x WHERE x.booking_id = b.id) OR EXISTS (SELECT 1 FROM addon_order_lines x WHERE x.booking_id = b.id)
     OR EXISTS (SELECT 1 FROM store_credit_transactions x WHERE x.booking_id = b.id) OR EXISTS (SELECT 1 FROM gift_card_redemptions x WHERE x.booking_id = b.id)
     OR EXISTS (SELECT 1 FROM pending_reader_payments x WHERE x.record_id = b.id)
     OR EXISTS (SELECT 1 FROM audit_log x WHERE x.entity_type = 'booking' AND x.entity_id = b.id::text AND x.action = 'booking.settle'))`,
  membership: `
    (m.stripe_subscription_id IS NOT NULL OR EXISTS (SELECT 1 FROM bookings x WHERE x.redeemed_membership_id = m.id) OR EXISTS (SELECT 1 FROM addon_order_lines x WHERE x.redeemed_membership_id = m.id)
     OR EXISTS (SELECT 1 FROM membership_payment_date_changes x WHERE x.membership_id = m.id)
     OR EXISTS (SELECT 1 FROM audit_log x WHERE x.entity_type = 'membership' AND x.entity_id = m.id::text AND x.action IN ('membership.first_payment', 'membership.plan_change')))`,
  pass: 'EXISTS (SELECT 1 FROM bookings x WHERE x.redeemed_session_pass_id = p.id)',
  // W127: or staff have done something with it: a paper voucher they switched on has been sold.
  gift_card: `
    (EXISTS (SELECT 1 FROM gift_card_redemptions x WHERE x.gift_card_id = g.id) OR EXISTS (SELECT 1 FROM store_credit_transactions x WHERE x.gift_card_id = g.id)
     OR g.remaining_balance <> (r.details->>'balance')::numeric
     OR EXISTS (SELECT 1 FROM audit_log x WHERE x.entity_type = 'gift_card' AND x.entity_id = g.id::text AND x.actor_type <> 'system'))`,
  session: 'EXISTS (SELECT 1 FROM bookings x WHERE x.session_id = s.id)',
  customer: `
    (($2::text = 'wix' AND c.auth_user_id IS NOT NULL) OR c.store_credit_balance <> 0
     OR EXISTS (SELECT 1 FROM orders x WHERE x.customer_id = c.id) OR EXISTS (SELECT 1 FROM bookings x WHERE x.customer_id = c.id)
     OR EXISTS (SELECT 1 FROM event_bookings x WHERE x.customer_id = c.id) OR EXISTS (SELECT 1 FROM customer_memberships x WHERE x.customer_id = c.id)
     OR EXISTS (SELECT 1 FROM customer_session_passes x WHERE x.customer_id = c.id) OR EXISTS (SELECT 1 FROM gift_cards x WHERE x.purchaser_id = c.id)
     OR EXISTS (SELECT 1 FROM store_credit_transactions x WHERE x.customer_id = c.id) OR EXISTS (SELECT 1 FROM promo_code_redemptions x WHERE x.customer_id = c.id)
     OR EXISTS (SELECT 1 FROM promo_codes x WHERE x.restricted_customer_id = c.id))`,
}
const TABLE = { booking: 'bookings b', membership: 'customer_memberships m', pass: 'customer_session_passes p', gift_card: 'gift_cards g', session: 'sessions s', customer: 'customers c' }
/** Each kind after everything that refers to it. */
const ORDER = ['gift_card', 'booking', 'pass', 'membership', 'session', 'customer']

/** The batch's rows of one kind that this import made, and whether each is in use. */
const rowsOf = (kind) => {
  const [table, alias] = TABLE[kind].split(' ')
  return `
SELECT r.id AS row_id, r.wix_id, r.entity_id, ${alias}.id IS NULL AS gone, (${alias}.id IS NOT NULL AND ${IN_USE[kind]}) AS in_use
  FROM import_rows r LEFT JOIN ${table} ${alias} ON ${alias}.id = r.entity_id
 WHERE r.batch_id = $1::uuid AND r.kind = '${kind}' AND r.made AND $2::text IS NOT NULL
 ORDER BY r.wix_id`
}
/** A live booking's places given back as a cancel gives them (bookings/cancel.ts), a private one's whole session. */
export const PLACES_BACK_SQL = `
WITH gone AS (
  SELECT b.session_id, bool_or(st.booking_type = 'private') AS private, sum(b.party_size)::int AS people
    FROM bookings b JOIN sessions s ON s.id = b.session_id JOIN service_types st ON st.id = s.service_type_id
   WHERE b.id = ANY ($1::uuid[]) AND b.status <> 'cancelled'
   GROUP BY b.session_id
)
UPDATE sessions s
   SET total_booked = CASE WHEN NOT gone.private THEN GREATEST(s.total_booked - gone.people, 0)
                           WHEN EXISTS (SELECT 1 FROM bookings o WHERE o.session_id = s.id AND o.status <> 'cancelled' AND o.id <> ALL ($1::uuid[])) THEN s.total_booked
                           ELSE 0 END, updated_at = now()
  FROM gone WHERE s.id = gone.session_id
RETURNING s.id`

/** The sessions a batch changed and didn't make (W114): closed for a 90-minute one, or made longer into one. */
const CHANGED_SQL = `
SELECT r.id AS row_id, r.entity_id, r.wix_id, r.details ? 'closed' AS closed, to_char(s.start_time AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') AS start,
       CASE WHEN r.details ? 'closed' THEN EXISTS (SELECT 1 FROM bookings b WHERE b.session_id = (r.details->>'for')::uuid AND b.status <> 'cancelled' AND b.id <> ALL ($2::uuid[]))
            ELSE EXISTS (SELECT 1 FROM bookings b WHERE b.session_id = s.id AND b.status <> 'cancelled' AND b.id <> ALL ($2::uuid[])) END AS needed
  FROM import_rows r JOIN sessions s ON s.id = r.entity_id
 WHERE r.batch_id = $1::uuid AND r.kind = 'session' AND NOT r.made
 ORDER BY s.start_time, r.wix_id`
/** Opened again as Unblock does, but only one still closed for the import's own reason: staff's own block since stays. */
const REOPEN_SQL = `
UPDATE sessions s SET status = 'open', blocked_reason = NULL, blocked_by = NULL, updated_at = now()
  FROM import_rows r WHERE r.id = ANY ($1::uuid[]) AND s.id = r.entity_id AND s.status = 'blocked' AND s.blocked_reason = r.details->>'closed'
RETURNING s.id`
const SHORTEN_SQL = `
UPDATE sessions s SET end_time = (r.details->'was'->>'end_time')::timestamptz, capacity = (r.details->'was'->>'capacity')::int, updated_at = now()
  FROM import_rows r WHERE r.id = ANY ($1::uuid[]) AND s.id = r.entity_id AND s.end_time = (r.details->'made'->>'end_time')::timestamptz
RETURNING s.id`

/**
 * Takes a batch out: every row it made, unless something here now depends on it (money, a subscription, a real person's
 * sign-in), which is kept and named. Rows it only matched are never touched. With `write` false nothing is changed:
 * the same counts, read. Answers what went and what stayed.
 */
export async function undoBatch(q, batchId, { write }) {
  const [batch] = await q.query('SELECT id, source, undone_at IS NOT NULL AS undone FROM import_batches WHERE id = $1::uuid', [batchId])
  if (!batch) throw new Error('There is no import with that id.')
  const removed = {}
  const kept = []
  /** W114: the sessions opened again, or put back to their own length. */
  const restored = { reopened: 0, shortened: 0 }
  const stay = []
  for (const kind of ORDER) {
    const [table] = TABLE[kind].split(' ')
    const rows = await q.query(rowsOf(kind), [batchId, batch.source])
    if (kind === 'booking') {
      // Read while the bookings are still there, counting only those that will be left: one still on the 90-minute session
      // (kept for money, or made here since) keeps what was closed for it closed, and it the length it is.
      const going = rows.filter((row) => !row.in_use).map((row) => row.entity_id)
      const changed = await q.query(CHANGED_SQL, [batchId, going])
      for (const row of changed.filter((one) => one.needed)) {
        stay.push(row.row_id)
        kept.push({ kind: 'session', id: `${row.start} (${row.closed ? 'still closed' : 'still 90 minutes'})` })
      }
      const back = changed.filter((one) => !one.needed)
      restored.reopened = back.filter((one) => one.closed).length
      restored.shortened = back.length - restored.reopened
      if (write && back.length > 0) {
        const ids = back.map((row) => row.row_id)
        restored.reopened = (await q.query(REOPEN_SQL, [ids])).length
        restored.shortened = (await q.query(SHORTEN_SQL, [ids])).length
      }
    }
    // Read only, the rows above a customer are still there, so everyone with one reads as in use: judged on the write alone.
    const staying = rows.filter((row) => row.in_use)
    const going = rows.filter((row) => !row.in_use)
    if (write || (kind !== 'customer' && kind !== 'session')) kept.push(...staying.map((row) => ({ kind, id: kind === 'customer' || kind === 'gift_card' ? row.wix_id.slice(0, 12) : row.wix_id })))
    removed[kind] = going.filter((row) => !row.gone).length
    if (!write || going.length === 0) continue
    const ids = going.map((row) => row.entity_id)
    if (kind === 'booking') await q.query(PLACES_BACK_SQL, [ids])
    // Nothing still owed about it may go, and no address is left on what is done. The Worker's role can't delete a row there.
    await q.query("UPDATE email_outbox SET skipped_reason = CASE WHEN num_nonnulls(sent_at, skipped_reason, given_up_at) = 0 THEN 'import_undone' ELSE skipped_reason END, claimed_until = NULL, recipient = NULL WHERE subject_id = ANY ($1::uuid[])", [ids])
    const gone = await q.query(`DELETE FROM ${table} WHERE id = ANY ($1::uuid[]) RETURNING id`, [ids])
    if (gone.length !== removed[kind]) throw new Error(`${kind}: ${gone.length} removed, not ${removed[kind]}. Nothing has been changed.`)
    await q.query('DELETE FROM import_rows WHERE id = ANY ($1::uuid[])', [going.map((row) => row.row_id)])
  }
  if (write) {
    await q.query('DELETE FROM import_rows WHERE batch_id = $1::uuid AND NOT made AND id <> ALL ($2::uuid[])', [batchId, stay])
    if (kept.length === 0) await q.query('UPDATE import_batches SET undone_at = now() WHERE id = $1::uuid', [batchId])
    await q.query("INSERT INTO audit_log (actor_type, actor_id, action, entity_type, entity_id, request_id, details) VALUES ('system', 'wix-import', 'import.undone', 'import', $1::uuid::text, $1::uuid::text, $2::text::jsonb)", [batchId, JSON.stringify({ removed, ...restored, kept: kept.length })])
  }
  return { batchId, source: batch.source, removed, restored, kept }
}
