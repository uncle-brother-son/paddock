import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db } from '@/server/db'
import { FakeKlaviyo } from '@/server/rules/testing/fake-klaviyo'
import { FakeStripe } from '@/server/stripe/fake'
import { fixtures, insert, startTestDatabase, type TestDatabase } from '@/server/rules/testing/database'
import { lapseSweep, type LapseSweepOptions } from '@/server/rules/bookings/lapse-sweep'
import { finishClosedAccounts, type ClosedAccountsResult } from '@/server/rules/customer/closed-accounts'
import { runKlaviyo, type KlaviyoRun } from '@/server/rules/klaviyo/run'
import { fillCardExpiries, type CardExpiryFillOptions } from '@/server/rules/customers/card-expiry-fill'
import { queueClubEmails } from '@/server/rules/email/club-emails'
import { queueDueEmails } from '@/server/rules/email/due-emails'
import { queueDueReminders } from '@/server/rules/email/reminders'
import { reconcile, type ReconcileOptions } from '@/server/rules/orders/reconcile'
import type { StripeClient } from '@/server/stripe/client'
import { runScheduledReconcile, SCHEDULED_DEPS, withScheduled, type ScheduledDeps } from './scheduled'

// W12 item 4: the scheduled handler (server/scheduled.ts) the custom worker adds, tested as Cloudflare calls
// it: `scheduled(controller, env, ctx)`, with the database from env.HYPERDRIVE and Stripe from
// env.STRIPE_SECRET_KEY, here PGlite with the live schema and FakeStripe through the handler's deps.

let database: TestDatabase
beforeAll(async () => {
  database = await startTestDatabase({ schema: 'live' })
})
afterAll(() => database.stop())

function depsFor(stripe: FakeStripe) {
  const opened: string[] = []
  const secrets: string[] = []
  const logged: Array<Record<string, unknown>> = []
  let closed = 0
  const deps: ScheduledDeps = {
    openDb(connectionString) {
      opened.push(connectionString)
      // The handler closes what it opened; the test database stays open for the next test.
      return Object.assign(Object.create(database.db) as Db, { close: async () => void (closed += 1) })
    },
    stripe(secretKey) {
      secrets.push(secretKey)
      return stripe
    },
    log: (entry) => logged.push(entry),
    reconcile,
    lapseSweep,
  }
  return { deps, opened, secrets, logged, closed: () => closed }
}

const env = { HYPERDRIVE: { connectionString: 'postgres://hyperdrive.test/paddock' }, STRIPE_SECRET_KEY: 'sk_test_scheduled' }

