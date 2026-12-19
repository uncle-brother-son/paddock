// Brief W125: the top-up, a second and small import of what was made or changed on Wix after the main one read it.
//
// What is new goes through the same plan and the same writing as the main import. What the main import brought and Wix has
// changed since is compared here, row by row:
//  - nobody has used it here since: it is taken out as the undo would, and put back as Wix has it now, under the same id, so
//    a link or a reminder already sent about it still fits. A booking cancelled on Wix is taken out for good;
//  - somebody has (moved, paid, checked in, spent): it is left alone and listed, for a person to settle;
//  - a membership cancelled, paused or ended on Wix is only ever listed: the Wix plans are all cancelled that night, and a
//    pull made after that must not read as every member leaving.
// The dry run and the real run work the same plan out from the same facts. Nothing here prints a name, an address or a code.
import { codeKey, sha256 } from './files.mjs'
import { DIGITS, IN_USE, PLACES_BACK_SQL } from './database.mjs'
import { customerKey, makePlan } from './plan.mjs'

/** More than this many bookings or memberships gone since the main import is a wrong pull until a person says otherwise (--many). */
export const MANY = 10
const GONE_ON_WIX = ['CANCELED', 'CANCELLED', 'DECLINED']

/** Somebody has done something with it here: anything in the audit log that isn't the system's own. */
const HANDLED = (type, id) => `EXISTS (SELECT 1 FROM audit_log x WHERE x.entity_type = '${type}' AND x.entity_id = ${id}::text AND x.actor_type <> 'system')`

const HERE_SQL = {
  booking: `
SELECT r.wix_id, r.entity_id AS id, r.details ? 'cancelledOnWix' AS cancelled_on_wix, b.id IS NULL AS gone, b.session_id, b.customer_id, b.status, b.party_size, ${DIGITS('b.start_time')} AS start_time,
       b.price_paid::text AS price_paid, b.paid_elsewhere, st.booking_type AS session_type, mine.id IS NOT NULL AS session_made,
       CASE WHEN mine.id IS NOT NULL THEN ARRAY(SELECT o.id::text FROM bookings o WHERE o.session_id = b.session_id) END AS on_session,
       EXISTS (SELECT 1 FROM import_rows x WHERE x.kind = 'session' AND (x.details->>'for' = b.session_id::text OR x.wix_id = 'lengthened ' || b.session_id)) AS ninety,
       b.id IS NOT NULL AND (b.status NOT IN ('confirmed', 'payment_needed') OR ${IN_USE.booking} OR ${HANDLED('booking', 'b.id')}) AS used
  FROM import_rows r LEFT JOIN bookings b ON b.id = r.entity_id LEFT JOIN sessions s ON s.id = b.session_id LEFT JOIN service_types st ON st.id = s.service_type_id
  LEFT JOIN import_rows mine ON mine.kind = 'session' AND mine.made AND mine.entity_id = b.session_id
 WHERE r.kind = 'booking'`,
  // The first period is the one the import wrote: the hourly job may have added the next since.
  membership: `
SELECT r.wix_id, r.entity_id AS id, m.id IS NULL AS gone, m.customer_id, m.plan_id, m.start_date::text, m.next_renewal_date::text, m.cancel_effective_date::text, cp.credits_allocated, cp.is_unlimited,
       m.id IS NOT NULL AND (m.subscription_status <> 'active' OR ${IN_USE.membership} OR ${HANDLED('membership', 'm.id')}) AS used
  FROM import_rows r LEFT JOIN customer_memberships m ON m.id = r.entity_id
  LEFT JOIN LATERAL (SELECT p.credits_allocated, p.is_unlimited FROM membership_credit_periods p WHERE p.membership_id = m.id ORDER BY p.period_start LIMIT 1) cp ON true
 WHERE r.kind = 'membership'`,
  pass: `
SELECT r.wix_id, r.entity_id AS id, p.id IS NULL AS gone, p.customer_id, p.sessions_remaining, p.expiry_date::text,
       p.id IS NOT NULL AND (p.sessions_remaining <> (r.details->>'sessions')::int OR ${IN_USE.pass} OR ${HANDLED('session_pass', 'p.id')}) AS used
  FROM import_rows r LEFT JOIN customer_session_passes p ON p.id = r.entity_id
 WHERE r.kind = 'pass'`,
  gift_card: `
SELECT r.wix_id, r.entity_id AS id, g.id IS NULL AS gone, g.remaining_balance::text, g.expiry_date::text,
       g.id IS NOT NULL AND (g.voided OR ${IN_USE.gift_card} OR ${HANDLED('gift_card', 'g.id')}) AS used
  FROM import_rows r LEFT JOIN gift_cards g ON g.id = r.entity_id
 WHERE r.kind = 'gift_card'`,
  customer: `
SELECT r.wix_id, r.entity_id AS id, COALESCE(c.marketing_consent, false) AS news
  FROM import_rows r LEFT JOIN customers c ON c.id = r.entity_id
 WHERE r.kind = 'customer'`,
}
const TABLE = { booking: 'bookings', membership: 'customer_memberships', pass: 'customer_session_passes', gift_card: 'gift_cards' }

