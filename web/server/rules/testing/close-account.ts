import { vi } from 'vitest'
import { POST as codeRoute } from '@/app/api/v1/customer/close/code/route'
import { GET as quoteRoute, POST as closeRoute } from '@/app/api/v1/customer/close/route'
import { accountCloseQuoteSchema, accountCloseRefusalSchema, type AccountCloseConfirmed, type AccountCloseInput, type AccountCloseQuote, type AccountCloseRefusal } from '@/contracts'
import type { Db } from '@/server/db'
import { composeEmail, type Composed, type ComposedEmail, type EmailConfig } from '@/server/rules/email/compose'
import type { OutboxRow } from '@/server/rules/email/outbox'
import { CUSTOMER_MEMBERSHIP_WORDS } from '@/server/rules/customer/membership-words'
import { STEP_LEFT_ACTION } from '@/server/rules/memberships/left'
import { fakeStripeErrors, type FakeStripe } from '@/server/stripe/fake'
import { insert } from './database'
import { TABLES } from './replay/compare'
import { ID, mo, MO_SUBSCRIPTION, seed } from './replay/scenarios'
import { replayStripe } from './replay/stripe-binding'
import { withSwitch } from './sweep/booking-presses'
import { replay, type ReplayEnvironment, type Scenario, type ScenarioContext } from './sweep/run'
import { workerSide } from './sweep/worker'

/*
 * W92o: Close my account and Download my data pressed as the website presses them, through the customer's own routes and
 * signed in, on the replay's live schema (migration 047 in it) with the fake Stripe. Shared by their tests
 * (customer/close-quote, close, closed-accounts and data-export) and the sweep's `w92o-` scenarios
 * (sweep/closing-presses.ts); the mocks each of them needs (the database, the sign-in, Stripe, the emails' send, the
 * limiter) are in the test files, where vitest hoists them.
 *
 * The replay's clock is 10 Nov 2026 09:00 (London: UTC). Mo's Core membership (£40 a month) started 10 January 2026 and
 * renews on the 10th: cancelled today it ends 10 December with no more payments. Mo has a saved card, and no store credit,
 * booking or pass; Sam has £30.00 of store credit, a saved card, and a pass with 3 sessions left.
 */

/** Sam's (ID.customer) and Mo's (ID.member) logins, and one no customer has: the token a test signs in with is the login's id. */
export const SAM = '33000000-0000-4000-8000-00000000f401'
export const MO = '33000000-0000-4000-8000-00000000f402'
export const NOBODY = '33000000-0000-4000-8000-00000000f403'
export const MO_STRIPE = 'cus_member'
/** ORDER_SWITCH with closing on: its own kind, and staff's for the membership changes it makes. */
export const CLOSE_ON = 'customer_close,membership_changes'
/** LINK_SIGNING_SECRET while a scene runs. */
export const SECRET = 'w92o-the-link-signing-secret-for-these-tests-only'
/** Stripe's `cancel_at` for Mo's membership closed today: its renewal moment on 10 December 2026, 09:00 UTC. */
export const MO_ENDS = 1796893200

/** `auth.users` is Supabase's, so it is written as its owner; a login a test's close removed is back for the next scene. */
const LOGINS_SQL = `INSERT INTO auth.users (id) VALUES ('${SAM}'), ('${MO}'), ('${NOBODY}') ON CONFLICT DO NOTHING`
/** One statement as the database's owner (Supabase's tables, which the Worker's role can't reach). */
export async function asOwner<Row extends object>(db: Db, sql: string): Promise<Row[]> {
  await db.query('RESET ROLE')
  try {
    return await db.query<Row>(sql)
  } finally {
    await db.query('SET ROLE paddock_worker')
  }
}
export const loginIsThere = async (db: Db, login: string): Promise<boolean> => (await asOwner(db, `SELECT id FROM auth.users WHERE id = '${login}'`)).length > 0

export type Prepare = (db: Db, stripe: FakeStripe) => Promise<void> | void
/** One statement on Mo's membership (`$1`). */
export const onMembership =
  (sql: string): Prepare =>
  async (db) =>
    void (await db.query(sql, [ID.membership]))

