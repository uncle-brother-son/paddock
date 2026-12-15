// Brief W92e (the W92 account plan, 5.2 "W92e"; lead calls L-A1, L-A2): the customer's own changes on the account's
// Personal info and Preferences pages. One rule for the three writes, the customer edit rule:
//
//   the switch first (each route's gate: `customer_details`, account-switch.ts);
//   then what was sent is checked before anything is read or locked (a refusal leaves nothing), in the website's
//     words (a field's are the checkout's);
//   ONE transaction: the customer's own row locked FOR NO KEY UPDATE (the lock an UPDATE takes; LOCK_ORDER's `customer`),
//     read, and compared with what was sent. Nothing different: nothing is written. Else one UPDATE of the columns sent
//     and the audit rows: Personal info one (`customer.details_changed`, naming the columns that changed, never their
//     values), Preferences one for each consent or switch that changed (`customer.marketing_consent`,
//     `customer.sms_consent`, `customer.birthday_consent`, `customer.booking_reminders`), each with `how: 'account'`
//     (sign-in's consent rows say `sign_up`);
//   answers what the page shows next: the details read (details.ts), or the preferences.
//
// W92e2: Preferences writes only the switches the customer changed on the page (sent unlike `seen`, what it showed), so
// an older page never undoes a change made elsewhere. WQ206: Save details first holds the customer's bookings still to
// come (LOCK_ORDER's `booking`, before the customer), and a changed name renames the customer's own place on them and
// on their event bookings still to come (held after the customer, LOCK_ORDER's `event_booking`), in the same
// transaction, with how many on the audit row. Past and cancelled ones keep the name they were booked under.
// W92e3 (the W92e2 review's S2 and S4): Save details runs its transaction once more after Postgres ends it in a deadlock,
// and runs again (twice at most) when a booking still to come was committed while it waited for the customer's row.
// W92e4 (the W92e3 report's noticed 1 and 2): Save details too writes and audits only the fields the customer changed on
// the page (sent unlike `seen`), and renames only when a name it writes changes; a second deadlock is a definite refusal
// (`try_again`), so the page's next press has a new key.
// W92f (the W92e34 review's S1): each of the three writes answers any other database failure that rolled it back (a lock
// or statement timeout, a write Postgres refused) as `try_again` too, as inC1 does; only a COMMIT with no answer stays
// INTERNAL. M1: the 30/100 limits hold only on the fields Save details writes (contracts customer-account.ts).
//
// Never the email (W92j's Change email) or the date of birth (staff only): the statements name only first_name,
// last_name, phone, the four address columns, the four preferences and (WQ206) the name on the customer's own place.
// Nothing staff hold (store credit, the saved card), no money, no Stripe, no email. The customer is always the token's
// (the route's `auth: 'customer'`).
import 'server-only'
import type { CustomerAddressSaveInput, CustomerDetailsOutput, CustomerDetailsSaveInput, CustomerPreferences, CustomerPreferencesSaveInput } from '@/contracts'
import { audit, type AuditEntry } from '@/server/audit'
import { DbCommitUnknownError, DbError, inOpenTransaction, isDeadlock, postgresRefusal, type Db, type Queryable, type Tx } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { UK_POSTCODE } from '@/server/rules/orders/checkout-quote'
import { LONDON_WALL_CLOCK_NOW_SQL } from '@/server/rules/time/london-day-sql'
import { accountRefusal, ACCOUNT_WORDS, fieldRefusal } from './account-words'
import { readCustomerDetails } from './details'

/** Text as saved: the spaces round it gone; blank is none. */
const textOrNull = (value: string | null | undefined): string | null => value?.trim() || null

const explain = (err: unknown): string => (err instanceof Error ? `${err.name}: ${err.message}` : String(err))

