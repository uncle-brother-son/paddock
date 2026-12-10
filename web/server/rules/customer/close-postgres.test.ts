import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { AccountCloseInput, CustomerContext, CustomerOrderInput, PlaceOrderInput } from '@/contracts'
import type { Db, Tx } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { closeCodeOf } from '@/server/rules/email/close-emails'
import { cancelMembership } from '@/server/rules/memberships/cancel'
import { placeOrder } from '@/server/rules/orders/place-order'
import { placeWebsiteOrder } from '@/server/rules/orders/website-order'
import { confirmedOf, emailsGone, SECRET } from '@/server/rules/testing/close-account'
import { fixtures, insert } from '@/server/rules/testing/database'
import { deferred, waitingOn } from '@/server/rules/testing/race'
import { startRealPostgres, type RealPostgres } from '@/server/rules/testing/real-postgres'
import { FakeStripe } from '@/server/stripe/fake'
import { closeAccount, quoteAccountClose } from './close'
import { checkCloseCode, CODE_TRIES, sendCloseCode } from './close-code'
import { finishClosedAccounts } from './closed-accounts'
import { askForDataExport } from './data-export'

// Brief W92o (the W92 account plan's R5, L-A12) on real Postgres 17.6, each press on its own connection, as two requests
// have: an account closed at the very moment staff book its customer in, or the customer buys something or closes it in
// another tab; a code or a copy of their data asked for twice at once; guesses at a code sent together; and a closed
// account's name taken away while staff sell it something. All of them take the customer's row first, so whoever has it
// first is done first, and the other finds what it left: never closed over a booking nobody was told of, never a payment
// on an account its owner can't reach, and one close, one code, one copy. A membership renewed or cancelled at that
// moment takes only the membership's row, which the close takes too: never an end set by dates that have moved on, and
// never two cancels.
//
// The held races fix who is first: the first press's transaction is kept open after all it writes until Postgres reports
// the second waiting on the customer (or the membership). The rest run free.

vi.setConfig({ testTimeout: 60_000 })

let pg: RealPostgres
let first: Db
let second: Db
let third: Db
let serviceType: string
let band: string
let plan: string
let staffId: string

beforeAll(async () => {
  vi.stubEnv('LINK_SIGNING_SECRET', SECRET)
  vi.stubEnv('ORDER_SWITCH', 'website_orders')
  pg = await startRealPostgres()
  first = pg.connect()
  second = pg.connect()
  third = pg.connect()
  serviceType = await fixtures.serviceType(first)
  band = await fixtures.band(first, { price: '20.00' })
  plan = await fixtures.plan(first, { name: 'Core', level: 'core', sessions_included: 4, price_monthly: '40.00' })
  staffId = await insert(first, 'staff', { role: 'staff', first_name: 'Jo', last_name: 'Staff', email: 'w92o-race@example.com', can_issue_refunds: true })
  // The website sells sessions up to this day (WQ66).
  await first.query("INSERT INTO sessions_made_up_to (made_up_to) VALUES ('2031-12-31')")
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await pg.stop()
})

/** A £20 session on a day of its own. */
let day = 0
function session(): Promise<string> {
  day += 1
  const at = (hour: number) => new Date(Date.UTC(2030, 0, day, hour)).toISOString()
  return fixtures.session(first, { service_type_id: serviceType, band_id: band, capacity: 10, start_time: at(10), end_time: at(11) })
}