const seconds = (iso: string): number => Date.parse(iso) / 1000
/** Mo's dates, and the subscription as Stripe would have it with them: bought at 09:00 UTC on `start`, renewing on its day. */
export const dated =
  (start: string, next: string, yearly = false): Prepare =>
  async (db, stripe) => {
    await db.query('UPDATE customer_memberships SET start_date = $1::date, next_renewal_date = $2::date, billing_frequency = $3 WHERE id = $4', [start, next, yearly ? 'yearly' : 'monthly', ID.membership])
    if (yearly) stripe.addSubscription(MO_SUBSCRIPTION, MO_STRIPE, 'price_seed_yearly')
    stripe.setSubscription(MO_SUBSCRIPTION, { anchor: seconds(`${start}T09:00:00Z`), periodEnd: seconds(`${next}T09:00:00Z`) })
  }
/** Mo bought the membership on 20 October, its credits by the same days: closed today it ends 20 December, with £40 still to take on 20 November. */
export const inMinimumTerm: Prepare = async (db, stripe) => {
  await dated('2026-10-20', '2026-11-20')(db, stripe)
  await db.query("UPDATE membership_credit_periods SET period_start = '2026-10-20', period_end = '2026-11-19' WHERE id = $1", [ID.creditPeriod])
}

/** Mo's payment date is being changed (W41): paid for, and not confirmed yet. */
export const dateChanging: Prepare = async (db) =>
  void (await insert(db, 'membership_payment_date_changes', { membership_id: ID.membership, old_renewal_date: '2026-12-10', new_renewal_date: '2026-12-20', extra_days: 10, amount_charged: '10.00' }))
/** A change to the day Mo's membership ends that is still being sent to Stripe (W40's left step). */
export const stillWithStripe: Prepare = async (db) =>
  void (await insert(db, 'audit_log', {
    actor_type: 'customer',
    actor_id: ID.member,
    action: STEP_LEFT_ACTION,
    entity_type: 'membership',
    entity_id: ID.membership,
    details: { stepId: 'w92o-step', state: 'left', subscriptionId: MO_SUBSCRIPTION, kind: 'cancel_at', want: { cancelAt: null } },
  }))
/** Each reason W40 won't cancel a membership just now, and the Membership page's words for it. */
export const CANNOT_CANCEL_NOW: Array<[why: string, prepare: Prepare, reason: string, words: string]> = [
  ['its payment date is being changed', dateChanging, 'payment_date_changing', CUSTOMER_MEMBERSHIP_WORDS.paymentDateChanging],
  ['it has no renewal date', onMembership('UPDATE customer_memberships SET next_renewal_date = NULL WHERE id = $1'), 'no_renewal_date', CUSTOMER_MEMBERSHIP_WORDS.noRenewalDate],
  ['it renews today', onMembership("UPDATE customer_memberships SET next_renewal_date = '2026-11-10' WHERE id = $1"), 'renewal_due_today', CUSTOMER_MEMBERSHIP_WORDS.renewalDueToday],
  ['its last change is still with Stripe', stillWithStripe, 'still_sending', CUSTOMER_MEMBERSHIP_WORDS.stillSending],
  ['it is paused', onMembership("UPDATE customer_memberships SET subscription_status = 'paused' WHERE id = $1"), 'not_active', CUSTOMER_MEMBERSHIP_WORDS.notActive],
  ['Stripe can’t be read', (_db, stripe) => stripe.failNext('subscriptions.retrieve', { kind: 'error', error: fakeStripeErrors.server() }), 'stripe_unread', CUSTOMER_MEMBERSHIP_WORDS.stripeUnread],
  ['Stripe doesn’t have it', (_db, stripe) => stripe.failNext('subscriptions.retrieve', { kind: 'error', error: fakeStripeErrors.invalid('resource_missing', 'No such subscription') }), 'stripe_refused', CUSTOMER_MEMBERSHIP_WORDS.stripeRefusedCancel],
  ['Stripe’s dates are not the membership’s', onMembership("UPDATE customer_memberships SET next_renewal_date = '2026-12-12' WHERE id = $1"), 'stripe_dates_differ', CUSTOMER_MEMBERSHIP_WORDS.stripeDatesDiffer],
]

/** Every email the Worker owes, sent: nothing left for a closed account's name to wait for. */
export const emailsGone = (db: Db) => db.query('UPDATE email_outbox SET sent_at = now() WHERE num_nonnulls(sent_at, skipped_reason, given_up_at) = 0')

/** Every row of every table but the presses' own keys: what "nothing was written" is held to. */
export async function everyRow(db: Db): Promise<Record<string, string[]>> {
  const rows: Record<string, string[]> = {}
  for (const table of TABLES.keys()) {
    if (table === 'api_idempotency') continue
    // Test data only: the names come from the catalogue, as sweep/run.ts's dumpTables.
    const sql = `SELECT to_jsonb(t) AS row FROM public.${table} t`
    rows[table] = (await db.query<{ row: unknown }>(sql)).map(({ row }) => JSON.stringify(row)).sort()
  }
  return rows
}