/**
 * W92f (the W92e34 review's S1): a database failure that rolled a whole save back (a lock or statement timeout, a write
 * Postgres refused, the database not reached), answered as inC1 answers C1's (bookings/money-in.ts): a definite refusal
 * in the customer's words (CONFLICT, `try_again`), nothing saved, so the page's next press has a new key. Before, it was
 * a 500 with no reason, which the page reads as no answer and keeps the key for, and the key's stored answer gave the
 * same 500 back to every press of the same form. Only a COMMIT with no answer may have saved it: that one stays as it is
 * (INTERNAL, the key kept), as does a refusal of the rule's own (ApiError) and anything not the database's. Null for those.
 * Only for a save that opened its own transaction: in one it joined, the failure is its caller's.
 */
function nothingSaved(what: string, err: unknown): ApiError | null {
  if (err instanceof ApiError || err instanceof DbCommitUnknownError) return null
  if (!(err instanceof DbError) && !postgresRefusal(err)) return null
  return accountRefusal('CONFLICT', 'try_again', ACCOUNT_WORDS.tryAgain, { logDetail: `${what}; nothing saved. ${explain(err)}` })
}

/** A save's own transaction (W92f, S1): a failure that rolled it all back answered as `nothingSaved` says. */
async function inSave<T>(db: Db, what: string, work: (tx: Tx) => Promise<T>): Promise<T> {
  const opensItsOwn = !inOpenTransaction(db)
  try {
    return await db.transaction(work)
  } catch (err) {
    throw (opensItsOwn ? nothingSaved(`${what} rolled back`, err) : null) ?? err
  }
}

/**
 * The customer's own row, held until the change commits: the only lock Save address and Preferences take. W92e2
 * (WQ206): Save details takes it after the customer's bookings still to come (HOLD_BOOKINGS_TO_COME_SQL), and a changed
 * name then the event bookings still to come (HOLD_EVENT_BOOKINGS_TO_COME_SQL), each in its LOCK_ORDER place.
 *
 * W92e3 (the W92e2 review's S3): who else takes these rows, and how they meet a save. In the same order, so one waits for
 * the other: a booking change (its booking, then its customer: bookings/load-booking.ts), a places cancel (the order,
 * the customer, the event, the event booking), and T2 (orders/finalise-order.ts: the order, then this row straight
 * after, before it touches an event booking; W92e3, the review's S1). Not in the same order: a membership refund's R1
 * (orders/refund-lines.ts) takes the order, this row, and then the membership's credit bookings still to come (to mark
 * them Payment needed). Against a save holding one of those bookings Postgres may end one of the two in a deadlock;
 * each runs once more (R1 in inC1, its undo in undoOrderClaim, a save in saveCustomerDetails: the review's S2).
 */
const LOCK_SQL = `
SELECT first_name, last_name, phone, address_line1, address_line2, city, postcode,
       COALESCE(marketing_consent, false) AS email_news, sms_consent_at IS NOT NULL AS text_messages,
       COALESCE(birthday_marketing_consent, false) AS birthday_consent, date_of_birth IS NOT NULL AS has_date_of_birth,
       booking_reminders
  FROM customers WHERE id = $1::uuid
   FOR NO KEY UPDATE`

interface HeldRow {
  first_name: string
  last_name: string
  phone: string | null
  address_line1: string | null
  address_line2: string | null
  city: string | null
  postcode: string | null
  email_news: boolean
  text_messages: boolean
  birthday_consent: boolean
  has_date_of_birth: boolean
  booking_reminders: boolean
}

async function held(tx: Tx, customerId: string): Promise<HeldRow> {
  const [row] = await tx.query<HeldRow>(LOCK_SQL, [customerId])
  // The route found this customer from the token a moment ago, and a customer row is never deleted.
  if (!row) throw new Error(`The signed-in customer ${customerId} was not found.`)
  return row
}

/**
 * W92e2 (WQ206): the customer's session bookings still to come (not cancelled; the session not yet started on London's
 * wall clock, as the account's Upcoming list has them: account-bookings.ts), held in id order, FOR NO KEY UPDATE (the
 * lock an UPDATE of their rows takes). LOCK_ORDER's `booking`, before the customer: a booking change (Remove Guest, Add
 * Guest, Move, a cancel) holds its booking and then its customer, so a save that took the customer's row first could
 * wait for a booking held by a change that waits for the customer (customer/account-details-postgres.test.ts).
 */
