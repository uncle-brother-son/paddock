import { vi } from 'vitest'
import { POST as codeRoute } from '@/app/api/v1/customer/close/code/route'
import { GET as quoteRoute, POST as closeRoute } from '@/app/api/v1/customer/close/route'
import { accountCloseQuoteSchema, accountCloseRefusalSchema, type AccountCloseConfirmed, type AccountCloseInput, type AccountCloseQuote, type AccountCloseRefusal } from '@/contracts'
import type { Db } from '@/server/db'
import { composeEmail, type Composed, type ComposedEmail, type EmailConfig } from '@/server/rules/email/compose'
import type { OutboxRow } from '@/server/rules/email/outbox'
import { EMAIL_CHANGED_ACTION } from '@/server/rules/customer/email-stripe'
import type { FakeStripe } from '@/server/stripe/fake'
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
 * renews on the 10th. It is in a close's way until it has ended (W92o2, WQ253), so a test that closes Mo's account starts
 * from `membershipOver`. Mo has a saved card, and no store credit, booking or pass; Sam has £30.00 of store credit, a
 * saved card, a pass with 3 sessions left, and no membership.
 */

/** Sam's (ID.customer) and Mo's (ID.member) logins, and one no customer has: the token a test signs in with is the login's id. */
export const SAM = '33000000-0000-4000-8000-00000000f401'
export const MO = '33000000-0000-4000-8000-00000000f402'
export const NOBODY = '33000000-0000-4000-8000-00000000f403'
export const MO_STRIPE = 'cus_member'
/** ORDER_SWITCH with closing on: its own kind, and no other. */
export const CLOSE_ON = 'customer_close'
/** LINK_SIGNING_SECRET while a scene runs. */
export const SECRET = 'w92o-the-link-signing-secret-for-these-tests-only'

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

/** Each in turn, for a test that starts from more than one thing. */
export const inTurn =
  (...steps: Array<Prepare | undefined>): Prepare =>
  async (db, stripe) => {
    for (const step of steps) await step?.(db, stripe)
  }

/**
 * Mo's membership over (WQ253): its last day was yesterday, Stripe has ended the subscription, and its notice marked the
 * row, as `membership_mark_cancelled_by_stripe` does. Nothing of it is in a close's way.
 */
export const membershipOver: Prepare = async (db, stripe) => {
  await onMembership("UPDATE customer_memberships SET subscription_status = 'cancelled', cancel_effective_date = '2026-11-09', next_renewal_date = '2026-11-10' WHERE id = $1")(db, stripe)
  stripe.setSubscription(MO_SUBSCRIPTION, { status: 'canceled' })
}
/** Mo's membership cancelled and still running: its last day, as the row keeps it (W40). */
export const membershipEnding = (lastDay: string): Prepare => onMembership(`UPDATE customer_memberships SET cancel_effective_date = '${lastDay}' WHERE id = $1`)

/** A customer's email changed at `at` (WQ254), as email-change.ts records it: Mo's, unless it says whose. */
export const emailChanged =
  (at: string, customerId: string = ID.member): Prepare =>
  async (db) =>
    void (await insert(db, 'audit_log', {
      at,
      actor_type: 'customer',
      actor_id: customerId,
      action: EMAIL_CHANGED_ACTION,
      entity_type: 'customer',
      entity_id: customerId,
      details: { channel: 'customer', how: 'account', from: 'old@example.com', to: 'new@example.com', changeId: crypto.randomUUID() },
    }))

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
export const confirmedOf = (quote: AccountCloseQuote): AccountCloseConfirmed => ({ passes: quote.passes.map(({ passId, sessionsLeft }) => ({ passId, sessionsLeft })) })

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
/** Mo's place at the event at a member's price, and at the full one once the membership is over. */
export const PLACE = { event: { eventId: ID.event, accountHolderAttending: true, guestsOver18Confirmed: true, attendees: [{ ...mo, isAccountHolder: true }] }, payment: cash(20) }
export const PLACE_IN_FULL = { ...PLACE, payment: cash(40) }
export const SOAP = { productVariantId: ID.variant, quantity: 2, unitPrice: 12, systemUnitPrice: 12 }
export const CANDLE = { productVariantId: ID.candleVariant, quantity: 1, unitPrice: 20, systemUnitPrice: 20 }
export const SOAP_ORDER = { products: [SOAP], payment: cash(24) }
/** A booking's session is over (and the day's one booking with it): taken back to this morning. */
export const sessionOver = (db: Db, bookingId: string | undefined) =>
  db.query("UPDATE sessions SET start_time = '2026-11-10 08:00:00+00', end_time = '2026-11-10 09:30:00+00' WHERE id = (SELECT session_id FROM bookings WHERE id = $1)", [bookingId ?? null])