interface Scene {
  customer: CustomerContext
  stripe: FakeStripe
}
/** A signed-in customer with nothing to sort out first. */
async function account(fields: Record<string, unknown> = {}): Promise<Scene> {
  const authUserId = crypto.randomUUID()
  await pg.admin.unsafe(`INSERT INTO auth.users (id) VALUES ('${authUserId}')`)
  const email = `w92o-${authUserId.slice(0, 8)}@example.com`
  const customerId = await fixtures.customer(first, { email, auth_user_id: authUserId, ...fields })
  return { customer: { customerId, authUserId, email, loginEmail: email }, stripe: new FakeStripe({ idTag: authUserId.slice(0, 8) }) }
}
/** The same, with a £40-a-month membership started long ago, renewing in 20 days: closed now it ends then, with nothing more to pay. */
async function member(): Promise<Scene & { membershipId: string; subscription: string }> {
  const scene = await account()
  const subscription = `sub_w92o_${scene.customer.customerId.slice(0, 8)}`
  const membershipId = await fixtures.membership(first, { customer_id: scene.customer.customerId, plan_id: plan, billing_frequency: 'monthly', stripe_subscription_id: subscription })
  const [row] = await first.query<{ next: string }>(
    "UPDATE customer_memberships SET start_date = (now() AT TIME ZONE 'Europe/London')::date - 200, next_renewal_date = (now() AT TIME ZONE 'Europe/London')::date + 20 WHERE id = $1 RETURNING next_renewal_date::text AS next",
    [membershipId]
  )
  scene.stripe.addPrice('price_w92o', 4000, 'month')
  scene.stripe.addSubscription(subscription, 'cus_w92o', 'price_w92o')
  // Stripe renews on the row's day, at 12:00 UTC: that day in London in winter and summer alike.
  const renews = Date.parse(`${String(row?.next)}T12:00:00Z`) / 1000
  scene.stripe.setSubscription(subscription, { anchor: renews, periodEnd: renews })
  return { ...scene, membershipId, subscription }
}

// --- The presses

type Answered = { answered: Record<string, unknown> } | { refused: string; blockers?: string[] }
const outcome = (work: Promise<unknown>): Promise<Answered> =>
  work.then(
    (value) => ({ answered: value as Record<string, unknown> }),
    (err: unknown) => {
      if (!(err instanceof ApiError)) return { refused: String(err) }
      const details = err.details as { reason?: string; quote?: { blockers: Array<{ kind: string }> } } | undefined
      return { refused: details?.reason ?? err.code, ...(details?.quote ? { blockers: details.quote.blockers.map((one) => one.kind) } : {}) }
    }
  )
type Press = (db: Db) => Promise<Answered>

/** What their page has before Close my account is pressed: the code just emailed to them, and what it shows closing does. */
async function readyToClose({ customer, stripe }: Scene): Promise<AccountCloseInput> {
  await sendCloseCode(first, { customer })
  const [code] = await first.query<{ id: string }>('SELECT id::text AS id FROM account_close_codes WHERE customer_id = $1::uuid', [customer.customerId])
  const quote = await quoteAccountClose(first, customer, { stripe: () => stripe, startedAt: Date.now() })
  expect(quote.canClose).toBe(true)
  return { code: await closeCodeOf(SECRET, String(code?.id)), confirmed: confirmedOf(quote) }
}
const closing =
  ({ customer, stripe }: Scene, input: AccountCloseInput): Press =>
  (db) =>
    outcome(closeAccount(db, input, { customer, requestId: crypto.randomUUID(), startedAt: Date.now(), stripe: () => stripe }))

const HOLDER = { name: 'Sam Test', dateOfBirth: '1990-01-01' }
/** Staff book them in for a £20 session, paid in cash. */
const bookedByStaff = ({ customer }: Scene, sessionId: string): Press => {
  const input: PlaceOrderInput = {
    customerId: customer.customerId,
    bookings: [{ sessionId, guests: [{ ...HOLDER, email: 'sam@example.com' }], redemptionSource: 'paid', lineId: 'line-0' }],
    payment: { method: 'cash' },
    confirmed: { toCollect: 20 },
  }
  return (db) => outcome(placeOrder(db, input, { actor: { type: 'staff', id: staffId }, requestId: crypto.randomUUID() }))
}
/** They buy the same on the website, in another tab: a £20 card payment to make. */
const boughtOnline = ({ customer, stripe }: Scene, sessionId: string): Press => {
  const input = { bookings: [{ lineId: 'line-0', session: sessionId, people: 1, guests: [HOLDER] }], agreed: { terms: true, safety: true }, confirmed: { amountDue: '20.00', toPay: '20.00' } } as CustomerOrderInput
  return (db) =>
    outcome(
      placeWebsiteOrder(db, input, { kind: 'customer', customerId: customer.customerId }, {
        requestId: crypto.randomUUID(),
        startedAt: Date.now(),
        stripe: () => stripe,
        codeLimiter: null,
        waiverVersion: async () => '2026-11-27T10:15:02Z',
        orderToken: async () => null,
      })
    )
}
const codeAskedFor =
  ({ customer }: Scene): Press =>
  (db) =>
    outcome(sendCloseCode(db, { customer }))