const BOOKINGS_TO_COME_SQL = `
SELECT b.id
  FROM bookings b
  JOIN sessions s ON s.id = b.session_id
 WHERE b.customer_id = $1::uuid AND b.status <> 'cancelled' AND s.start_time > ${LONDON_WALL_CLOCK_NOW_SQL}
 ORDER BY b.id`
const HOLD_BOOKINGS_TO_COME_SQL = `${BOOKINGS_TO_COME_SQL}
   FOR NO KEY UPDATE OF b`

/**
 * W92e3 (the W92e2 review's S4): whether a booking still to come is there that the save's hold didn't take: a checkout's
 * T1 holds the customer's row first (LOCK_ORDER) and may commit one while the save waits for that row. Read again, with
 * no lock, once the save holds the row (no T1 can write one for this customer after that). Not taken here: taking a
 * booking after the customer's row is the order WQ206 keeps away, so the save runs again instead, and its hold takes it.
 */
async function bookingCameMeanwhile(tx: Tx, customerId: string, heldIds: readonly string[]): Promise<boolean> {
  const heldNow = new Set(heldIds)
  return (await tx.query<{ id: string }>(BOOKINGS_TO_COME_SQL, [customerId])).some((booking) => !heldNow.has(booking.id))
}

/** W92e3 (S4): the save's run ended by a booking its hold didn't take; it runs again. */
class RunAgainForANewBooking extends Error {}

/** W92e3 (S4): how many times a save runs again for a new booking. The run after the last renames what it holds. */
const RUNS_AGAIN_FOR_NEW_BOOKINGS = 2

/**
 * W92e2 (WQ206): the customer's event bookings still to come (not cancelled, their event neither cancelled nor started,
 * as the account's Upcoming events have them), held in id order after the customer's row (LOCK_ORDER's
 * `event_booking`), as a refund or a cancel of their places holds them.
 */
const HOLD_EVENT_BOOKINGS_TO_COME_SQL = `
SELECT eb.id
  FROM event_bookings eb
  JOIN events e ON e.id = eb.event_id
 WHERE eb.customer_id = $1::uuid AND eb.status <> 'cancelled' AND e.cancelled_at IS NULL
   AND (e.starts_at IS NULL OR e.starts_at > ${LONDON_WALL_CLOCK_NOW_SQL})
 ORDER BY eb.id
   FOR NO KEY UPDATE OF eb`

/** The customer's own place on the bookings held (`$1`), given the new name (`$2`): the places renamed. */
const RENAME_BOOKING_PLACES_SQL = `
UPDATE booking_guests SET guest_name = $2::text
 WHERE booking_id = ANY($1::uuid[]) AND guest_type = 'account_holder' AND guest_name IS DISTINCT FROM $2::text
RETURNING id`

/** The same on the event bookings held: their own place, unless cancelled. */
const RENAME_EVENT_PLACES_SQL = `
UPDATE event_attendees SET name = $2::text
 WHERE event_booking_id = ANY($1::uuid[]) AND attendee_type = 'account_holder' AND cancelled_at IS NULL AND name IS DISTINCT FROM $2::text
RETURNING id`

/**
 * W92e2 (WQ206): a changed name renames the customer's own place on what is still to come, in the save's transaction:
 * the session bookings already held, then the event bookings (held here). Past and cancelled ones keep the name they
 * were booked under. Answers how many places were renamed on each.
 */
async function renamePlacesToCome(tx: Tx, customerId: string, bookingIds: readonly string[], name: string): Promise<{ bookings: number; eventBookings: number }> {
  const eventBookingIds = (await tx.query<{ id: string }>(HOLD_EVENT_BOOKINGS_TO_COME_SQL, [customerId])).map((row) => row.id)
  const bookings = bookingIds.length > 0 ? (await tx.query<{ id: string }>(RENAME_BOOKING_PLACES_SQL, [bookingIds, name])).length : 0
  const eventBookings = eventBookingIds.length > 0 ? (await tx.query<{ id: string }>(RENAME_EVENT_PLACES_SQL, [eventBookingIds, name])).length : 0
  return { bookings, eventBookings }
}