/** Everything imported before, as it stands here now, by kind and Wix id. With `hold`, nobody can change it until the run ends. */
export async function readHere(q, { hold }) {
  if (hold) for (const [kind, table] of Object.entries(TABLE)) await q.query(`SELECT id FROM ${table} WHERE id IN (SELECT entity_id FROM import_rows WHERE kind = '${kind}') ORDER BY id FOR UPDATE`)
  /** @type {Record<string, Map<string, any>>} */
  const here = {}
  for (const [kind, sql] of Object.entries(HERE_SQL)) here[kind] = new Map((await q.query(sql)).map((row) => [row.wix_id, row]))
  return here
}

const cardKey = (card) => sha256(`wix-gift-card:${codeKey(card.code)}`)
const shortKey = (kind, wix) => (kind === 'gift_card' ? wix.slice(0, 12) : wix)

/** Which fields Wix has changed, as "what: here -> Wix". */
const differences = (pairs) => pairs.filter(([, was, now]) => String(was) !== String(now)).map(([what, was, now]) => `${what}: ${was ?? 'none'} -> ${now ?? 'none'}`)

/**
 * What has changed on Wix since the main import, worked out by planning the same rows again as if they had never been
 * imported, and comparing that with what is here. Pure: `files` from readFolder, `facts` from readFacts, `here` from readHere.
 */