const copyAskedFor =
  ({ customer }: Scene): Press =>
  (db) =>
    outcome(askForDataExport(db, { customer, pressKey: crypto.randomUUID() }))

// --- Who is first

/** `db`, with its first transaction (or the `nth`) kept open once its work is done (every write made, nothing committed) until `finish`. */
function heldOpen(db: Db, nth = 1): { db: Db; pid: Promise<number>; finish(): void } {
  const release = deferred()
  let announce: (pid: number) => void = () => {}
  const pid = new Promise<number>((resolve) => {
    announce = resolve
  })
  let opened = 0
  const proxy = new Proxy(db, {
    get(target, property, receiver) {
      if (property !== 'transaction') return Reflect.get(target, property, receiver) as unknown
      return <T>(work: (tx: Tx) => Promise<T>): Promise<T> => {
        opened += 1
        if (opened !== nth) return target.transaction(work)
        return target.transaction(async (tx) => {
          const result = await work(tx)
          announce(Number((await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))[0]?.pid))
          await release.promise
          return result
        })
      }
    },
  })
  return { db: proxy, pid, finish: () => release.resolve() }
}

/** What the sessions behind `holder` wait on (on it, or on one that does), once `count` of them are there. */
async function waitedOnBehind(holder: number, count: number): Promise<string[][]> {
  const giveUpAt = Date.now() + 4_000
  while (Date.now() < giveUpAt) {
    const rows = await pg.admin.unsafe<{ pid: number }[]>(
      `WITH RECURSIVE queued(pid) AS (
         SELECT pid FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))
         UNION
         SELECT a.pid FROM pg_stat_activity a JOIN queued q ON q.pid = ANY(pg_blocking_pids(a.pid))
       ) SELECT pid FROM queued`,
      [holder]
    )
    if (rows.length >= count) return Promise.all(rows.map((row) => waitingOn(pg, row.pid)))
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`Fewer than ${count} waited on the holder.`)
}

/** `ahead` has written everything (in its `nth` transaction) and not committed; `behind` is then seen waiting on the customer's row (or `on`'s); then both go on. */
async function oneThenTheOther(ahead: Press, behind: Press, on = 'customers', nth = 1): Promise<[Answered, Answered]> {
  const holding = heldOpen(first, nth)
  const one = ahead(holding.db)
  const holder = await Promise.race([holding.pid, one.then((early) => Promise.reject(new Error(`The first ended before it could be held: ${JSON.stringify(early)}`)))])
  const other = behind(second)
  expect(await waitedOnBehind(holder, 1)).toEqual([[on]])
  holding.finish()
  return [await one, await other]
}

/** The same press twice, both seen waiting on the customer's row, held meanwhile by a third; then both go on, in turn. */
async function bothAtOnce({ customer }: Scene, press: Press): Promise<Answered[]> {
  const gate = heldOpen(third)
  const held = gate.db.transaction((tx) => tx.query('SELECT id FROM customers WHERE id = $1::uuid FOR NO KEY UPDATE', [customer.customerId]))
  const holder = await gate.pid
  const both = [press(first), press(second)]
  expect(await waitedOnBehind(holder, 2)).toEqual([['customers'], ['customers']])
  gate.finish()
  await held
  return Promise.all(both)
}

// --- What they leave

const left = async ({ customer }: Scene) => ({
  ...(
    await first.query<Record<string, unknown>>(
      `SELECT c.closed_at IS NOT NULL AS closed, c.auth_user_id IS NOT NULL AS linked, c.email = $2 AS their_email,
              (SELECT count(*)::int FROM account_close_codes k WHERE k.customer_id = c.id AND k.used_at IS NOT NULL) AS codes_used,
              (SELECT count(*)::int FROM audit_log a WHERE a.entity_id = c.id::text AND a.action = 'customer.account_closed') AS closes,
              (SELECT count(*)::int FROM email_outbox x WHERE x.kind = 'account_closed' AND x.subject_id = c.id) AS told,
              (SELECT count(*)::int FROM orders o WHERE o.customer_id = c.id) AS orders,
              (SELECT count(*)::int FROM bookings b WHERE b.customer_id = c.id) AS bookings
         FROM customers c WHERE c.id = $1::uuid`,
      [customer.customerId, customer.email]
    )
  )[0],
  login: (await pg.admin.unsafe(`SELECT 1 FROM auth.users WHERE id = '${customer.authUserId}'`)).length === 1,
})
const OPEN = { closed: false, linked: true, their_email: true, codes_used: 0, closes: 0, told: 0, orders: 0, bookings: 0, login: true }
const CLOSED = { closed: true, linked: false, their_email: false, codes_used: 1, closes: 1, told: 1, orders: 0, bookings: 0, login: false }
const DONE = { answered: { answer: { closed: true }, emails: [expect.stringMatching(/^account_closed:/)] } }