describe('the scheduled handler', () => {
  it("passes every request to OpenNext's own fetch handler, unchanged", async () => {
    const fetch = vi.fn(async () => new Response('from OpenNext'))
    const worker = withScheduled({ fetch })
    expect(worker.fetch).toBe(fetch)
  })

  it("W59 (W35 audit row 33): the run's log names every item by its outcome, a refund that failed later too, and keeps the count of those left", async () => {
    const stripe = new FakeStripe()
    const seen = depsFor(stripe)
    const answer = {
      refundsWaiting: 0, paymentsWatched: 0, checked: 2, finalised: 0, undone: 0, refunds: 1, left: 1, deferred: 0, stripeRefused: false,
      items: [
        { kind: 'refund_watch', id: 'claim-1', outcome: 'refund_failed', reason: 'failed_later' },
        { kind: 'order', id: 'order-1', outcome: 'left', reason: 'several_payments' },
      ],
    } as unknown as Awaited<ReturnType<typeof reconcile>>
    const worker = withScheduled({ fetch: async () => new Response('') }, { ...seen.deps, reconcile: async () => answer })
    const waited: Array<Promise<unknown>> = []
    await worker.scheduled({ scheduledTime: Date.parse('2026-11-10T12:05:00Z'), cron: '*/5 * * * *' }, env, { waitUntil: (promise) => waited.push(promise) })
    await waited[0]
    expect(seen.logged.find((entry) => entry['event'] === 'reconcile.run')).toMatchObject({
      leftCount: 1,
      left: [{ kind: 'order', id: 'order-1', reason: 'several_payments' }],
      handled: { refund_failed: [{ kind: 'refund_watch', id: 'claim-1', reason: 'failed_later' }] },
    })
  })

  it('hands one reconcile run to ctx.waitUntil, as the system, from the env bindings; logs its counts; closes the database', async () => {
    const stripe = new FakeStripe()
    const seen = depsFor(stripe)
    const worker = withScheduled({ fetch: async () => new Response('') }, seen.deps)
    const waited: Array<Promise<unknown>> = []
    await worker.scheduled({ scheduledTime: Date.parse('2026-11-10T12:05:00Z'), cron: '*/5 * * * *' }, env, { waitUntil: (promise) => waited.push(promise) })
    expect(waited).toHaveLength(1)
    const result = await waited[0]
    // W47, a named difference: `paymentsWatched` (payments still watched after their change was undone by hand).
    expect(result).toEqual({ refundsWaiting: 0, paymentsWatched: 0, checked: 0, finalised: 0, undone: 0, refunds: 0, left: 0, deferred: 0, stripeRefused: false, items: [] })
    expect(seen.opened).toEqual([env.HYPERDRIVE.connectionString])
    expect(seen.secrets).toEqual([env.STRIPE_SECRET_KEY])
    expect(seen.closed()).toBe(1)
    expect(seen.logged).toEqual([
      // W32a: the log line carries how many watched refunds are still on their way at Stripe.
      // W47, a named difference: and how many payments are still watched.
      { event: 'reconcile.run', requestId: 'reconcile-2026-11-10T12:05:00.000Z', checked: 0, finalised: 0, undone: 0, refunds: 0, leftCount: 0, left: [], handled: {}, deferred: 0, stripeRefused: false, refundsWaiting: 0, paymentsWatched: 0 },
    ])
    // Found nothing: no Stripe call at all.
    expect(stripe.calls).toEqual([])
  })

  it('runs as the system, with the scheduled bounds (50 items, 120 s), no press deadline', async () => {
    const seen = depsFor(new FakeStripe())
    const asked: ReconcileOptions[] = []
    await runScheduledReconcile(env, Date.parse('2026-11-10T12:10:00Z'), { ...seen.deps, reconcile: (db, stripe, options) => (asked.push(options), reconcile(db, stripe, options)) })
    // W42a: the switch is passed from the handler's env (a scheduled run's isn't copied into process.env). Unset here: null, every kind off.
    // W67 (L-new): and the day's interval reads, which only the scheduled run makes.
    expect(asked).toEqual([{ actor: { type: 'system', id: null }, requestId: 'reconcile-2026-11-10T12:10:00.000Z', maxItems: 50, budgetMs: 120_000, orderSwitch: null, readerLocationId: null, readIntervals: true }])
  })

  it("W42a: the run is given the Worker's ORDER_SWITCH secret from the handler's env, for `card_moves` on an order it finalises", async () => {
    const seen = depsFor(new FakeStripe())
    const asked: ReconcileOptions[] = []
    await runScheduledReconcile({ ...env, ORDER_SWITCH: 'no_stripe,membership,card_moves' }, Date.parse('2026-11-10T12:15:00Z'), { ...seen.deps, reconcile: (db, stripe, options) => (asked.push(options), reconcile(db, stripe, options)) })
    expect(asked.map((options) => options.orderSwitch)).toEqual(['no_stripe,membership,card_moves'])
  })

  it("W134: and TERMINAL_LOCATION_ID, the same way, so it can tell the club's reader to stop", async () => {
    const seen = depsFor(new FakeStripe())
    const asked: ReconcileOptions[] = []
    await runScheduledReconcile({ ...env, TERMINAL_LOCATION_ID: 'tml_club' }, Date.parse('2026-11-10T12:15:00Z'), { ...seen.deps, reconcile: (db, stripe, options) => (asked.push(options), reconcile(db, stripe, options)) })
    expect(asked.map((options) => options.readerLocationId)).toEqual(['tml_club'])
  })

  // --- W43 (brief items 1 and 2): the lapse sweep runs before reconcile, handed the switch from the handler's env.

  /** A member's credit seat awaiting payment, its deadline a minute ago. */
  async function lapsedBooking(): Promise<{ bookingId: string; sessionId: string }> {
    const serviceType = await fixtures.serviceType(database.db)
    const customerId = await fixtures.customer(database.db)
    const sessionId = await fixtures.session(database.db, { service_type_id: serviceType, total_booked: 1 })
    const bookingId = await fixtures.booking(database.db, {
      session_id: sessionId,
      customer_id: customerId,
      status: 'payment_needed',
      redemption_source: 'membership_credit',
      payment_due_by: new Date(Date.now() - 60_000).toISOString(),
      start_time: '2030-06-15 10:00:00+00',
      end_time: '2030-06-15 11:00:00+00',
    })
    await insert(database.db, 'booking_guests', { booking_id: bookingId, guest_type: 'account_holder', guest_name: 'Mo Member', unit_price: '20', pay_by: 'membership_credit' })
    return { bookingId, sessionId }
  }
  const statusOf = async (bookingId: string) => (await database.db.query<{ status: string; cancel_reason: string | null }>('SELECT status, cancel_reason FROM bookings WHERE id = $1', [bookingId]))[0]

  it('W43: the lapse sweep is run before reconcile, handed the switch from the env (never process.env), the run\'s time in its request id, and the scheduled cap', async () => {
    const seen = depsFor(new FakeStripe())
    const order: string[] = []
    const asked: LapseSweepOptions[] = []
    vi.stubEnv('ORDER_SWITCH', 'lapse_sweep')
    try {
      // The environment names the kind; the handler's env doesn't: the sweep is told it is off.
      await runScheduledReconcile(env, Date.parse('2026-11-10T12:20:00Z'), {
        ...seen.deps,
        lapseSweep: (db, options) => (order.push('sweep'), asked.push(options), lapseSweep(db, options)),
        reconcile: (db, stripe, options) => (order.push('reconcile'), reconcile(db, stripe, options)),
      })
      await runScheduledReconcile({ ...env, ORDER_SWITCH: 'no_stripe,lapse_sweep' }, Date.parse('2026-11-10T12:25:00Z'), {
        ...seen.deps,
        lapseSweep: (db, options) => (order.push('sweep'), asked.push(options), lapseSweep(db, options)),
        reconcile: (db, stripe, options) => (order.push('reconcile'), reconcile(db, stripe, options)),
      })
    } finally {
      vi.unstubAllEnvs()
    }
    expect(order).toEqual(['sweep', 'reconcile', 'sweep', 'reconcile'])
    expect(asked).toEqual([
      { requestId: 'lapse-sweep-2026-11-10T12:20:00.000Z', orderSwitch: null, maxItems: 50 },
      { requestId: 'lapse-sweep-2026-11-10T12:25:00.000Z', orderSwitch: 'no_stripe,lapse_sweep', maxItems: 50 },
    ])
    // Nothing was due: the sweep logs nothing, and the run's log is reconcile's line alone.
    expect(seen.logged.map((entry) => entry['event'])).toEqual(['reconcile.run', 'reconcile.run'])
  })

  it("W43: a booking past its deadline is left by a run whose switch doesn't name `lapse_sweep`, and lapsed by one that does, with a log line; no Stripe call", async () => {
    const stripe = new FakeStripe()
    const seen = depsFor(stripe)
    const { bookingId, sessionId } = await lapsedBooking()
    await runScheduledReconcile({ ...env, ORDER_SWITCH: 'no_stripe,saved_card,reader,membership,booking_changes,reader_flows' }, Date.parse('2026-11-10T12:30:00Z'), seen.deps)
    expect(await statusOf(bookingId)).toEqual({ status: 'payment_needed', cancel_reason: null })
    expect(seen.logged.map((entry) => entry['event'])).toEqual(['reconcile.run'])

    await runScheduledReconcile({ ...env, ORDER_SWITCH: 'no_stripe,saved_card,reader,membership,booking_changes,reader_flows,lapse_sweep' }, Date.parse('2026-11-10T12:35:00Z'), seen.deps)
    expect(await statusOf(bookingId)).toEqual({ status: 'cancelled', cancel_reason: 'membership_lapsed' })
    expect((await database.db.query<{ total_booked: number }>('SELECT total_booked FROM sessions WHERE id = $1', [sessionId]))[0]?.total_booked).toBe(0)
    expect(seen.logged.slice(1)).toEqual([
      { event: 'lapse_sweep.run', requestId: 'reconcile-2026-11-10T12:35:00.000Z', lapsed: 1, left: 0, failed: 0, storeCreditRefunded: 0, more: false, notLapsed: [] },
      expect.objectContaining({ event: 'reconcile.run', requestId: 'reconcile-2026-11-10T12:35:00.000Z' }),
    ])
    const rows = await database.db.query<{ actor_type: string; request_id: string }>("SELECT actor_type, request_id FROM audit_log WHERE entity_type = 'booking' AND entity_id = $1 AND action = 'booking.lapsed'", [bookingId])
    expect(rows).toEqual([{ actor_type: 'system', request_id: 'lapse-sweep-2026-11-10T12:35:00.000Z' }])
    expect(stripe.calls).toEqual([])
  })

  it('W43: a sweep that throws is logged and never stops reconcile; a booking it left or failed on is named in its log line', async () => {
    const seen = depsFor(new FakeStripe())
    let reconciled = 0
    const counting: ScheduledDeps['reconcile'] = (db, stripe, options) => ((reconciled += 1), reconcile(db, stripe, options))
    await runScheduledReconcile({ ...env, ORDER_SWITCH: 'lapse_sweep' }, 0, { ...seen.deps, reconcile: counting, lapseSweep: async () => Promise.reject(new Error('sweep broke')) })
    await runScheduledReconcile({ ...env, ORDER_SWITCH: 'lapse_sweep' }, 0, {
      ...seen.deps,
      reconcile: counting,
      lapseSweep: async () => ({
        ran: true,
        lapsed: 1,
        left: 1,
        failed: 1,
        storeCreditRefunded: 20,
        more: true,
        items: [
          { bookingId: 'b1', outcome: 'lapsed', kind: 'cancel_credit', back: true, kept: null, storeCreditRefunded: 20, addonCreditsReturned: 0 },
          { bookingId: 'b2', outcome: 'left', reason: 'reader_payment_open' },
          { bookingId: 'b3', outcome: 'failed', error: 'Error: no' },
        ],
      }),
    })
    expect(reconciled).toBe(2)
    expect(seen.logged.filter((entry) => String(entry['event']).startsWith('lapse_sweep'))).toEqual([
      { event: 'lapse_sweep.failed', requestId: 'reconcile-1970-01-01T00:00:00.000Z', error: 'Error: sweep broke' },
      {
        event: 'lapse_sweep.run',
        requestId: 'reconcile-1970-01-01T00:00:00.000Z',
        lapsed: 1,
        left: 1,
        failed: 1,
        storeCreditRefunded: 20,
        more: true,
        notLapsed: [
          { id: 'b2', outcome: 'left', reason: 'reader_payment_open' },
          { id: 'b3', outcome: 'failed', reason: 'Error: no' },
        ],
      },
    ])
  })

  it("W43: scheduled.ts never reads process.env (the run's switch is the handler's env)", () => {
    const source = readFileSync(path.join(__dirname, 'scheduled.ts'), 'utf8')
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    expect(code).not.toMatch(/process\.env/)
    expect(code).toMatch(/deps\.lapseSweep\(db, \{ requestId: `lapse-sweep-\$\{new Date\(scheduledTime\)\.toISOString\(\)\}`, orderSwitch: env\.ORDER_SWITCH \?\? null, maxItems: SCHEDULED_LIMITS\.maxItems \}\)/)
    const sweep = readFileSync(path.join(__dirname, 'rules/bookings/lapse-sweep.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    expect(sweep).not.toMatch(/process\.env/)
  })

  it('with a binding or the secret missing: logs it and runs nothing', async () => {
    const seen = depsFor(new FakeStripe())
    expect(await runScheduledReconcile({ STRIPE_SECRET_KEY: 'sk_test_x' }, 0, seen.deps)).toBeNull()
    expect(await runScheduledReconcile({ HYPERDRIVE: { connectionString: 'x' } }, 0, seen.deps)).toBeNull()
    expect(seen.opened).toEqual([])
    expect(seen.logged.map((entry) => entry['missing'])).toEqual([['HYPERDRIVE'], ['STRIPE_SECRET_KEY']])
  })

  it('a run that throws is logged, the database still closed, and the error left to the platform', async () => {
    const stripe = new FakeStripe()
    const seen = depsFor(stripe)
    const broken = { ...seen.deps, openDb: () => Object.assign(Object.create(database.db) as Db, { query: async () => Promise.reject(new Error('no database')), close: async () => undefined }) }
    await expect(runScheduledReconcile(env, 0, broken)).rejects.toThrow('no database')
    // W14 (W11-9): the secrets' pruning fails first, is logged, and never stops the run.
    expect(seen.logged).toEqual([
      { event: 'idempotency.secrets_not_pruned', requestId: 'reconcile-1970-01-01T00:00:00.000Z', error: 'Error: no database' },
      { event: 'reconcile.failed', requestId: 'reconcile-1970-01-01T00:00:00.000Z', error: 'Error: no database' },
    ])
  })

  it('W14 (W11-9): a run takes stored client secrets out once they are past the pending window', async () => {
    const stripe = new FakeStripe()
    const seen = depsFor(stripe)
    await database.db.query(
      `INSERT INTO api_idempotency (key, actor_type, actor_id, endpoint, request_hash, status, response, http_status, created_at)
       VALUES ('w14-secret-key-0001', 'staff', 's1', 'POST /api/v1/staff/terminal/setup-intents', 'h', 'done', $1, 200, now() - interval '1 hour')`,
      [{ ok: true, data: { clientSecret: 'seti_secret', setupIntentId: 'seti_1', stripeCustomerId: 'cus_1' } } as { [key: string]: unknown }]
    )
    await runScheduledReconcile(env, 0, seen.deps)
    const [row] = await database.db.query<{ response: { data: Record<string, unknown> } }>(`SELECT response FROM api_idempotency WHERE key = 'w14-secret-key-0001'`)
    expect(row?.response.data).toEqual({ setupIntentId: 'seti_1', stripeCustomerId: 'cus_1' })
    expect(seen.logged[0]).toMatchObject({ event: 'idempotency.secrets_pruned', pruned: 1 })
  })

  // --- W92d (migration 043, L-A15): the card-expiry fill runs after reconcile, handed the switch from the handler's env.

  it("W92d: the card-expiry fill runs after reconcile, with reconcile's Stripe client (one a run) and the switch from the env, never process.env", async () => {
    const stripe = new FakeStripe()
    const seen = depsFor(stripe)
    const order: string[] = []
    const asked: CardExpiryFillOptions[] = []
    const clients: StripeClient[] = []
    const deps: ScheduledDeps = {
      ...seen.deps,
      reconcile: (db, client, options) => (order.push('reconcile'), clients.push(client), reconcile(db, client, options)),
      cardExpiryFill: (db, client, options) => (order.push('fill'), clients.push(client), asked.push(options), fillCardExpiries(db, client, options)),
    }
    vi.stubEnv('ORDER_SWITCH', 'card_expiry_fill')
    try {
      // The environment names the kind; the handler's env doesn't: the fill is told it is off.
      await runScheduledReconcile(env, Date.parse('2026-12-05T09:00:00Z'), deps)
      await runScheduledReconcile({ ...env, ORDER_SWITCH: 'no_stripe,card_expiry_fill' }, Date.parse('2026-12-05T09:05:00Z'), deps)
    } finally {
      vi.unstubAllEnvs()
    }
    expect(order).toEqual(['reconcile', 'fill', 'reconcile', 'fill'])
    expect(asked).toEqual([{ orderSwitch: null }, { orderSwitch: 'no_stripe,card_expiry_fill' }])
    expect(clients.every((client) => client === stripe)).toBe(true)
    // One Stripe client a run, shared by reconcile and the fill.
    expect(seen.secrets).toEqual([env.STRIPE_SECRET_KEY, env.STRIPE_SECRET_KEY])
    // Nothing to fill: no line of its own, and Stripe asked nothing.
    expect(seen.logged.map((entry) => entry['event'])).toEqual(['reconcile.run', 'reconcile.run'])
    expect(stripe.calls).toEqual([])
  })

  it("W92d: a saved card with no expiry is left by a run whose switch doesn't name `card_expiry_fill`, and filled by one that does, with a log line; Stripe is only read", async () => {
    const stripe = new FakeStripe()
    const seen = depsFor(stripe)
    const deps: ScheduledDeps = { ...seen.deps, cardExpiryFill: fillCardExpiries }
    const customerId = await fixtures.customer(database.db, { saved_payment_method_id: 'pm_w92d_scheduled', saved_card_last4: '4242', saved_card_brand: 'visa' })
    stripe.addCard('pm_w92d_scheduled', { last4: '4242', brand: 'visa', exp_month: 3, exp_year: 2027 })
    const expiryOf = async () =>
      (await database.db.query<{ month: number | null; year: number | null }>('SELECT saved_card_exp_month AS month, saved_card_exp_year AS year FROM customers WHERE id = $1', [customerId]))[0]
    await runScheduledReconcile({ ...env, ORDER_SWITCH: 'no_stripe,lapse_sweep,card_moves' }, Date.parse('2026-12-05T09:10:00Z'), deps)
    expect(await expiryOf()).toEqual({ month: null, year: null })
    expect(stripe.calls).toEqual([])
    expect(seen.logged.map((entry) => entry['event'])).toEqual(['reconcile.run'])

    await runScheduledReconcile({ ...env, ORDER_SWITCH: 'no_stripe,lapse_sweep,card_moves,card_expiry_fill' }, Date.parse('2026-12-05T09:15:00Z'), deps)
    expect(await expiryOf()).toEqual({ month: 3, year: 2027 })
    expect(seen.logged.slice(1)).toEqual([
      expect.objectContaining({ event: 'reconcile.run', requestId: 'reconcile-2026-12-05T09:15:00.000Z' }),
      { event: 'card_expiry_fill.run', requestId: 'reconcile-2026-12-05T09:15:00.000Z', filled: 1, noExpiry: 0, noLastFour: 0, changed: 0, failed: [], left: 0 },
    ])
    expect(stripe.calls.map((call) => call.method)).toEqual(['paymentMethods.retrieve'])
  })

  it('W92d: a fill that throws is logged and never stops the run (reconcile answered, the database closed); its log line names each failed customer', async () => {
    const seen = depsFor(new FakeStripe())
    const broken = await runScheduledReconcile({ ...env, ORDER_SWITCH: 'card_expiry_fill' }, 0, { ...seen.deps, cardExpiryFill: async () => Promise.reject(new Error('fill broke')) })
    expect(broken).toMatchObject({ checked: 0, left: 0 })
    expect(seen.closed()).toBe(1)
    await runScheduledReconcile({ ...env, ORDER_SWITCH: 'card_expiry_fill' }, 0, {
      ...seen.deps,
      cardExpiryFill: async () => ({
        ran: true,
        left: 4,
        items: [
          { customerId: 'c1', outcome: 'filled' },
          { customerId: 'c2', outcome: 'no_expiry' },
          { customerId: 'c3', outcome: 'changed' },
          { customerId: 'c4', outcome: 'failed', error: 'Error: no' },
          // W92e2: a card picked for its last four alone, which Stripe's card doesn't give.
          { customerId: 'c5', outcome: 'no_last_four' },
        ],
      }),
    })
    expect(seen.logged.filter((entry) => String(entry['event']).startsWith('card_expiry_fill'))).toEqual([
      { event: 'card_expiry_fill.failed', requestId: 'reconcile-1970-01-01T00:00:00.000Z', error: 'Error: fill broke' },
      { event: 'card_expiry_fill.run', requestId: 'reconcile-1970-01-01T00:00:00.000Z', filled: 1, noExpiry: 1, noLastFour: 1, changed: 1, failed: [{ id: 'c4', error: 'Error: no' }], left: 4 },
    ])
  })

  it("W92d: scheduled.ts hands the fill the env's switch and reconcile's Stripe client; the Worker's own deps include it", () => {
    const source = readFileSync(path.join(__dirname, 'scheduled.ts'), 'utf8')
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    expect(code).toMatch(/deps\.cardExpiryFill\(db, stripe, \{ orderSwitch: env\.ORDER_SWITCH \?\? null \}\)/)
    expect(code.match(/deps\.stripe\(/g)).toHaveLength(1)
    expect(SCHEDULED_DEPS.cardExpiryFill).toBe(fillCardExpiries)
  })

  // --- W92o (migration 047): what closed accounts still need, after the fill.

  it("W92o: the closed accounts' step runs last, with reconcile's Stripe client and the run's id; with none of them it asks Stripe nothing and logs nothing", async () => {
    const stripe = new FakeStripe()
    const seen = depsFor(stripe)
    const order: string[] = []
    const asked: unknown[] = []
    const deps: ScheduledDeps = {
      ...seen.deps,
      reconcile: (db, client, options) => (order.push('reconcile'), reconcile(db, client, options)),
      cardExpiryFill: (db, client, options) => (order.push('fill'), fillCardExpiries(db, client, options)),
      closedAccounts: (db, client, options) => (order.push('closed'), asked.push(options, client === stripe), finishClosedAccounts(db, client, options)),
    }
    await runScheduledReconcile(env, Date.parse('2026-12-11T09:00:00Z'), deps)
    expect(order).toEqual(['reconcile', 'fill', 'closed'])
    expect(asked).toEqual([{ requestId: 'reconcile-2026-12-11T09:00:00.000Z' }, true])
    expect(seen.logged.map((entry) => entry['event'])).toEqual(['reconcile.run'])
    expect(stripe.calls).toEqual([])
  })

  it('W92o: a closed account is finished whatever the switch says now (none of it is on here): its sign-in, its card at Stripe and its name, with one log line and no address in it', async () => {
    const stripe = new FakeStripe()
    const seen = depsFor(stripe)
    stripe.addCustomer('cus_w92o_scheduled', { name: 'Cleo Closed', email: 'cleo@example.com' })
    stripe.addCard('pm_w92o_scheduled', { last4: '4242', brand: 'visa' }, 'cus_w92o_scheduled')
    const login = '33000000-0000-4000-8000-00000000f4a1'
    // `auth.users` is Supabase's: written as its owner.
    await database.pg.exec(`RESET ROLE; INSERT INTO auth.users (id) VALUES ('${login}'); SET ROLE paddock_worker;`)
    const customerId = await fixtures.customer(database.db, { first_name: 'Cleo', last_name: 'Closed', email: 'closed-cleo@closed.invalid', stripe_customer_id: 'cus_w92o_scheduled', closed_at: '2026-12-11T09:01:00Z', closed_email: 'cleo@example.com', closed_auth_user_id: login })
    await runScheduledReconcile(env, Date.parse('2026-12-11T09:05:00Z'), { ...seen.deps, closedAccounts: finishClosedAccounts })
    expect(await database.db.query('SELECT first_name, last_name, closed_email, closed_auth_user_id, anonymised_at IS NOT NULL AS done FROM customers WHERE id = $1', [customerId])).toEqual([
      { first_name: 'Closed', last_name: 'account', closed_email: null, closed_auth_user_id: null, done: true },
    ])
    await database.pg.exec('RESET ROLE')
    expect((await database.pg.query('SELECT id FROM auth.users WHERE id = $1', [login])).rows).toEqual([])
    await database.pg.exec('SET ROLE paddock_worker')
    expect([stripe.cardsOf('cus_w92o_scheduled'), stripe.customerState('cus_w92o_scheduled')]).toEqual([[], expect.objectContaining({ name: '', email: '' })])
    expect(seen.logged.slice(1)).toEqual([{ event: 'closed_accounts.run', requestId: 'reconcile-2026-12-11T09:05:00.000Z', logins: [customerId], anonymised: [customerId], waiting: [], addresses: [], failed: [] }])
    expect(JSON.stringify(seen.logged)).not.toContain('cleo@example.com')
  })

  it('W92o: a step that throws is logged and never stops the run; one account that failed is a line, one that only waits is not; W92o3: one whose old addresses went is', async () => {
    const seen = depsFor(new FakeStripe())
    const broken = await runScheduledReconcile(env, 0, { ...seen.deps, closedAccounts: async () => Promise.reject(new Error('the step broke')) })
    expect(broken).toMatchObject({ checked: 0, left: 0 })
    expect(seen.closed()).toBe(1)
    const waits: ClosedAccountsResult = { logins: [], anonymised: [], waiting: [{ customerId: 'c1', why: 'owed_to_you' }], addresses: [], failed: [] }
    await runScheduledReconcile(env, 0, { ...seen.deps, closedAccounts: async () => waits })
    await runScheduledReconcile(env, 0, { ...seen.deps, closedAccounts: async () => ({ ...waits, failed: [{ customerId: 'c2', what: 'login', error: 'Error: no' }] }) })
    await runScheduledReconcile(env, 0, { ...seen.deps, closedAccounts: async () => ({ ...waits, addresses: ['c3'] }) })
    const line = { event: 'closed_accounts.run', requestId: 'reconcile-1970-01-01T00:00:00.000Z', ...waits }
    expect(seen.logged.filter((entry) => String(entry['event']).startsWith('closed_accounts'))).toEqual([
      { event: 'closed_accounts.failed', requestId: 'reconcile-1970-01-01T00:00:00.000Z', error: 'Error: the step broke' },
      { ...line, failed: [{ customerId: 'c2', what: 'login', error: 'Error: no' }] },
      { ...line, addresses: ['c3'] },
    ])
  })

  it("W92o: the Worker's own deps include it", () => {
    expect(SCHEDULED_DEPS.closedAccounts).toBe(finishClosedAccounts)
  })

  // --- W92p (migration 049, WQ261): the booking reminders due, written just before the outbox is sent.

  it("W92p: the reminders run after the closed accounts' step, before the outbox is sent, with the env's switch (never process.env); a line only when they wrote any", async () => {
    const seen = depsFor(new FakeStripe())
    const order: string[] = []
    const asked: unknown[] = []
    const deps: ScheduledDeps = {
      ...seen.deps,
      closedAccounts: async () => (order.push('closed'), { logins: [], anonymised: [], waiting: [], addresses: [], failed: [] }),
      reminders: async (_db, options) => (order.push('reminders'), asked.push(options), { ran: true, keys: ['booking_reminder:b1:2026-12-12T10:00', 'guest_booking_reminder:g1:2026-12-12T10:00'] }),
    }
    await runScheduledReconcile({ ...env, ORDER_SWITCH: 'booking_reminders' }, Date.parse('2026-12-11T10:00:00Z'), deps)
    expect(order).toEqual(['closed', 'reminders'])
    expect(asked).toEqual([{ orderSwitch: 'booking_reminders' }])
    expect(seen.logged.filter((entry) => String(entry['event']).startsWith('reminders'))).toEqual([{ event: 'reminders.queued', requestId: 'reconcile-2026-12-11T10:00:00.000Z', count: 2 }])
    // None written: no line.
    const quiet = depsFor(new FakeStripe())
    await runScheduledReconcile(env, 0, { ...quiet.deps, reminders: async () => ({ ran: true, keys: [] }) })
    expect(quiet.logged.map((entry) => entry['event'])).toEqual(['reconcile.run'])
  })

  it("W92p: with the switch not naming `booking_reminders`, the Worker's own step reads nothing and logs nothing", async () => {
    const seen = depsFor(new FakeStripe())
    const asked: string[] = []
    const counting = Object.assign(Object.create(database.db) as Db, { query: async (sql: string) => (asked.push(sql), []), close: async () => {} })
    const runs = await Promise.all([SCHEDULED_DEPS.reminders?.(counting, { orderSwitch: null }), SCHEDULED_DEPS.reminders?.(counting, { orderSwitch: 'lapse_sweep,card_moves' })])
    expect(runs).toEqual([{ ran: false, keys: [] }, { ran: false, keys: [] }])
    expect(asked).toEqual([])
    await runScheduledReconcile({ ...env, ORDER_SWITCH: 'lapse_sweep' }, 0, { ...seen.deps, reminders: SCHEDULED_DEPS.reminders as NonNullable<ScheduledDeps['reminders']> })
    expect(seen.logged.map((entry) => entry['event'])).toEqual(['reconcile.run'])
  })

  it('W92p: a reminders step that throws is logged and never stops the run (reconcile answered, the database closed)', async () => {
    const seen = depsFor(new FakeStripe())
    const result = await runScheduledReconcile(env, 0, { ...seen.deps, reminders: async () => Promise.reject(new Error('the reminders broke')) })
    expect(result).toMatchObject({ checked: 0, left: 0 })
    expect(seen.closed()).toBe(1)
    expect(seen.logged.filter((entry) => String(entry['event']).startsWith('reminders'))).toEqual([{ event: 'reminders.failed', requestId: 'reconcile-1970-01-01T00:00:00.000Z', error: 'Error: the reminders broke' }])
  })

  it("W92p: the Worker's own deps include it", () => {
    expect(SCHEDULED_DEPS.reminders).toBe(queueDueReminders)
  })

  // --- W104 (migration 053): the customers' emails owed by a date or by what has happened, and the club's own.

  it('W104: after the reminders, the emails due and then the club’s; a line for each that wrote any or failed at any, and none otherwise', async () => {
    const seen = depsFor(new FakeStripe())
    const order: string[] = []
    const failed = [{ kind: 'pass_expiring', error: 'Error: no such luck' }]
    await runScheduledReconcile(env, 0, {
      ...seen.deps,
      reminders: async () => (order.push('reminders'), { ran: true, keys: [] }),
      dueEmails: async () => (order.push('due'), { ran: true, keys: ['herd_joined:m1'], failed }),
      clubEmails: async () => (order.push('club'), { ran: true, keys: ['staff_daily_summary:2026-12-17', 'staff_alert:webhook_quiet:never'], failed: [] }),
    })
    expect(order).toEqual(['reminders', 'due', 'club'])
    const requestId = 'reconcile-1970-01-01T00:00:00.000Z'
    expect(seen.logged.slice(1)).toEqual([
      { event: 'due_emails.queued', requestId, count: 1, failed },
      { event: 'club_emails.queued', requestId, count: 2, failed: [] },
    ])
    const quiet = depsFor(new FakeStripe())
    await runScheduledReconcile(env, 0, { ...quiet.deps, dueEmails: async () => ({ ran: false, keys: [], failed: [] }), clubEmails: async () => ({ ran: true, keys: [], failed: [] }) })
    expect(quiet.logged.map((entry) => entry['event'])).toEqual(['reconcile.run'])
  })

  it('W104: one that throws is logged, and neither the other nor the run is stopped', async () => {
    const seen = depsFor(new FakeStripe())
    const result = await runScheduledReconcile(env, 0, { ...seen.deps, dueEmails: async () => Promise.reject(new Error('the emails broke')), clubEmails: async () => ({ ran: true, keys: ['staff_daily_summary:2026-12-17'], failed: [] }) })
    expect(result).toMatchObject({ checked: 0, left: 0 })
    expect(seen.closed()).toBe(1)
    const requestId = 'reconcile-1970-01-01T00:00:00.000Z'
    expect(seen.logged.slice(1)).toEqual([{ event: 'due_emails.failed', requestId, error: 'Error: the emails broke' }, { event: 'club_emails.queued', requestId, count: 1, failed: [] }])
  })

  it("W104: the Worker's own deps include them", () => {
    expect([SCHEDULED_DEPS.dueEmails, SCHEDULED_DEPS.clubEmails]).toEqual([queueDueEmails, queueClubEmails])
  })

  // --- W106 (migration 054): Klaviyo.

  const NOTHING: KlaviyoRun = { ran: true, left: 0, told: 0, queued: 0, sent: 0, skipped: 0, givenUp: 0, confirmed: 0, asked: 0, failed: [] }

  it('W106: Klaviyo is last, after the emails are sent, with the key from the env (never process.env); a line only when the run did anything', async () => {
    vi.stubEnv('KLAVIYO_PRIVATE_KEY', 'not this one')
    try {
      const seen = depsFor(new FakeStripe())
      const order: string[] = []
      const { client } = new FakeKlaviyo()
      let answer: KlaviyoRun = { ...NOTHING, told: 2, failed: [{ what: 'order', error: 'Klaviyo 503' }] }
      const run = () =>
        runScheduledReconcile({ ...env, KLAVIYO_PRIVATE_KEY: ' pk_from_the_env ' }, 0, {
          ...seen.deps,
          clubEmails: async () => (order.push('club'), { ran: true, keys: [], failed: [] }),
          klaviyoClient: (key) => (order.push(key), client),
          klaviyo: async (_db, options) => (order.push(options.requestId), expect(options.client).toBe(client), answer),
        })
      await run()
      const requestId = 'reconcile-1970-01-01T00:00:00.000Z'
      expect(order).toEqual(['club', 'pk_from_the_env', requestId])
      expect(seen.logged.at(-1)).toEqual({ event: 'klaviyo.run', requestId, left: 0, told: 2, queued: 0, sent: 0, skipped: 0, givenUp: 0, confirmed: 0, asked: 0, failed: [{ what: 'order', error: 'Klaviyo 503' }] })
      answer = NOTHING
      seen.logged.length = 0
      await run()
      expect(seen.logged.map((entry) => entry['event'])).toEqual(['reconcile.run'])
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('W106: with no key, one line says so, nothing is asked, and the run is as it was', async () => {
    const seen = depsFor(new FakeStripe())
    const made = vi.fn()
    const result = await runScheduledReconcile(env, 0, { ...seen.deps, klaviyoClient: made, klaviyo: runKlaviyo })
    expect(result).toMatchObject({ checked: 0, left: 0 })
    expect(made).not.toHaveBeenCalled()
    expect(seen.logged.slice(1)).toEqual([{ event: 'klaviyo.not_set_up', what: 'run', requestId: 'reconcile-1970-01-01T00:00:00.000Z', missing: 'KLAVIYO_PRIVATE_KEY' }])
  })

  it('W106: a fault in it is logged and never stops the run; the database is closed', async () => {
    const seen = depsFor(new FakeStripe())
    const result = await runScheduledReconcile(env, 0, { ...seen.deps, klaviyo: async () => Promise.reject(new Error('it broke')) })
    expect(result).toMatchObject({ checked: 0, left: 0 })
    expect(seen.closed()).toBe(1)
    expect(seen.logged.slice(1)).toEqual([{ event: 'klaviyo.failed', requestId: 'reconcile-1970-01-01T00:00:00.000Z', error: 'Error: it broke' }])
  })

  it("W106: the Worker's own deps include it", () => {
    expect(SCHEDULED_DEPS.klaviyo).toBe(runKlaviyo)
    expect(SCHEDULED_DEPS.klaviyoClient).toBeTypeOf('function')
  })
})

describe('the wiring', () => {
  const webDir = path.resolve(__dirname, '..')
  const read = (file: string) => readFileSync(path.join(webDir, file), 'utf8')

  it("wrangler.jsonc: main is the custom worker, the cron is every 5 minutes, server-only is aliased, Hyperdrive keeps its localConnectionString (W01)", () => {
    const config = read('wrangler.jsonc')
    expect(config).toMatch(/"main": "custom-worker\.ts"/)
    // W69: a later date turns on flags nobody has gone through (2026-11-17 changes the module registry): raised on purpose only.
    expect(config).toMatch(/"compatibility_date": "2026-11-03"/)
    expect(config).toMatch(/"compatibility_flags": \["nodejs_compat", "global_fetch_strictly_public", "disable_nodejs_process_v2"\]/)
    expect(config).toMatch(/"crons": \["\*\/5 \* \* \* \*"\]/)
    // W148: no workers.dev address, which skips the domain's rate-limit rule. Said outright: with the line gone, a deploy
    // switches it back on.
    expect(config).toMatch(/^ {2}"workers_dev": false,\n {2}"preview_urls": false,$/m)
    expect(config).toMatch(/"server-only": "\.\/node_modules\/next\/dist\/compiled\/server-only\/empty\.js"/)
    expect(config).toMatch(/"localConnectionString": "postgres:\/\/postgres:postgres@127\.0\.0\.1:54322\/postgres"/)
    // W89f2 (brief item 3): Prettier, which react-email's render imports only for `pretty` (never passed), is an empty
    // module in wrangler's bundle, by each name it is asked for.
    for (const name of ['prettier', 'prettier/standalone', 'prettier/plugins/html']) {
      expect(config).toContain(`"${name}": "./node_modules/next/dist/compiled/server-only/empty.js"`)
    }
    // W89f2 follow-up: the schedule's emails read Sanity's place from the Worker's variables (it has no process.env).
    expect(config).toMatch(/"vars": \{\s*"NEXT_PUBLIC_SANITY_PROJECT_ID": "qx4gqx7t",\s*"NEXT_PUBLIC_SANITY_DATASET": "production"\s*\}/)
  })

  it('W89f2: the emails never ask react-email for `pretty`, which needs the Prettier aliased away', () => {
    for (const file of ['server/rules/email/compose.ts', 'server/rules/email/compose-parts.ts', 'server/rules/email/compose-due.ts', 'server/rules/email/compose-club.ts', 'lib/email/order-confirmation.tsx', 'lib/email/generic-email.tsx', 'lib/email/waiver-emails.tsx', 'lib/email/parts.tsx']) {
      expect(read(file)).not.toMatch(/\bpretty\b/)
    }
  })

  it("custom-worker.ts: OpenNext's generated worker wrapped with the schedule, and its Durable Object classes passed on", () => {
    const worker = read('custom-worker.ts')
    expect(worker).toContain("import { default as openNext } from './.open-next/worker.js'")
    expect(worker).toContain('export default withScheduled(withOldAddresses(openNext))')
    expect(worker).toContain("export { DOQueueHandler, DOShardedTagCache, BucketCachePurge } from './.open-next/worker.js'")
  })
})