const changedEntry = (customerId: string, requestId: string, details: Record<string, unknown>): AuditEntry => ({
  actorType: 'customer',
  actorId: customerId,
  action: 'customer.details_changed',
  entityType: 'customer',
  entityId: customerId,
  requestId,
  details: { channel: 'customer', how: 'account', ...details },
})

/** Personal info's three fields: the input's name for each (and `seen`'s), and the column it is saved in. */
const DETAILS_FIELDS = [
  { name: 'firstName', column: 'first_name' },
  { name: 'lastName', column: 'last_name' },
  { name: 'phone', column: 'phone' },
] as const
type DetailsColumn = (typeof DETAILS_FIELDS)[number]['column']

/** W92e4: a field the customer changed on the page, and what to, as saved (the spaces round it gone; a blank mobile none). */
interface FieldChange {
  column: DetailsColumn
  to: string | null
}

/** The held row's field as Save details compares it: a name as it is held, the mobile none when blank. */
const heldField = (row: HeldRow, column: DetailsColumn): string | null => (column === 'phone' ? textOrNull(row.phone) : row[column])

/**
 * W92e4: the fields written, each left as it is unless named: $2 the first name and $3 the last name (null: left), $4
 * whether the mobile is written and $5 what (null: none). Answers the name the record then holds, trimmed as a checkout's
 * T1 reads it to name the customer's own place (orders/website-order.ts, RECORD_NAME_SQL): WQ206's rename writes it, so
 * a name changed here and the other changed elsewhere make the name on the record.
 */
const DETAILS_UPDATE_SQL = `
UPDATE customers
   SET first_name = COALESCE($2::text, first_name),
       last_name = COALESCE($3::text, last_name),
       phone = CASE WHEN $4::boolean THEN $5::text ELSE phone END
 WHERE id = $1::uuid
RETURNING trim(trim(first_name) || ' ' || trim(last_name)) AS name`

/**
 * Save details' one run, in its transaction: the fields the customer changed on the page (`onPage`) that the record
 * doesn't already hold are written. `lastTry`: a booking still to come that came meanwhile no longer ends it.
 */
async function saveDetailsIn(tx: Tx, customerId: string, onPage: readonly FieldChange[], requestId: string, lastTry: boolean): Promise<void> {
  const bookingIds = (await tx.query<{ id: string }>(HOLD_BOOKINGS_TO_COME_SQL, [customerId])).map((booking) => booking.id)
  const row = await held(tx, customerId)
  // W92e4: a change the record already holds (the same change made elsewhere) leaves nothing to do.
  const writes = onPage.filter((one) => heldField(row, one.column) !== one.to)
  if (writes.length === 0) return
  const changed = writes.map((one) => one.column)
  // WQ206: only a name written renames anything (W92e4: one the customer changed, never one sent as the page showed it).
  const named = changed.some((column) => column !== 'phone')
  // W92e3 (S4): so only then is it read again.
  if (named && !lastTry && (await bookingCameMeanwhile(tx, customerId, bookingIds))) throw new RunAgainForANewBooking()
  const write = (column: DetailsColumn) => writes.find((one) => one.column === column)
  const phone = write('phone')
  const [updated] = await tx.query<{ name: string }>(DETAILS_UPDATE_SQL, [customerId, write('first_name')?.to ?? null, write('last_name')?.to ?? null, phone !== undefined, phone?.to ?? null])
  if (!updated) throw new Error(`The signed-in customer ${customerId} was not found.`)
  const renamed = named ? await renamePlacesToCome(tx, customerId, bookingIds, updated.name) : null
  await audit.record(tx, changedEntry(customerId, requestId, { changed, ...(renamed ? { renamed } : {}) }))
}