const rowsOf = async (entityId: string, action: string) => (await first.query('SELECT 1 FROM audit_log WHERE entity_id = $1 AND action = $2', [entityId, action])).length
const askedOfStripe = ({ stripe }: Scene, method: string) => stripe.calls.filter((call) => call.method === method).length

// ---------------------------------------------------------------------------------------------------------------------

describe('closed at the moment staff book them in (R5)', () => {
  it('the booking first: the close waits, then finds it and is refused; nothing is closed, and the code is still good', async () => {
    const scene = await account()
    const [desk, close] = await oneThenTheOther(bookedByStaff(scene, await session()), closing(scene, await readyToClose(scene)))
    expect([Object.keys(desk), close]).toEqual([['answered'], { refused: 'blocked', blockers: ['bookings'] }])
    expect(await left(scene)).toEqual({ ...OPEN, orders: 1, bookings: 1 })
  })

  it('the close first: staff’s booking waits, then goes on the closed record, which keeps its name until it is over', async () => {
    const scene = await account()
    const [close, desk] = await oneThenTheOther(closing(scene, await readyToClose(scene)), bookedByStaff(scene, await session()))
    expect([close, Object.keys(desk)]).toEqual([DONE, ['answered']])
    expect(await left(scene)).toEqual({ ...CLOSED, orders: 1, bookings: 1 })
    await emailsGone(first)
    const { waiting } = await finishClosedAccounts(first, scene.stripe, { requestId: 'w92o-race', limit: 1_000, budgetMs: 60_000 })
    expect(waiting.filter((one) => one.customerId === scene.customer.customerId)).toEqual([{ customerId: scene.customer.customerId, why: 'bookings' }])
  })

  it('both at once, free-running, with a membership to end: always booked; closed, or refused because of the booking (15 rounds)', async () => {
    for (let round = 0; round < 15; round += 1) {
      const scene = await member()
      const [close, desk] = await Promise.all([closing(scene, await readyToClose(scene))(second), bookedByStaff(scene, await session())(third)])
      expect([round, Object.keys(desk)]).toEqual([round, ['answered']])
      if ('answered' in close) {
        expect([round, close, await left(scene)]).toEqual([round, DONE, { ...CLOSED, orders: 1, bookings: 1 }])
      } else {
        expect([round, close, await left(scene)]).toEqual([round, { refused: 'blocked', blockers: ['bookings'] }, { ...OPEN, orders: 1, bookings: 1 }])
        expect(await rowsOf(scene.membershipId, 'membership.cancel_scheduled')).toBe(0)
      }
    }
  })
})

describe('closed while they buy something in another tab', () => {
  it('the order first: the close waits, then finds its payment still being taken', async () => {
    const scene = await account()
    const [order, close] = await oneThenTheOther(boughtOnline(scene, await session()), closing(scene, await readyToClose(scene)))
    expect(order).toMatchObject({ answered: { status: 'pending_payment', payment: { amount: '20.00' } } })
    expect(close).toEqual({ refused: 'blocked', blockers: ['payment_open'] })
    expect(await left(scene)).toEqual({ ...OPEN, orders: 1, bookings: 1 })
  })

  it('the close first: the order waits, then is refused, with nothing written and nothing to pay', async () => {
    const scene = await account()
    const [close, order] = await oneThenTheOther(closing(scene, await readyToClose(scene)), boughtOnline(scene, await session()))
    expect([close, order]).toEqual([DONE, { refused: 'cannot_buy' }])
    expect(await left(scene)).toEqual(CLOSED)
    expect(askedOfStripe(scene, 'paymentIntents.create')).toBe(0)
  })
})