export function changesOf(files, facts, here) {
  /** @type {{ replace: any[], remove: any[], left: any[], unchanged: Record<string, number>, neverHere: number }} */
  const changes = { replace: [], remove: [], left: [], unchanged: { booking: 0, membership: 0, pass: 0, gift_card: 0 }, neverHere: 0 }
  const known = (kind, wix) => here[kind].get(wix)
  const leave = (kind, wix, why, more = {}) => changes.left.push({ kind, id: shortKey(kind, wix), why, ...more })
  const orderKind = (order) => (known('membership', order.orderId) ? 'membership' : known('pass', order.orderId) ? 'pass' : null)

  const again = {
    ...files,
    contacts: [],
    orders: files.orders.filter((one) => orderKind(one)),
    bookings: files.bookings.filter((one) => known('booking', one.key)),
    giftCards: files.giftCards.filter((one) => one.code !== '' && known('gift_card', cardKey(one))),
  }
  const customersOnly = new Map([...facts.imported].filter(([key]) => key.startsWith('customer:')))
  let ids = 0
  const now = makePlan(again, { ...facts, imported: customersOnly, liveMembers: new Set(), codesHere: new Set() }, () => `again-${(ids += 1)}`)
  const planned = (rows) => new Map(rows.map((row) => [row.wix, row]))
  const refusal = (kind, id) => now.notes.find((one) => one.kind === kind && one.id === id)?.why ?? 'not_known'

  const settle = (kind, wix, row, target, pairs, more = {}) => {
    const what = differences(pairs)
    if (what.length === 0) changes.unchanged[kind] += 1
    else if (row.used) leave(kind, wix, 'used_here', { what: what.join('; '), ...more })
    else changes.replace.push({ kind, wix, id: row.id, row, what, ...more })
  }

  const bookingsNow = planned(now.bookings)
  for (const one of files.bookings) {
    const row = known('booking', one.key)
    const cancelled = GONE_ON_WIX.includes(one.status)
    if (!row) {
      if (cancelled) changes.neverHere += 1
      continue
    }
    if (row.cancelled_on_wix || row.gone) {
      if (cancelled) changes.unchanged.booking += 1
      else leave('booking', one.key, 'taken_out_before', { status: one.status })
      continue
    }
    const about = { start: row.start_time.slice(0, 16), people: row.party_size }
    if (cancelled) {
      if (row.status === 'cancelled') changes.unchanged.booking += 1
      else if (row.used) leave('booking', one.key, 'cancelled_but_used_here', about)
      else if (row.ninety) leave('booking', one.key, 'cancelled_ninety', about)
      else changes.remove.push({ kind: 'booking', wix: one.key, id: row.id, row, ...about })
      continue
    }
    const target = bookingsNow.get(one.key)
    if (!target) leave('booking', one.key, 'cannot_read_it_now', { ...about, status: one.status, because: refusal('booking', one.key) })
    else if (target.customer_id !== row.customer_id) leave('booking', one.key, 'another_person', about)
    else {
      const pairs = [
        ['start', row.start_time.slice(0, 16), target.start_time.slice(0, 16)],
        ['people', row.party_size, target.party_size],
        ['kind', row.session_type, target.type],
        ['status', row.status, target.status],
        ['paid', row.price_paid, target.price_paid],
        ['how', row.paid_elsewhere, target.paid_elsewhere],
      ]
      if (row.ninety && differences(pairs).length > 0) leave('booking', one.key, 'changed_ninety', { ...about, what: differences(pairs).join('; ') })
      else settle('booking', one.key, row, target, pairs, about)
    }
  }

  const membershipsNow = planned(now.memberships)
  const passesNow = planned(now.passes)
  for (const order of again.orders) {
    const kind = orderKind(order)
    const row = known(kind, order.orderId)
    const target = (kind === 'membership' ? membershipsNow : passesNow).get(order.orderId)
    if (row.gone) leave(kind, order.orderId, 'taken_out_before')
    else if (!target) leave(kind, order.orderId, 'not_active_on_wix', { status: order.status, because: refusal(kind, order.orderId) })
    else if (target.customer_id !== row.customer_id) leave(kind, order.orderId, 'another_person')
    else if (kind === 'pass') settle('pass', order.orderId, row, target, [['sessions left', row.sessions_remaining, target.sessions_remaining], ['expiry', row.expiry_date, target.expiry_date]])
    else if ((target.cancel_effective_date === null) !== (row.cancel_effective_date === null)) {
      leave('membership', order.orderId, target.cancel_effective_date ? 'cancelling_on_wix' : 'no_longer_cancelling', { 'last day': target.cancel_effective_date ?? row.cancel_effective_date })
    } else {
      settle('membership', order.orderId, row, target, [
        ['sessions left', row.credits_allocated, target.credits_allocated],
        ['next payment', row.next_renewal_date, target.next_renewal_date],
        ['last day', row.cancel_effective_date, target.cancel_effective_date],
      ], { pay: order.pay })
    }
  }
  // Every current plan is in the pull, so one that isn't has ended on Wix, or the pull is cut short.
  const inFile = new Set(files.orders.map((one) => one.orderId))
  for (const kind of ['membership', 'pass']) for (const [wix, row] of here[kind]) if (!row.gone && !inFile.has(wix)) leave(kind, wix, 'not_in_the_file')

  const cardsNow = planned(now.giftCards)
  for (const card of again.giftCards) {
    const wix = cardKey(card)
    const row = known('gift_card', wix)
    const target = cardsNow.get(wix)
    if (row.gone) leave('gift_card', wix, 'taken_out_before')
    else if (!target) leave('gift_card', wix, 'cannot_read_it_now')
    else settle('gift_card', wix, row, target, [['balance', row.remaining_balance, target.remaining_balance], ['expiry', row.expiry_date, target.expiry_date]])
  }

  for (const contact of files.contacts) {
    const row = contact.news === 'Unsubscribed' ? here.customer.get(customerKey(contact.email)) : null
    if (row?.news) leave('customer', row.id, 'unsubscribed_on_wix')
  }
  return changes
}