/** The replay's seed, Sam and Mo signed in, Mo's membership as live ones are (a subscription; next payment 10 December), then `prepare`. */
export const closeSeed =
  (prepare?: Prepare): Scenario['seed'] =>
  async (db, stripe) => {
    vi.stubEnv('LINK_SIGNING_SECRET', SECRET)
    await seed(db, stripe)
    await asOwner(db, LOGINS_SQL)
    await db.query('UPDATE customers SET auth_user_id = $1::uuid WHERE id = $2::uuid', [SAM, ID.customer])
    await db.query('UPDATE customers SET auth_user_id = $1::uuid WHERE id = $2::uuid', [MO, ID.member])
    await db.query("UPDATE customer_memberships SET stripe_subscription_id = $1, next_renewal_date = '2026-12-10' WHERE id = $2", [MO_SUBSCRIPTION, ID.membership])
    stripe.addSubscription(MO_SUBSCRIPTION, MO_STRIPE, 'price_seed_monthly')
    await prepare?.(db, stripe)
  }

/** One scene of a rule test: that seed, then `work`, on the Worker's side. */
export async function closeScene(environment: ReplayEnvironment, work: (context: ScenarioContext) => Promise<void>, prepare?: Prepare): Promise<void> {
  await replay(
    environment,
    {
      name: 'w92o',
      seed: closeSeed(prepare),
      async run(context) {
        replayStripe.current = context.stripe
        try {
          await work(context)
        } finally {
          replayStripe.current = null
        }
      },
    },
    workerSide()
  )
}

// --- The presses

export interface Answer<Data = Record<string, unknown>> {
  status: number
  replayed: boolean
  body: { ok: boolean; data?: Data; error?: { code: string; message: string; field?: string; details?: AccountCloseRefusal } }
}
export interface Press {
  /** The login; null: signed out. */
  as?: string | null
  /** The press's Idempotency-Key; null: none. */
  key?: string | null
  /** ORDER_SWITCH for the press. */
  switchOn?: string
}
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>

/** The clock moved on: the replay holds it still, Postgres's too. */
export const later = (seconds: number): void => void vi.setSystemTime(Date.now() + seconds * 1000)

/** One of the customer's routes, as the page calls it: a second after whatever came before, so rows read in time order keep theirs. */
export async function call<Data = Record<string, unknown>>(route: unknown, method: 'GET' | 'POST', ending: string, body: unknown, { as = MO, key = null, switchOn = CLOSE_ON }: Press = {}): Promise<Answer<Data>> {
  later(1)
  return withSwitch(switchOn, async () => {
    const response = await (route as Handler)(
      new Request(`https://worker.test/api/v1/customer/${ending}`, {
        method,
        headers: { ...(as === null ? {} : { authorization: `Bearer ${as}` }), ...(key ? { 'idempotency-key': key } : {}), ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) },
        ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
      }),
      { params: Promise.resolve({}) }
    )
    return { status: response.status, replayed: response.headers.get('Idempotency-Replayed') === 'true', body: (await response.json()) as Answer<Data>['body'] }
  })
}

export const readQuote = (press: Press = {}) => call(quoteRoute, 'GET', 'close', undefined, press)
/** The page's read, by its contract. */
export async function quoted(as: string = MO): Promise<AccountCloseQuote> {
  const answer = await readQuote({ as })
  if (answer.status !== 200) throw new Error(`The quote was refused: ${JSON.stringify(answer.body)}`)
  return accountCloseQuoteSchema.parse(answer.body.data)
}
export const askForCode = (press: Press = {}) => call<{ expiresAt: string; againAt: string }>(codeRoute, 'POST', 'close/code', {}, { key: crypto.randomUUID(), ...press })
export const pressClose = (input: AccountCloseInput, press: Press = {}) => call<{ closed: true }>(closeRoute, 'POST', 'close', input, { key: crypto.randomUUID(), ...press })

/** What the customer ticks, as the page sends it back: the figures it showed. */
export const confirmedOf = (quote: AccountCloseQuote): AccountCloseConfirmed => ({
  memberships: quote.memberships.map(({ membershipId, endsOn, paymentsLeft }) => ({ membershipId, endsOn, paymentsLeft })),
  passes: quote.passes.map(({ passId, sessionsLeft }) => ({ passId, sessionsLeft })),
})

