// New in W85a (backend log 9, 25): the website's sign-in, on the customer channel. A Supabase login (passwordless: an
// emailed code or link) is matched to its customer by its confirmed email the first time it signs in, or makes one;
// and "who am I" says which account sections the site shows. The login (its id and its email) comes from the verified
// token (server/auth/customer.ts, `authenticateSignIn`), never from the request. No money moves here and no Stripe.
//
// W92j (L-A16): a login found by its id whose record holds another address than the login now has (its email was
// changed in Supabase and the record never followed: a Change email that got no further) has its record mended once the
// sign-in's own transaction has committed (email-change.ts, `mendEmailAtSignIn`: the change the account's Change email
// makes, in a transaction of its own, which never fails the sign-in). Only when the route says so (`mendEmail`: the
// `customer_email` switch is on); otherwise, as before W92j, the record keeps the address it has.
import 'server-only'
import type { AccountSection, CustomerMeOutput, CustomerSignInCreateInput, CustomerSignInLinked, CustomerSignInLinkOutput } from '@/contracts'
import { audit } from '@/server/audit'
import { postgresRefusal, type Db, type Queryable, type Tx } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { CUSTOMER_FIELD_LIMITS } from '@/server/rules/customers/failure-messages'
import { mendEmailAtSignIn } from './email-change'
import { clearStuckEmail, SIGN_IN_REFUSED_ACTION } from './email-stuck'
import { newsConsentEntries, newsConsentsOn, NO_NEWS_TICKS } from './news-consents'
import { SIGN_IN_WORDS, type SignInReason } from './sign-in-words'

/** The signed-in login: Supabase's user id and its confirmed email, lower-cased. */
export interface Login {
  authUserId: string
  email: string
}

interface CustomerRow {
  id: string
  first_name: string
  email: string
  auth_user_id: string | null
}

const COLUMNS = 'id, first_name, email, auth_user_id::text AS auth_user_id'
/** customers_auth_user_id_key: one customer a login. */
const BY_LOGIN_SQL = `SELECT ${COLUMNS} FROM customers WHERE auth_user_id = $1::uuid`
/**
 * The customer with this email in any case (customers_email_lower_key: at most one), locked, so two sign-ins of one
 * email (or a sign-in and a staff edit) take turns. After waiting, Postgres reads the row as it now is.
 */
const BY_EMAIL_SQL = `SELECT ${COLUMNS} FROM customers WHERE lower(email) = lower($1) FOR UPDATE`
/** Only a customer with no login yet is linked. */
const LINK_SQL = 'UPDATE customers SET auth_user_id = $1::uuid WHERE id = $2::uuid AND auth_user_id IS NULL RETURNING id'
/**
 * The new customer, linked as it is made. ON CONFLICT DO NOTHING (every unique rule: the email as written, the email
 * in any case, the login): a customer of this email made at the same moment (staff, a guest checkout), or this login
 * linked meanwhile, writes nothing and raises nothing, so the transaction carries on and finds that customer. No
 * date of birth (migration 036): it is asked for only when it is needed (the checkout). W85 (Wayne, 30 Nov): the
 * popup's "Email me with news and offers" tick is `marketing_consent`.
 */
const insertSql = (marketingConsent: boolean): string => `
INSERT INTO customers (first_name, last_name, email, phone, auth_user_id, marketing_consent)
VALUES ($1, $2, $3, $4, $5::uuid, ${marketingConsent ? 'true' : 'false'})
ON CONFLICT DO NOTHING
RETURNING ${COLUMNS}`

type Match = { kind: 'linked'; row: CustomerRow; change: 'none' | 'linked' } | { kind: 'elsewhere'; row: CustomerRow } | { kind: 'none' }

const answer = (row: CustomerRow, change: CustomerSignInLinked['change']): CustomerSignInLinked => ({
  status: 'linked',
  customer: { firstName: row.first_name, email: row.email },
  change,
})

/** What the sign-in routes ask of a sign-in, beyond the login itself. */
export interface SignInOptions {
  /** W92j (L-A16): mend a record left behind its login's address. The route gives the `customer_email` switch. */
  mendEmail?: boolean
}