/** The plan for a top-up: what is new, and what is put back changed, from the facts as they will be once `changes` are taken out. */
export function topUpPlan(files, facts, here, newId, { many = false } = {}) {
  if (here.customer.size === 0) throw new Error('Nothing has been imported here yet: the main import goes first, without --top-up.')
  const changes = changesOf(files, facts, here)
  const leaving = changes.left.filter((one) => one.why === 'cancelling_on_wix' || one.why === 'not_active_on_wix' || one.why === 'not_in_the_file').length
  if (!many && leaving > MANY) throw new Error(`${leaving} imported memberships and passes read as cancelled, ended or missing on Wix. Was this pulled after the Wix plans were cancelled, or is the file cut short? If it is right, add --many.`)
  if (!many && changes.remove.length > MANY) throw new Error(`${changes.remove.length} imported bookings read as cancelled on Wix. If that is right, add --many.`)

  const replacing = new Set(changes.replace.map((one) => `${one.kind}:${one.wix}`))
  const taken = [...changes.replace, ...changes.remove].filter((one) => one.kind === 'booking')
  const takenIds = new Set(taken.map((one) => one.id))
  // A session the import made, with nobody left on it: gone too, or it would be on sale at a time the club doesn't offer.
  const emptied = [...new Set(taken.filter((one) => one.row.session_made && one.row.on_session.every((id) => takenIds.has(id))).map((one) => one.row.session_id))]
  const liveBookings = facts.liveBookings.filter((one) => !takenIds.has(one.booking_id))
  const places = (session) => {
    const off = taken.filter((one) => one.row.session_id === session.id)
    if (off.length === 0) return session
    if (off[0].row.session_type === 'private') return { ...session, total_booked: liveBookings.some((one) => one.session_id === session.id) ? session.total_booked : 0 }
    return { ...session, total_booked: Math.max(session.total_booked - off.reduce((sum, one) => sum + one.row.party_size, 0), 0) }
  }
  const members = new Set(changes.replace.filter((one) => one.kind === 'membership').map((one) => one.row.customer_id))
  const cards = new Set(files.giftCards.filter((one) => one.code !== '' && replacing.has(`gift_card:${cardKey(one)}`)).map((one) => codeKey(one.code)))
  const after = {
    ...facts,
    imported: new Map([...facts.imported].filter(([key, id]) => !replacing.has(key) && !(key.startsWith('session:') && emptied.includes(id)))),
    sessions: facts.sessions.filter((one) => !emptied.includes(one.id)).map(places),
    daySessions: facts.daySessions.filter((one) => !emptied.includes(one.id)),
    liveBookings,
    liveMembers: new Set([...facts.liveMembers].filter((id) => !members.has(id))),
    codesHere: new Set([...facts.codesHere].filter((code) => !cards.has(code))),
    /** Chosen before any other plan of the same person's, as it was the first time. */
    replacing: new Set(changes.replace.filter((one) => one.kind === 'membership').map((one) => one.wix)),
  }
  // Only what is new or put back goes to the plan: the rest has been settled above.
  const fresh = (kind, wix) => !here[kind].has(wix) || replacing.has(`${kind}:${wix}`)
  const going = {
    ...files,
    orders: files.orders.filter((one) => fresh('membership', one.orderId) && fresh('pass', one.orderId)),
    bookings: files.bookings.filter((one) => fresh('booking', one.key) && !GONE_ON_WIX.includes(one.status)),
    giftCards: files.giftCards.filter((one) => one.code === '' || fresh('gift_card', cardKey(one))),
  }
  const plan = makePlan(going, after, newId)
  // A small pull's contacts are only the new ones, so most bookers aren't in it: worth saying only of somebody this run makes.
  plan.notes = plan.notes.filter((one) => one.kind !== 'customer' || plan.customers.some((row) => row.key.startsWith(one.id)))
  const lists = { booking: plan.bookings, membership: plan.memberships, pass: plan.passes, gift_card: plan.giftCards }
  for (const one of changes.replace) {
    const row = lists[one.kind].find((each) => each.wix === one.wix)
    if (!row) throw new Error(`${one.kind} ${shortKey(one.kind, one.wix)} could not be put back. Nothing has been changed.`)
    row.id = one.id
  }
  return { plan, changes: { ...changes, emptied } }
}