/**
 * POST /api/v1/customer/details: Personal info's Save details. The first and last name are needed; the mobile may be
 * blank (none). W92e2 (WQ206): a changed name also renames the customer's own place on the bookings and event bookings
 * still to come ("First Last", as a booking is written), in the same transaction, with how many on the audit row
 * (`renamed`). Answers the details as saved.
 *
 * W92e3: its transaction runs once more after Postgres ends it in a deadlock (the review's S2: a membership refund takes
 * the customer's row before a credit booking the save may hold), as inC1 does: it calls nothing outside the database and
 * a deadlock rolled all of it back, its audit row too, so the run that commits writes the one row. And it runs again,
 * twice at most, for a booking still to come that a checkout committed while it waited for the customer's row (S4), so
 * the customer's place on it is renamed too; the last run renames what it holds. Only when the save opened the
 * transaction: one it joined is its caller's, and has failed.
 *
 * W92e4 (the W92e3 report's noticed 1): only the fields the customer changed on the page (each sent unlike `seen`, what
 * the page showed) are written and audited, so a page opened before a change made elsewhere (another tab, staff, a
 * checkout saving a mobile where none was held) never undoes it, and a name is renamed on what is still to come only
 * when one is written, to the name the record then holds. The first and last name sent are still needed (the page asks
 * for both). Noticed 2: a second deadlock is refused in the customer's words (CONFLICT, `try_again`): nothing was saved,
 * and a definite refusal lets the page's next press have a new key (the stored answer of a key is its first). W92f (the
 * W92e34 review's S1): so is any other database failure that rolled it back, the first time (nothingSaved). W92j2
 * (WQ246): `loginEmail`, the address the customer's sign-in has (the route's, from the token), for the answer's
 * `emailChangeStuck` (details.ts), so Personal info still says so after a save.
 */
export async function saveCustomerDetails(db: Db, customerId: string, input: CustomerDetailsSaveInput, requestId: string, loginEmail: string | null): Promise<CustomerDetailsOutput> {
  if (!textOrNull(input.firstName)) throw fieldRefusal('required', 'firstName')
  if (!textOrNull(input.lastName)) throw fieldRefusal('required', 'lastName')

  const onPage: FieldChange[] = DETAILS_FIELDS.flatMap(({ name, column }) => {
    const to = textOrNull(input[name])
    return to !== textOrNull(input.seen[name]) ? [{ column, to }] : []
  })
  const opensItsOwn = !inOpenTransaction(db)
  let runsAgain = 0
  let afterDeadlock = false
  for (;;) {
    const lastTry = !opensItsOwn || runsAgain === RUNS_AGAIN_FOR_NEW_BOOKINGS
    try {
      await db.transaction((tx) => saveDetailsIn(tx, customerId, onPage, requestId, lastTry))
      return readCustomerDetails(db, customerId, loginEmail)
    } catch (err) {
      if (err instanceof RunAgainForANewBooking) {
        runsAgain += 1
        continue
      }
      if (!opensItsOwn) throw err
      if (isDeadlock(err) && !afterDeadlock) {
        afterDeadlock = true
        continue
      }
      // W92e4: a second deadlock; W92f (S1): any other failure that rolled it all back. Both are `try_again`.
      throw nothingSaved(isDeadlock(err) ? 'Save details ended by a deadlock twice' : 'Save details rolled back', err) ?? err
    }
  }
}

/**
 * POST /api/v1/customer/address: Personal info's Save address (a first line, a town and a UK postcode needed; the
 * second line may be blank) or Remove (the four columns cleared). Answers the details as saved. W92f (S1): a database
 * failure that rolled it back is `try_again` (inSave). W92j2: `loginEmail`, the sign-in's address, as for Save details.
 */