/** A linked answer and the record it is about, as the sign-in's transaction left it. */
interface LinkedRecord {
  linked: CustomerSignInLinked
  row: CustomerRow
}

const linkedRecord = (row: CustomerRow, linked: CustomerSignInLinked): LinkedRecord => ({ linked, row })

/**
 * W92j (L-A16): the answer once the sign-in's transaction has committed, with the record mended when it holds another
 * address than the login (and the route says to): the answer then gives the address the record now holds. A record a
 * mend left as it was (another customer holds the address, or the mend failed) is answered as it is. W92j2 (WQ246): a
 * record holding the login's address (as it was: the mend had nothing to do) clears a line staff are shown for it
 * (email-stuck.ts, `clearStuckEmail`: a person put the sign-in back); it never fails the sign-in.
 */
async function withEmailMended(db: Db, { linked, row }: LinkedRecord, login: Login, requestId: string, options: SignInOptions): Promise<CustomerSignInLinked> {
  if (!options.mendEmail) return linked
  const email = await mendEmailAtSignIn(db, { id: row.id, email: row.email }, login, requestId)
  if (email === row.email && email.trim().toLowerCase() === login.email) await clearStuckEmail(db, row.id, login, requestId)
  return email === row.email ? linked : { ...linked, customer: { ...linked.customer, email } }
}

/**
 * The login's customer, inside the caller's transaction: by its login, else by its email. A customer with the email and
 * no login is linked here (with its audit row); one with another login is `elsewhere` and left as it is.
 */
async function match(tx: Tx, login: Login, requestId: string, how: 'sign_in' | 'sign_up'): Promise<Match> {
  const [mine] = await tx.query<CustomerRow>(BY_LOGIN_SQL, [login.authUserId])
  if (mine) return { kind: 'linked', row: mine, change: 'none' }
  const [byEmail] = await tx.query<CustomerRow>(BY_EMAIL_SQL, [login.email])
  if (!byEmail) return { kind: 'none' }
  // Linked to this login by another call while this one waited for the row.
  if (byEmail.auth_user_id === login.authUserId) return { kind: 'linked', row: byEmail, change: 'none' }
  if (byEmail.auth_user_id !== null) return { kind: 'elsewhere', row: byEmail }
  const [linked] = await tx.query<{ id: string }>(LINK_SQL, [login.authUserId, byEmail.id])
  if (!linked) throw new Error(`Customer ${byEmail.id} was not linked.`)
  await audit.record(tx, {
    actorType: 'customer',
    actorId: byEmail.id,
    action: 'customer.login_linked',
    entityType: 'customer',
    entityId: byEmail.id,
    requestId,
    details: { authUserId: login.authUserId, how },
  })
  return { kind: 'linked', row: { ...byEmail, auth_user_id: login.authUserId }, change: 'linked' }
}

/**
 * The email's customer has another login. Logged for staff: a `customer.sign_in_refused` audit row on that customer,
 * naming the login that was turned away (written in the same transaction, which then commits: nothing else was
 * written), and the request log's detail. The site shows the words. W92j2 (WQ246): with the address that login has, so
 * staff are shown the customer until the record moves off it or is linked to another sign-in (email-stuck.ts).
 */
async function logElsewhere(tx: Tx, row: CustomerRow, login: Login, requestId: string): Promise<ApiError> {
  await audit.record(tx, {
    actorType: 'customer',
    actorId: null,
    action: SIGN_IN_REFUSED_ACTION,
    entityType: 'customer',
    entityId: row.id,
    requestId,
    details: { reason: 'email_linked_elsewhere', refusedAuthUserId: login.authUserId, linkedAuthUserId: row.auth_user_id, email: login.email },
  })
  return refusal('CONFLICT', 'email_linked_elsewhere', SIGN_IN_WORDS.emailLinkedElsewhere, {
    logDetail: `Customer ${row.id} is linked to login ${row.auth_user_id ?? ''}; login ${login.authUserId} with the same email was refused.`,
  })
}

function refusal(code: 'CONFLICT' | 'VALIDATION', reason: SignInReason, message: string, extras: { field?: string; logDetail?: string } = {}): ApiError {
  return new ApiError(code, message, { ...extras, details: { reason, message } })
}