/** Takes out what has changed or gone, as the undo does. The plan is written straight after it, in the same transaction. */
export async function takeOutChanged(q, changes) {
  const taken = [...changes.replace, ...changes.remove]
  const of = (kind) => taken.filter((one) => one.kind === kind).map((one) => one.id)
  const gone = async (table, ids) => {
    if (ids.length === 0) return
    const rows = await q.query(`DELETE FROM ${table} WHERE id = ANY ($1::uuid[]) RETURNING id`, [ids])
    if (rows.length !== ids.length) throw new Error(`${table}: ${rows.length} taken out, not ${ids.length}. Nothing has been changed.`)
  }
  if (of('booking').length > 0) await q.query(PLACES_BACK_SQL, [of('booking')])
  for (const [kind, table] of Object.entries(TABLE)) await gone(table, of(kind))
  for (const one of changes.replace) await q.query('DELETE FROM import_rows WHERE kind = $1 AND wix_id = $2', [one.kind, one.wix])
  await gone('sessions', changes.emptied)
  await q.query("DELETE FROM import_rows WHERE kind = 'session' AND made AND entity_id = ANY ($1::uuid[])", [changes.emptied])

  // A cancelled one keeps its row, so the main files run again by mistake can't bring it back.
  const removed = changes.remove.map((one) => one.id)
  await q.query("UPDATE import_rows SET made = false, details = details || '{\"cancelledOnWix\": true}'::jsonb WHERE kind = 'booking' AND entity_id = ANY ($1::uuid[])", [removed])
  await q.query("UPDATE email_outbox SET skipped_reason = CASE WHEN num_nonnulls(sent_at, skipped_reason, given_up_at) = 0 THEN 'import_undone' ELSE skipped_reason END, claimed_until = NULL, recipient = NULL WHERE subject_id = ANY ($1::uuid[])", [removed])
  const line = (one, action, details) => ({ action, entity_type: one.kind === 'pass' ? 'session_pass' : one.kind, entity_id: one.id, details: { how: 'wix_top_up', ...details } })
  const audit = [
    ...changes.replace.map((one) => line(one, `${one.kind}.changed_on_wix`, { changed: one.what })),
    ...changes.remove.map((one) => line(one, 'booking.cancelled_on_wix', { wixBookingId: one.wix, start: one.start, people: one.people })),
  ]
  await q.query(
    `INSERT INTO audit_log (actor_type, actor_id, action, entity_type, entity_id, details)
     SELECT 'system', 'wix-import', r.action, r.entity_type, r.entity_id, r.details FROM jsonb_to_recordset($1::text::jsonb) AS r(action text, entity_type text, entity_id text, details jsonb)`,
    [JSON.stringify(audit)]
  )
}

const LEFT = {
  used_here: 'Changed on Wix, but somebody has used it here since: NOT changed. Compare the two and put it right in the staff app',
  cancelled_but_used_here: 'Cancelled on Wix, but somebody has used it here since: NOT taken out. Ask the customer, then cancel it in the staff app',
  cancelled_ninety: 'A 90-minute booking cancelled on Wix: NOT taken out. Cancel it in the staff app, then unblock the sessions closed for it',
  changed_ninety: 'A 90-minute booking changed on Wix: NOT changed. Put it right in the staff app',
  another_person: 'On Wix it is now somebody else’s: NOT changed. Look at it on Wix',
  cannot_read_it_now: 'Changed on Wix to something the import can’t bring: NOT changed. Look at it on Wix',
  taken_out_before: 'Imported once and no longer here: left as it is',
  cancelling_on_wix: 'A membership cancelled on Wix since: NOT changed. If the member did it, cancel it in the staff app; if it was the club’s own cancelling of every Wix plan, nothing to do',
  no_longer_cancelling: 'A membership no longer cancelled on Wix: NOT changed. Undo the cancellation in the staff app',
  not_active_on_wix: 'No longer active on Wix: NOT changed. Look at it on Wix',
  not_in_the_file: 'Imported, but not in this file: NOT changed. Either it ended on Wix or the file is cut short',
  unsubscribed_on_wix: 'Unsubscribed from news on Wix since, and still ticked here: untick it on their profile (our customer id)',
}
const KIND = { booking: 'booking', membership: 'membership', pass: 'session pass', gift_card: 'gift card', customer: 'customer' }
const CLASH = {
  over_capacity: (note) => `FULL: ${note.booked} already on it, room for ${note.capacity}`,
  overlaps_another_booking: () => 'CLASH: overlaps a booking in another session (one sauna)',
  second_booking_that_day: () => 'the customer has another booking that day',
  session_is_blocked: () => 'its session is blocked here',
  owes_at_the_desk: (note) => `£${note.owed} to take at the desk`,
  moved_to_a_new_time: (note) => `moved from ${note.from}`,
}

