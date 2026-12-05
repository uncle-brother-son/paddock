// Brief W92e (the W92 account plan, 5.2 "W92e"; lead calls L-A1, L-A2): the customer's own changes on the account's
// Personal info and Preferences pages. One rule for the three writes, the customer edit rule:
//
//   the switch first (each route's gate: `customer_details`, account-switch.ts);
//   then what was sent is checked before anything is read or locked (a refusal leaves nothing), in the website's
//     words (a field's are the checkout's);
//   ONE transaction: the customer's own row locked FOR NO KEY UPDATE (the lock an UPDATE takes; LOCK_ORDER's `customer`,
//     the only lock taken), read, and compared with what was sent. Nothing different: nothing is written. Else one
//     UPDATE of the columns sent and the audit rows: Personal info one (`customer.details_changed`, naming the columns
//     that changed, never their values), Preferences one for each consent or switch that changed
//     (`customer.marketing_consent`, `customer.sms_consent`, `customer.birthday_consent`, `customer.booking_reminders`),
//     each with `how: 'account'` (sign-in's consent rows say `sign_up`);
//   answers what the page shows next: the details read (details.ts), or the preferences.
//
// Never the email (W92j's Change email) or the date of birth (staff only): the statements name only first_name,
// last_name, phone, the four address columns and the four preferences. Nothing staff hold (store credit, the saved
// card), no money, no Stripe, no email. The customer is always the token's (the route's `auth: 'customer'`).
import 'server-only'
import type { CustomerAddressSaveInput, CustomerDetailsOutput, CustomerDetailsSaveInput, CustomerPreferences, CustomerPreferencesSaveInput } from '@/contracts'
import { audit, type AuditEntry } from '@/server/audit'
import type { Db, Queryable, Tx } from '@/server/db'
import { UK_POSTCODE } from '@/server/rules/orders/checkout-quote'
import { accountRefusal, ACCOUNT_WORDS, fieldRefusal } from './account-words'
import { readCustomerDetails } from './details'

/** Text as saved: the spaces round it gone; blank is none. */
const textOrNull = (value: string | null | undefined): string | null => value?.trim() || null

/** The customer's own row, held until the change commits (the only lock a change here takes). */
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

const changedEntry = (customerId: string, requestId: string, details: Record<string, unknown>): AuditEntry => ({
  actorType: 'customer',
  actorId: customerId,
  action: 'customer.details_changed',
  entityType: 'customer',
  entityId: customerId,
  requestId,
  details: { channel: 'customer', how: 'account', ...details },
})

/**
 * POST /api/v1/customer/details: Personal info's Save details. The first and last name are needed; the mobile may be
 * blank (none). Answers the details as saved.
 */
export async function saveCustomerDetails(db: Db, customerId: string, input: CustomerDetailsSaveInput, requestId: string): Promise<CustomerDetailsOutput> {
  const firstName = textOrNull(input.firstName)
  const lastName = textOrNull(input.lastName)
  const phone = textOrNull(input.phone)
  if (!firstName) throw fieldRefusal('required', 'firstName')
  if (!lastName) throw fieldRefusal('required', 'lastName')

  await db.transaction(async (tx) => {
    const row = await held(tx, customerId)
    const changed = [
      ...(row.first_name !== firstName ? ['first_name'] : []),
      ...(row.last_name !== lastName ? ['last_name'] : []),
      ...(textOrNull(row.phone) !== phone ? ['phone'] : []),
    ]
    if (changed.length === 0) return
    await tx.query('UPDATE customers SET first_name = $2::text, last_name = $3::text, phone = $4::text WHERE id = $1::uuid', [customerId, firstName, lastName, phone])
    await audit.record(tx, changedEntry(customerId, requestId, { changed }))
  })
  return readCustomerDetails(db, customerId)
}

/**
 * POST /api/v1/customer/address: Personal info's Save address (a first line, a town and a UK postcode needed; the
 * second line may be blank) or Remove (the four columns cleared). Answers the details as saved.
 */
export async function saveCustomerAddress(db: Db, customerId: string, input: CustomerAddressSaveInput, requestId: string): Promise<CustomerDetailsOutput> {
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

  await db.transaction(async (tx) => {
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
  return readCustomerDetails(db, customerId)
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
 * The four switches as sent. Text messages on keeps the consent time it has (or now, turned on); off clears it. Birthday
 * treat left out (`$4` null) keeps what is held.
 */
const PREFERENCES_UPDATE_SQL = `
UPDATE customers
   SET marketing_consent = $2::boolean,
       sms_consent_at = CASE WHEN $3::boolean THEN COALESCE(sms_consent_at, now()) END,
       birthday_marketing_consent = COALESCE($4::boolean, birthday_marketing_consent),
       booking_reminders = $5::boolean
 WHERE id = $1::uuid`

/**
 * POST /api/v1/customer/preferences: Preferences' Save. Birthday treat on is refused without a date of birth (only staff
 * add one). Each one that changed is audited on its own, so a consent's history is its own rows. Answers the
 * preferences as saved.
 */
export async function saveCustomerPreferences(db: Db, customerId: string, input: CustomerPreferencesSaveInput, requestId: string): Promise<CustomerPreferences> {
  await db.transaction(async (tx) => {
    const row = await held(tx, customerId)
    if (input.birthdayTreat === true && !row.has_date_of_birth) {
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
    const entries: AuditEntry[] = [
      ...(row.email_news !== input.emailNews ? [entry('customer.marketing_consent', { marketingConsent: input.emailNews })] : []),
      ...(row.text_messages !== input.textMessages ? [entry('customer.sms_consent', { smsConsent: input.textMessages })] : []),
      ...(input.birthdayTreat !== undefined && row.birthday_consent !== input.birthdayTreat ? [entry('customer.birthday_consent', { birthdayConsent: input.birthdayTreat })] : []),
      ...(row.booking_reminders !== input.bookingReminders ? [entry('customer.booking_reminders', { bookingReminders: input.bookingReminders })] : []),
    ]
    if (entries.length === 0) return
    await tx.query(PREFERENCES_UPDATE_SQL, [customerId, input.emailNews, input.textMessages, input.birthdayTreat ?? null, input.bookingReminders])
    await audit.recordAll(tx, entries)
  })
  return readCustomerPreferences(db, customerId)
}