/** The page read, the code asked for, and the six digits out of its email: everything but the last press. */
export async function readyToClose(db: Db, as: string = MO): Promise<AccountCloseInput> {
  const quote = await quoted(as)
  const asked = await askForCode({ as })
  if (asked.status !== 200) throw new Error(`The code was refused: ${JSON.stringify(asked.body)}`)
  return { code: await digitsSent(db), confirmed: confirmedOf(quote) }
}
/** The whole of it, as the page does it. */
export const closeAs = async (db: Db, as: string = MO): Promise<Answer<{ closed: true }>> => pressClose(await readyToClose(db, as), { as })

/** A refusal as the website gets it: its contract's shape, its words the message itself. */
export function refusalOf(answer: Answer<unknown>): { status: number; code: string; reason: string; words: string; field?: string } & Pick<AccountCloseRefusal, 'againAt' | 'quote' | 'kinds'> {
  const { error } = answer.body
  if (!error?.details) throw new Error(`Not a refusal with a reason: ${JSON.stringify(answer.body)}`)
  const { reason, message, ...rest } = accountCloseRefusalSchema.parse(error.details)
  if (message !== error.message) throw new Error(`The words differ: ${message} / ${error.message}`)
  return { status: answer.status, code: error.code, reason, words: message, ...(error.field !== undefined ? { field: error.field } : {}), ...rest }
}

// --- The emails

export const EMAIL_CONFIG: EmailConfig = { sanity: null, site: 'https://paddock.test', linkSecret: SECRET, clubAddress: 'hello@paddock.test', staffAddress: 'orders@paddock.test' }
const ROW_SQL = `SELECT id, key, kind, order_id, subject_id, recipient, details, attempts, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at FROM email_outbox WHERE key = $1`
/** What the sender would do with a row now. */
export async function composed(db: Db, key: string, config: EmailConfig = EMAIL_CONFIG): Promise<Composed> {
  const [row] = await db.query<OutboxRow>(ROW_SQL, [key])
  if (!row) throw new Error(`No outbox row ${key}`)
  return composeEmail(db, row, config)
}
export async function emailOf(db: Db, key: string): Promise<ComposedEmail> {
  const made = await composed(db, key)
  if (made.kind !== 'email') throw new Error(`${key} made no email: ${JSON.stringify(made)}`)
  return made.email
}
/** The newest code's six digits, read out of its email as its customer reads them. */
export async function digitsSent(db: Db): Promise<string> {
  const [row] = await db.query<{ key: string }>("SELECT key FROM email_outbox WHERE kind = 'account_close_code' ORDER BY created_at DESC LIMIT 1")
  const found = row && (await emailOf(db, row.key)).text.match(/^\d{6}$/m)
  if (!found) throw new Error('No six digits were sent.')
  return found[0]
}
/** An email's plain text a line at a time, blank lines left out, a no-break space read as a space. */
export const linesOf = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => line.replaceAll(String.fromCodePoint(0xa0), ' ').trim())
    .filter((line) => line !== '')

// --- The desk

export const cash = (amount: number) => ({ method: 'cash', confirmedCashAmount: amount })
/** The desk places an order for Mo, as staff do. A refused one is the test's own mistake: thrown. */
export async function desk({ call: staff }: ScenarioContext, params: Record<string, unknown>): Promise<{ orderId: string; bookingId?: string }> {
  const placed = (await staff('createOrder', { customerId: ID.member, ...params })) as { orderId?: string; bookingId?: string }
  if (!placed.orderId) throw new Error(`The desk's order was refused: ${JSON.stringify(placed)}`)
  return { ...placed, orderId: placed.orderId }
}
export const SEAT = { booking: { sessionId: ID.session, guests: [mo], redemptionSource: 'paid' }, payment: cash(20) }
export const PLACE = { event: { eventId: ID.event, accountHolderAttending: true, guestsOver18Confirmed: true, attendees: [{ ...mo, isAccountHolder: true }] }, payment: cash(20) }
export const SOAP = { productVariantId: ID.variant, quantity: 2, unitPrice: 12, systemUnitPrice: 12 }
export const CANDLE = { productVariantId: ID.candleVariant, quantity: 1, unitPrice: 20, systemUnitPrice: 20 }
export const SOAP_ORDER = { products: [SOAP], payment: cash(24) }
/** A booking's session is over (and the day's one booking with it): taken back to this morning. */
export const sessionOver = (db: Db, bookingId: string | undefined) =>
  db.query("UPDATE sessions SET start_time = '2026-11-10 08:00:00+00', end_time = '2026-11-10 09:30:00+00' WHERE id = (SELECT session_id FROM bookings WHERE id = $1)", [bookingId ?? null])