/** The top-up's own part of the report, above the import's: every record, and what is done with it. Wix ids and figures only. */
export function topUpReportOf({ plan, changes }, write) {
  const put = new Map(changes.replace.map((one) => [`${one.kind}:${one.wix}`, one]))
  const flags = (wix) => plan.notes.filter((one) => one.kind === 'booking' && one.id === wix && CLASH[one.why]).map((one) => CLASH[one.why](one))
  const oneOff = (wix) => plan.notes.filter((one) => one.kind === 'session' && one.id === wix && one.why === 'one_off_session_made').map((one) => `a one-off session is made for it${one['runs into our sessions at'] ? `, running into ours at ${one['runs into our sessions at']}` : ''}`)
  const row = (kind, one, words, more = []) => {
    const was = put.get(`${kind}:${one.wix}`)
    return { added: !was, text: `- ${was ? 'CHANGE' : 'ADD'} ${KIND[kind]} ${shortKey(kind, one.wix)}: ${[words, ...(was ? [was.what.join('; ')] : []), ...(was?.pay && was.pay !== 'PAID' ? [`LOOK AT IT: Wix says the payment is ${was.pay}`] : []), ...more].join('; ')}` }
  }
  const rows = [
    ...plan.bookings.map((one) => row('booking', one, `${one.type}, ${one.start_time.slice(0, 16)}, ${one.party_size} ${one.party_size === 1 ? 'person' : 'people'}, ${one.paid_elsewhere}, £${one.price_paid}`, [...flags(one.wix), ...oneOff(one.wix)])),
    ...plan.memberships.map((one) => row('membership', one, `${one.is_unlimited ? 'unlimited' : `${one.credits_allocated} sessions left`}, next payment ${one.cancel_effective_date ? 'none (cancelling)' : one.next_renewal_date}`)),
    ...plan.passes.map((one) => row('pass', one, `${one.sessions_remaining} sessions left, expires ${one.expiry_date}`)),
    ...plan.giftCards.map((one) => row('gift_card', one, `£${one.remaining_balance} left, expires ${one.expiry_date}`)),
  ]
  const added = rows.filter((one) => one.added).length
  const clashes = plan.bookings.filter((one) => plan.notes.some((note) => note.kind === 'booking' && note.id === one.wix && (note.why === 'over_capacity' || note.why === 'overlaps_another_booking'))).length
  const same = Object.entries(changes.unchanged).filter(([, n]) => n > 0)
  const lines = [
    `# Wix top-up: ${write ? 'real run' : 'dry run (nothing written)'}`,
    '',
    `- To add: ${added}`,
    `- To change: ${rows.length - added}`,
    `- To take out (cancelled on Wix): ${changes.remove.length}`,
    `- Left for a person: ${changes.left.length}`,
    `- Full or clashing: ${clashes}`,
    `- Customers: ${plan.customers.length} new, ${plan.matched.length} already here`,
    `- The same on Wix as here: ${same.map(([kind, n]) => `${n} ${KIND[kind]}${n === 1 ? '' : kind === 'pass' ? 'es' : 's'}`).join(', ') || 'none'}`,
    ...(changes.neverHere > 0 ? [`- Cancelled on Wix and never imported, so nothing to do: ${changes.neverHere}`] : []),
    '',
    '## Every record',
    ...rows.map((one) => one.text),
    ...changes.remove.map((one) => `- TAKE OUT booking ${one.wix}: cancelled on Wix; ${one.start}, ${one.people} ${one.people === 1 ? 'person' : 'people'}`),
    ...(changes.emptied.length > 0 ? [`- TAKE OUT one-off sessions left with nobody on them: ${changes.emptied.length}`] : []),
    ...(rows.length + changes.remove.length === 0 ? ['- Nothing to add, change or take out.'] : []),
  ]
  for (const [why, heading] of Object.entries(LEFT)) {
    const found = changes.left.filter((one) => one.why === why)
    if (found.length === 0) continue
    lines.push('', `## ${heading} (${found.length})`, ...found.map(({ kind, id, why: _why, ...more }) => `- ${KIND[kind]} ${id}${Object.keys(more).length > 0 ? ` (${Object.entries(more).map(([key, value]) => `${key}: ${value}`).join(', ')})` : ''}`))
  }
  return `${lines.join('\n')}\n\n`
}