// What changes a membership takes the membership's row and not the customer's: W40's cancel, and Stripe's notices.
describe('closed at the moment their membership changes', () => {
  const endedHere = async (scene: Scene & { membershipId: string }) => [await rowsOf(scene.membershipId, 'membership.cancel_scheduled'), askedOfStripe(scene, 'subscriptions.update')]
  const cancelledByStaff =
    ({ stripe, membershipId }: Scene & { membershipId: string }): Press =>
    (db) =>
      outcome(cancelMembership(db, membershipId, { actor: { channel: 'staff', id: staffId, canIssueRefunds: true }, requestId: crypto.randomUUID(), startedAt: Date.now(), stripe: () => stripe }))

  it('renewed first: the close waits at the membership, then finds its new dates; nothing is closed, and no end is set by the old ones', async () => {
    const scene = await member()
    const renewed: Press = (db) =>
      outcome(db.transaction((tx) => tx.query("UPDATE customer_memberships SET next_renewal_date = (next_renewal_date + interval '1 month')::date WHERE id = $1::uuid", [scene.membershipId])))
    const [, close] = await oneThenTheOther(renewed, closing(scene, await readyToClose(scene)), 'customer_memberships')
    expect(close).toEqual({ refused: 'try_again' })
    expect(await left(scene)).toEqual(OPEN)
    expect(await endedHere(scene)).toEqual([0, 0])
  })

  it('cancelled by staff first: the close waits at the membership, then finds that cancel on its way to Stripe; ended once', async () => {
    const scene = await member()
    // Stripe answers staff's cancel only once the close has had its answer.
    const answered = deferred()
    const { update } = scene.stripe.subscriptions
    scene.stripe.subscriptions.update = async (...args) => {
      await answered.promise
      return update(...args)
    }
    const input = await readyToClose(scene)
    const [staff, close] = await oneThenTheOther(cancelledByStaff(scene), (db) => closing(scene, input)(db).finally(() => answered.resolve()), 'customer_memberships', 2)
    expect(staff).toMatchObject({ answered: { stripeUpdated: true } })
    expect(close).toEqual({ refused: 'blocked', blockers: ['membership'] })
    expect(await left(scene)).toEqual(OPEN)
    expect(await endedHere(scene)).toEqual([1, 1])
  })

  it('the close first: staff’s cancel waits at the membership, then finds it set to end already; ended once', async () => {
    const scene = await member()
    expect(await oneThenTheOther(closing(scene, await readyToClose(scene)), cancelledByStaff(scene), 'customer_memberships')).toEqual([DONE, { refused: 'already_cancelling' }])
    expect(await left(scene)).toEqual(CLOSED)
    expect(await endedHere(scene)).toEqual([1, 1])
  })
})

describe('closed twice at once', () => {
  it('the code right in both: the second waits, then finds the account closed; one close, one email, and their membership ended once', async () => {
    const scene = await member()
    const answers = await bothAtOnce(scene, closing(scene, await readyToClose(scene)))
    expect(answers).toHaveLength(2)
    expect(answers).toEqual(expect.arrayContaining([DONE, { refused: 'CUSTOMER_NOT_LINKED' }]))
    expect(await left(scene)).toEqual(CLOSED)
    expect([await rowsOf(scene.membershipId, 'membership.cancel_scheduled'), askedOfStripe(scene, 'subscriptions.update')]).toEqual([1, 1])
  })

  it('pressed as the first has used the code: the second waits at the code, then finds it used', async () => {
    const scene = await member()
    const input = await readyToClose(scene)
    expect(await oneThenTheOther(closing(scene, input), closing(scene, input), 'account_close_codes')).toEqual([DONE, { refused: 'code_expired' }])
    expect(await left(scene)).toEqual(CLOSED)
    expect([await rowsOf(scene.membershipId, 'membership.cancel_scheduled'), askedOfStripe(scene, 'subscriptions.update')]).toEqual([1, 1])
  })

  // `blocked`: the second read their membership just after the first committed, its end still on its way to Stripe.
  it('the same, free-running: closed once, and the other refused, whatever it found first (15 rounds)', async () => {
    for (let round = 0; round < 15; round += 1) {
      const scene = await member()
      const input = await readyToClose(scene)
      const answers = await Promise.all([closing(scene, input)(second), closing(scene, input)(third)])
      expect([round, answers.filter((one) => 'answered' in one)]).toEqual([round, [DONE]])
      expect(['CUSTOMER_NOT_LINKED', 'code_expired', 'blocked']).toContain(answers.flatMap((one) => ('refused' in one ? [one.refused] : []))[0])
      expect([round, await left(scene)]).toEqual([round, CLOSED])
      expect([await rowsOf(scene.membershipId, 'membership.cancel_scheduled'), askedOfStripe(scene, 'subscriptions.update')]).toEqual([1, 1])
    }
  })
})