/** A unique rule refused a write: the login linked, or the email taken, by another call at the same moment. */
const isUniqueRace = (err: unknown): boolean => postgresRefusal(err)?.code === '23505'

/**
 * One transaction, run once more if another call at the same moment linked this login or took this email first (the
 * unique rule's refusal ends the transaction; the second run finds what the other call wrote). A refusal of ours is
 * returned out of the transaction, not thrown, so its log row commits; then it is thrown.
 */
async function inTransaction<T>(db: Db, work: (tx: Tx) => Promise<T | ApiError>): Promise<T> {
  let result: T | ApiError
  try {
    result = await db.transaction(work)
  } catch (err) {
    if (!isUniqueRace(err)) throw err
    result = await db.transaction(work)
  }
  if (result instanceof ApiError) throw result
  return result
}

/**
 * POST /api/v1/customer/sign-in/link. The signed-in login's customer: linked already (`none`); one customer with its
 * email in any case and no login, now linked (`linked`), so their credits, passes and store credit are there at once
 * (members imported, customers staff served, past guest checkouts); none (`needs_details`: the site shows Create your
 * account). A customer with the email and another login: refused, CONFLICT `email_linked_elsewhere`, logged for staff.
 * Safe twice: a second call answers `none`. W92j (L-A16): a linked record left behind its login's address is then
 * mended (`withEmailMended`), when `options.mendEmail` says to.
 */
export async function linkSignIn(db: Db, login: Login, requestId: string, options: SignInOptions = {}): Promise<CustomerSignInLinkOutput> {
  const result = await inTransaction<LinkedRecord | { status: 'needs_details' }>(db, async (tx) => {
    const found = await match(tx, login, requestId, 'sign_in')
    if (found.kind === 'linked') return linkedRecord(found.row, answer(found.row, found.change))
    if (found.kind === 'elsewhere') return logElsewhere(tx, found.row, login, requestId)
    return { status: 'needs_details' }
  })
  return 'row' in result ? withEmailMended(db, result, login, requestId, options) : result
}

const trimmed = (value: string | null | undefined): string => (typeof value === 'string' ? value.trim() : '')

/**
 * W85 Level 3 (Wayne, 30 Nov): create found a customer instead of making one (made by staff meanwhile, or this login's
 * own): their details are kept, but a ticked "Email me with news and offers" is not lost. It sets their consent on,
 * never off, with a `customer.marketing_consent` audit row; a customer whose consent was on already writes nothing.
 * W92e2: by the checkout's own statement and rows (news-consents.ts).
 */
async function answerKeepingTick(tx: Tx, row: CustomerRow, change: CustomerSignInLinked['change'], marketingConsent: boolean, requestId: string): Promise<CustomerSignInLinked> {
  if (marketingConsent) {
    const on = await newsConsentsOn(tx, row.id, { ...NO_NEWS_TICKS, emailNews: true })
    await audit.recordAll(tx, newsConsentEntries(row.id, requestId, on, 'sign_up'))
  }
  return answer(row, change)
}

/**
 * POST /api/v1/customer/sign-in/create (backend log 9: first name, last name, phone optional; no date of birth, no
 * age check). The email is the login's. One transaction: the login's customer as link finds it (so a second call, or a
 * customer of this email made by staff a moment before, ends in the link and its own details are not written over,
 * whatever this call sent: W85a review (a)3, a second call with an empty body still answers linked); else the names are
 * checked (a name each, the staff form's lengths: a refusal is thrown and the transaction, which has written nothing,
 * rolls back) and the new customer is written, linked, with `customer.created` and `customer.login_linked` audit rows
 * (W92e2: and a ticked box's `customer.marketing_consent`, how `sign_up`).
 * A customer made with this email at the same moment as the insert: the insert writes nothing and the transaction links
 * that customer instead. Never a duplicate. A customer found keeps their details; a ticked news and offers box turns
 * their consent on (`answerKeepingTick`). W92j (L-A16): a customer found is mended as link's is (`withEmailMended`).
 */