export async function saveCustomerAddress(db: Db, customerId: string, input: CustomerAddressSaveInput, requestId: string, loginEmail: string | null): Promise<CustomerDetailsOutput> {
  const sent = input.address
  const next = sent
    ? { line1: textOrNull(sent.line1), line2: textOrNull(sent.line2), city: textOrNull(sent.city), postcode: textOrNull(sent.postcode)?.toUpperCase() ?? null }
    : { line1: null, line2: null, city: null, postcode: null }
  if (sent) {
    if (!next.line1) throw fieldRefusal('required', 'address.line1')
    if (!next.city) throw fieldRefusal('required', 'address.city')
    if (!next.postcode) throw fieldRefusal('required', 'address.postcode')
    if (!UK_POSTCODE.test(next.postcode)) throw fieldRefusal('invalid', 'address.postcode')
  }

  await inSave(db, 'Save address', async (tx) => {
    const row = await held(tx, customerId)
    const columns = [
      ['address_line1', row.address_line1, next.line1],
      ['address_line2', row.address_line2, next.line2],
      ['city', row.city, next.city],
      ['postcode', row.postcode, next.postcode],
    ] as const
    const changed = columns.filter(([, was, now]) => textOrNull(was) !== now).map(([column]) => column)
    if (changed.length === 0) return
    await tx.query('UPDATE customers SET address_line1 = $2::text, address_line2 = $3::text, city = $4::text, postcode = $5::text WHERE id = $1::uuid', [
      customerId,
      next.line1,
      next.line2,
      next.city,
      next.postcode,
    ])
    await audit.record(tx, changedEntry(customerId, requestId, { changed, ...(sent ? {} : { removed: true }) }))
  })
  return readCustomerDetails(db, customerId, loginEmail)
}

/**
 * The preferences as the account shows them (the Dashboard's FACTS_SQL says the same: account-dashboard.ts): Email news
 * and offers, Text messages (a consent time kept), Birthday treat (null without a date of birth, G16), Booking reminders.
 */
const PREFERENCES_SQL = `
SELECT COALESCE(marketing_consent, false) AS email_news, sms_consent_at IS NOT NULL AS text_messages,
       CASE WHEN date_of_birth IS NOT NULL THEN COALESCE(birthday_marketing_consent, false) END AS birthday_treat,
       booking_reminders
  FROM customers WHERE id = $1::uuid`

/** GET /api/v1/customer/preferences. */
export async function readCustomerPreferences(db: Queryable, customerId: string): Promise<CustomerPreferences> {
  const [row] = await db.query<{ email_news: boolean; text_messages: boolean; birthday_treat: boolean | null; booking_reminders: boolean }>(PREFERENCES_SQL, [customerId])
  if (!row) throw new Error(`The signed-in customer ${customerId} was not found.`)
  return { emailNews: row.email_news, textMessages: row.text_messages, birthdayTreat: row.birthday_treat, bookingReminders: row.booking_reminders }
}

/**
 * The four switches, in PREFERENCES_UPDATE_SQL's order ($2 to $5): the input's name for each, the held row's, and its
 * audit row (its action, and its detail's name).
 */
const SWITCHES = [
  { name: 'emailNews', held: 'email_news', action: 'customer.marketing_consent', detail: 'marketingConsent' },
  { name: 'textMessages', held: 'text_messages', action: 'customer.sms_consent', detail: 'smsConsent' },
  { name: 'birthdayTreat', held: 'birthday_consent', action: 'customer.birthday_consent', detail: 'birthdayConsent' },
  { name: 'bookingReminders', held: 'booking_reminders', action: 'customer.booking_reminders', detail: 'bookingReminders' },
] as const

/**
 * The switches written, in SWITCHES' order: each one null is left as it is. Text messages on keeps the consent time it
 * has (or now, turned on); off clears it.
 */
const PREFERENCES_UPDATE_SQL = `
UPDATE customers
   SET marketing_consent = COALESCE($2::boolean, marketing_consent),
       sms_consent_at = CASE WHEN $3::boolean IS NULL THEN sms_consent_at WHEN $3::boolean THEN COALESCE(sms_consent_at, now()) END,
       birthday_marketing_consent = COALESCE($4::boolean, birthday_marketing_consent),
       booking_reminders = COALESCE($5::boolean, booking_reminders)
 WHERE id = $1::uuid`