it.each([
  ['a code', codeAskedFor],
  ['a copy of their data', copyAskedFor],
])('%s asked for in another tab as the account closes: it waits, then finds the sign-in is nobody’s; nothing is owed', async (_what, asked) => {
  const scene = await account()
  expect(await oneThenTheOther(closing(scene, await readyToClose(scene)), asked(scene))).toEqual([DONE, { refused: 'CUSTOMER_NOT_LINKED' }])
  expect(await left(scene)).toEqual(CLOSED)
  const owed = await first.query<{ kind: string }>(
    'SELECT kind FROM email_outbox WHERE subject_id = $1::uuid OR subject_id IN (SELECT id FROM account_close_codes WHERE customer_id = $1::uuid) ORDER BY kind',
    [scene.customer.customerId]
  )
  expect(owed.map((row) => row.kind)).toEqual(['account_close_code', 'account_closed'])
})

describe('the code', () => {
  it('asked for twice at once: one is sent, and the other told to wait', async () => {
    const scene = await account()
    const [one, two] = await oneThenTheOther(codeAskedFor(scene), codeAskedFor(scene))
    expect([Object.keys(one), two]).toEqual([['answered'], { refused: 'too_soon' }])
    const sent = await first.query('SELECT 1 FROM email_outbox x JOIN account_close_codes k ON k.id = x.subject_id WHERE k.customer_id = $1::uuid', [scene.customer.customerId])
    expect(sent).toHaveLength(1)
  })

  it('a dozen guesses sent together take turns: five are counted, and then the right one is no good either', async () => {
    const scene = await account()
    const { code } = await readyToClose(scene)
    const wrong = Array.from({ length: 12 }, (_, i) => String((Number(code) + 1 + i) % 1_000_000).padStart(6, '0'))
    const { customerId } = scene.customer
    const answers = await Promise.all(wrong.map((guess, i) => outcome(checkCloseCode([first, second, third][i % 3] as Db, customerId, guess))))
    const refused = answers.map((one) => ('refused' in one ? one.refused : 'let in')).sort()
    expect(refused).toEqual([...Array<string>(8).fill('code_expired'), ...Array<string>(CODE_TRIES - 1).fill('code_wrong')])
    expect(await first.query('SELECT tries FROM account_close_codes WHERE customer_id = $1::uuid', [customerId])).toEqual([{ tries: CODE_TRIES }])
    expect(await outcome(checkCloseCode(first, customerId, code))).toEqual({ refused: 'code_expired' })
  })
})

it('a copy of their data asked for twice at once: one is owed, and the other told to wait', async () => {
  const scene = await account()
  const [one, two] = await oneThenTheOther(copyAskedFor(scene), copyAskedFor(scene))
  expect([Object.keys(one), two]).toEqual([['answered'], { refused: 'too_soon' }])
  expect(await first.query("SELECT 1 FROM email_outbox WHERE kind = 'data_export' AND subject_id = $1::uuid", [scene.customer.customerId])).toHaveLength(1)
})

it('a closed account’s name being taken away as staff sell it something: it waits, then finds the booking and keeps the name', async () => {
  const scene = await account()
  expect(await closing(scene, await readyToClose(scene))(first)).toEqual(DONE)
  await emailsGone(first)
  const finish: Press = (db) => outcome(finishClosedAccounts(db, scene.stripe, { requestId: 'w92o-race', limit: 1_000, budgetMs: 60_000 }))
  const [desk, run] = await oneThenTheOther(bookedByStaff(scene, await session()), finish)
  expect(Object.keys(desk)).toEqual(['answered'])
  expect(run).toMatchObject({ answered: { failed: [], waiting: expect.arrayContaining([{ customerId: scene.customer.customerId, why: 'bookings' }]) } })
  expect(await first.query('SELECT first_name, anonymised_at FROM customers WHERE id = $1::uuid', [scene.customer.customerId])).toEqual([{ first_name: 'Sam', anonymised_at: null }])
})