export async function createSignInCustomer(db: Db, login: Login, input: CustomerSignInCreateInput, requestId: string, options: SignInOptions = {}): Promise<CustomerSignInLinked> {
  const firstName = trimmed(input.firstName)
  const lastName = trimmed(input.lastName)
  const phone = trimmed(input.phone) || null
  // Only a tick is consent: left out, or anything but true, is none.
  const marketingConsent = input.marketingConsent === true

  const result = await inTransaction<LinkedRecord>(db, async (tx) => {
    const found = await match(tx, login, requestId, 'sign_up')
    if (found.kind === 'linked') return linkedRecord(found.row, await answerKeepingTick(tx, found.row, found.change, marketingConsent, requestId))
    if (found.kind === 'elsewhere') return logElsewhere(tx, found.row, login, requestId)

    // Nothing has been written yet ('none' writes nothing), so a throw here leaves the database as it was.
    if (!firstName) throw refusal('VALIDATION', 'first_name_required', SIGN_IN_WORDS.firstNameRequired, { field: 'firstName' })
    if (!lastName) throw refusal('VALIDATION', 'last_name_required', SIGN_IN_WORDS.lastNameRequired, { field: 'lastName' })
    for (const [value, limit, field] of [
      [firstName, CUSTOMER_FIELD_LIMITS.name, 'firstName'],
      [lastName, CUSTOMER_FIELD_LIMITS.name, 'lastName'],
      [phone ?? '', CUSTOMER_FIELD_LIMITS.phone, 'phone'],
    ] as const) {
      if (value.length > limit) throw refusal('VALIDATION', 'too_long', SIGN_IN_WORDS.tooLong(field, limit), { field })
    }

    // The consent is written as a literal, never sent as a parameter: on real Postgres a boolean parameter can arrive
    // as text and be read wrongly (the Worker's driver; PGlite hides it).
    const insert = insertSql(marketingConsent)
    const [made] = await tx.query<CustomerRow>(insert, [firstName, lastName, login.email, phone, login.authUserId])
    if (!made) {
      // Made (or this login linked) by another call while this insert waited: that customer, as link would find it.
      const raced = await match(tx, login, requestId, 'sign_up')
      if (raced.kind === 'linked') return linkedRecord(raced.row, await answerKeepingTick(tx, raced.row, raced.change, marketingConsent, requestId))
      if (raced.kind === 'elsewhere') return logElsewhere(tx, raced.row, login, requestId)
      throw new Error('The new customer was neither written nor found.')
    }
    await audit.recordAll(tx, [
      // As the staff create's row on the customer channel: the new customer is who did it.
      { actorType: 'customer', actorId: made.id, action: 'customer.created', entityType: 'customer', entityId: made.id, requestId, details: { channel: 'customer', marketingConsent } },
      { actorType: 'customer', actorId: made.id, action: 'customer.login_linked', entityType: 'customer', entityId: made.id, requestId, details: { authUserId: login.authUserId, how: 'sign_up' } },
      // W92e2: a tick is the new customer's consent, with its own row, as every consent turned on has one.
      ...newsConsentEntries(made.id, requestId, { ...NO_NEWS_TICKS, emailNews: marketingConsent }, 'sign_up'),
    ])
    return linkedRecord(made, answer(made, 'created'))
  })
  return withEmailMended(db, result, login, requestId, options)
}

/**
 * W89e (WQ103, W89a plan 8): an order that isn't paid: a checkout still being paid (`pending`, its rows written by T1
 * before the money is taken), or one whose payment failed. Every other state was paid once (paid, partly refunded,
 * refunded). Alias `uo`.
 */
export const UNPAID_ORDER_SQL = "uo.payment_status IN ('pending', 'failed')"

/** W92b: an order (`o`) that was paid, refunded since or not: one the account lists (WQ103). Shared with the Orders list. */
export const ORDER_WAS_PAID_SQL = "o.payment_status IN ('paid', 'partially_refunded', 'refunded')"

/**
 * W92b: WQ103's rule for a session pass `p`: no unpaid order holds it (its own line on that order; a pass with no order
 * counts). Shared by "who am I" and the account's Passes (customer/account-money.ts), so the section and its list agree.
 */
export const PASS_NOT_UNPAID_SQL = `NOT EXISTS (SELECT 1 FROM order_line_items l JOIN orders uo ON uo.id = l.order_id
                             WHERE l.id = p.order_line_item_id AND ${UNPAID_ORDER_SQL})`