/**
 * W92z2 (the W92z audit's N-emails 6; Wayne, 14 Dec 2026): Booking reminders ticked back ON takes back an earlier "Don't
 * send me reminders" for the customer's own address (reminder_opt_outs, which a guest's reminder link writes: 049), so the
 * tick means what it says for the reminders they get as someone's guest too. The Worker may take a row off that list only
 * once migration 050 is applied, and Postgres refuses a DELETE it has no right to whatever its WHERE says (ending the
 * whole save): so the save asks first, in a statement of its own, and leaves the list alone when the answer is no.
 */
const MAY_CLEAR_OPT_OUT_SQL = `SELECT has_table_privilege(current_user, 'public.reminder_opt_outs', 'DELETE') AS may`
/** The customer's own address off the list, matched as the list holds one (trimmed, small letters). `$1`: the customer. */
const CLEAR_OPT_OUT_SQL = `
DELETE FROM reminder_opt_outs o USING customers c
 WHERE c.id = $1::uuid AND o.email = lower(btrim(c.email))
RETURNING o.email`

/** Inside the save's transaction: whether an opt-out went. Never a refusal of the save (above). */
async function optOutCleared(tx: Tx, customerId: string): Promise<boolean> {
  const [right] = await tx.query<{ may: boolean }>(MAY_CLEAR_OPT_OUT_SQL)
  if (right?.may !== true) return false
  return (await tx.query<{ email: string }>(CLEAR_OPT_OUT_SQL, [customerId])).length > 0
}

/** A switch the customer changed on the page: what it sent, unlike what the page showed. Null: left (or left out). */
const changedOnPage = (sent: boolean | undefined, seen: boolean | null): boolean | null => (sent !== undefined && sent !== seen ? sent : null)

/**
 * POST /api/v1/customer/preferences: Preferences' Save. W92e2: only the switches the customer changed on the page are
 * written (each sent unlike `seen`, what the page showed), so a page opened before a change made elsewhere (another tab,
 * the checkout) never undoes it; one already as the customer set it (the same change made elsewhere) leaves nothing to
 * do. Birthday treat turned on is refused without a date of birth (only staff add one); left as the page showed it, it
 * is never refused. Each one written is audited on its own, so a consent's history is its own rows. Answers the
 * preferences as saved. W92f (S1): a database failure that rolled it back is `try_again` (inSave).
 */
export async function saveCustomerPreferences(db: Db, customerId: string, input: CustomerPreferencesSaveInput, requestId: string): Promise<CustomerPreferences> {
  const changed = SWITCHES.map((one) => ({ ...one, to: changedOnPage(input[one.name], input.seen[one.name]) }))
  await inSave(db, 'Preferences', async (tx) => {
    const row = await held(tx, customerId)
    if (changedOnPage(input.birthdayTreat, input.seen.birthdayTreat) === true && !row.has_date_of_birth) {
      throw accountRefusal('VALIDATION', 'no_date_of_birth', ACCOUNT_WORDS.noDateOfBirth, { field: 'birthdayTreat' })
    }
    const entry = (action: string, details: Record<string, boolean>): AuditEntry => ({
      actorType: 'customer',
      actorId: customerId,
      action,
      entityType: 'customer',
      entityId: customerId,
      requestId,
      details: { channel: 'customer', how: 'account', ...details },
    })
    const writes = changed.map((one) => ({ ...one, value: one.to !== null && one.to !== row[one.held] ? one.to : null }))
    if (writes.every((one) => one.value === null)) return
    await tx.query(PREFERENCES_UPDATE_SQL, [customerId, ...writes.map((one) => one.value)])
    // W92z2 (N-emails 6): Booking reminders written ON takes the customer's address off "Don't send me reminders", and
    // its own audit row says when one went (`optOutCleared`), so the list's history can be read.
    const cleared = writes.some((one) => one.name === 'bookingReminders' && one.value === true) && (await optOutCleared(tx, customerId))
    const entries: AuditEntry[] = writes.flatMap((one) =>
      one.value === null ? [] : [entry(one.action, { [one.detail]: one.value, ...(one.name === 'bookingReminders' && cleared ? { optOutCleared: true } : {}) })]
    )
    await audit.recordAll(tx, entries)
  })
  return readCustomerPreferences(db, customerId)
}