/**
 * W92c: WQ103's rule for a membership `m`: no unpaid order holds it (its own line on that order; one with no order
 * counts). Shared by "who am I" and the account's Membership page (customer/account-memberships.ts), so the section and
 * its list agree.
 */
export const MEMBERSHIP_NOT_UNPAID_SQL = `NOT EXISTS (SELECT 1 FROM order_line_items l JOIN orders uo ON uo.id = l.order_id
                             WHERE l.id = m.order_line_item_id AND ${UNPAID_ORDER_SQL})`

/**
 * W92a (L-A17): WQ103's rule for a booking `b` and an event booking `eb`: no unpaid order holds it (its own line on that
 * order; one with no order, as many staff bookings, counts). Shared by "who am I" (which sections show, below) and the
 * account's lists (customer/account-bookings.ts), so a section and its list always agree.
 */
export const BOOKING_NOT_UNPAID_SQL = `NOT EXISTS (SELECT 1 FROM order_line_items l JOIN orders uo ON uo.id = l.order_id
                             WHERE l.booking_id = b.id AND l.item_type = 'booking' AND ${UNPAID_ORDER_SQL})`
export const EVENT_BOOKING_NOT_UNPAID_SQL = `NOT EXISTS (SELECT 1 FROM order_line_items l JOIN orders uo ON uo.id = l.order_id
                             WHERE l.event_booking_id = eb.id AND ${UNPAID_ORDER_SQL})`

/**
 * Which account sections show (backend log 25), from what the customer has ever had: a session booking, an event
 * booking, an order (cancelled included: their history is there); a membership, a pass, store credit (any row of its
 * ledger, or a balance: an imported balance may have no row), which stay once had. One statement.
 *
 * W89e (WQ103: a section unlocks only on a paid or confirmed row, never an unpaid or abandoned checkout): a booking,
 * an event booking, a membership or a pass counts unless an unpaid order holds it (its own line on that order: a
 * booking with no order, as many staff bookings, counts); an order counts once paid (paid, partly refunded, refunded).
 * So T1's rows count only after T2, and an order undone takes its rows with it. A bought membership's row (active, no
 * subscription yet) and a pass are lines of their order, so they wait for it too. Store credit as before: a
 * redemption on a pending order is credit the customer already had.
 */
const ME_SQL = `
SELECT c.first_name, c.email,
  EXISTS (SELECT 1 FROM bookings b WHERE b.customer_id = c.id
            AND ${BOOKING_NOT_UNPAID_SQL}) AS bookings,
  EXISTS (SELECT 1 FROM event_bookings eb WHERE eb.customer_id = c.id
            AND ${EVENT_BOOKING_NOT_UNPAID_SQL}) AS events,
  EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = c.id AND ${ORDER_WAS_PAID_SQL}) AS orders,
  EXISTS (SELECT 1 FROM customer_memberships m WHERE m.customer_id = c.id
            AND ${MEMBERSHIP_NOT_UNPAID_SQL}) AS membership,
  EXISTS (SELECT 1 FROM customer_session_passes p WHERE p.customer_id = c.id
            AND ${PASS_NOT_UNPAID_SQL}) AS passes,
  (c.store_credit_balance > 0 OR EXISTS (SELECT 1 FROM store_credit_transactions s WHERE s.customer_id = c.id)) AS store_credit
FROM customers c
WHERE c.id = $1::uuid`

type MeRow = { first_name: string; email: string } & Record<'bookings' | 'events' | 'orders' | 'membership' | 'passes' | 'store_credit', boolean>

/** GET /api/v1/customer/me: the signed-in customer's first name and email, and their sections in the menu's order. */
export async function readMe(db: Queryable, customerId: string): Promise<CustomerMeOutput> {
  const [row] = await db.query<MeRow>(ME_SQL, [customerId])
  if (!row) throw new Error(`The signed-in customer ${customerId} was not found.`)
  const sections: AccountSection[] = ['dashboard']
  for (const section of ['bookings', 'events', 'orders', 'membership', 'passes', 'store_credit'] as const) {
    if (row[section]) sections.push(section)
  }
  sections.push('details', 'preferences')
  return { firstName: row.first_name, email: row.email, sections }
}
