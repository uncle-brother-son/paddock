import { describe, it, expect, vi } from 'vitest'
import { z } from 'zod'
import { ApiError } from './errors'
import { hashRequest, KEY_STUCK_MESSAGE, KEY_STUCK_MINUTES, stableStringify, stripeIdempotencyKey } from './idempotency'
import { fakeDb, staffRequest, testRouteFactory } from './test-helpers'
import { DbCommitUnknownError } from '@/server/db'
import { ROUTE_DETAILS_WORDS, WEBSITE_WORDS } from '@/server/rules/orders/website-words'

const KEY = '11111111-2222-4333-8444-555555555555'
const input = z.object({ amount: z.number() })
const output = z.object({ runs: z.number() })

function chargeRoute(db: ReturnType<typeof fakeDb>['db']) {
  const handler = vi.fn(async () => ({ runs: handler.mock.calls.length }))
  const { defineRoute, logs } = testRouteFactory(db)
  const route = defineRoute({ auth: 'staff', input, output, idempotent: true }, handler)
  return { route, handler, logs }
}

const post = (body: unknown, key: string | null = KEY) =>
  staffRequest('/api/v1/staff/charge', {
    method: 'POST',
    body,
    headers: key ? { 'idempotency-key': key } : {},
  })

describe('idempotent routes', () => {
  it('first call: claims the key, runs the handler, stores the response', async () => {
    const fake = fakeDb()
    const { route, handler } = chargeRoute(fake.db)

    const response = await route(post({ amount: 10 }))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body).toMatchObject({ ok: true, data: { runs: 1 } })
    expect(handler).toHaveBeenCalledTimes(1)
    const [row] = [...fake.idempotency.values()]
    expect(row).toMatchObject({ status: 'done', http_status: 200, response: body })
    expect(fake.query.mock.calls.find(([sql]) => sql.startsWith('INSERT INTO api_idempotency'))?.[1]?.slice(0, 4)).toEqual([
      'staff',
      'staff-1',
      'POST /api/v1/staff/charge',
      KEY,
    ])
  })

  it('same key, same body: returns the stored response without running again', async () => {
    const fake = fakeDb()
    const { route, handler } = chargeRoute(fake.db)

    const first = await (await route(post({ amount: 10 }))).json()
    const second = await route(post({ amount: 10 }))

    expect(handler).toHaveBeenCalledTimes(1)
    expect(await second.json()).toEqual(first)
    expect(second.headers.get('idempotency-replayed')).toBe('true')
  })

  it('same key, same body in a different key order: still the same request', async () => {
    const fake = fakeDb()
    const { defineRoute } = testRouteFactory(fake.db)
    const handler = vi.fn(async () => ({ runs: 1 }))
    const route = defineRoute(
      { auth: 'staff', input: z.object({ a: z.number(), b: z.number() }), output, idempotent: true },
      handler
    )

    await route(post({ a: 1, b: 2 }))
    await route(post({ b: 2, a: 1 }))

    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('same key while still in progress: CONFLICT, and the handler runs only once', async () => {
    const fake = fakeDb()
    let finish: () => void = () => {}
    const handler = vi.fn(
      () =>
        new Promise<{ runs: number }>((resolve) => {
          finish = () => resolve({ runs: 1 })
        })
    )
    const { defineRoute } = testRouteFactory(fake.db)
    const route = defineRoute({ auth: 'staff', input, output, idempotent: true }, handler)

    const first = route(post({ amount: 10 }))
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(1))

    const second = await route(post({ amount: 10 }))

    expect(second.status).toBe(409)
    expect(await second.json()).toMatchObject({
      error: { code: 'CONFLICT', message: 'This request is already being processed' },
    })
    finish()
    expect((await first).status).toBe(200)
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('W58b (the W45 audit\'s row 7): a key still in progress past KEY_STUCK_MINUTES (its Worker died part way): CONFLICT with reason key_stuck and words that say to close and check, never "press again"; the handler never runs again', async () => {
    const fake = fakeDb()
    const handler = vi.fn(() => new Promise<{ runs: number }>(() => {}))
    const { defineRoute } = testRouteFactory(fake.db)
    const route = defineRoute({ auth: 'staff', input, output, idempotent: true }, handler)
    void route(post({ amount: 10 }))
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(1))
    // The real query works `stuck` out from created_at; the fake's row is marked by hand.
    Object.assign([...fake.idempotency.values()][0] as object, { stuck: true })
    const again = await route(post({ amount: 10 }))
    expect(again.status).toBe(409)
    expect(await again.json()).toMatchObject({ error: { code: 'CONFLICT', message: KEY_STUCK_MESSAGE, details: { reason: 'key_stuck' } } })
    expect(KEY_STUCK_MESSAGE).toContain('close this')
    expect(KEY_STUCK_MESSAGE).not.toContain('press again here (')
    expect(handler).toHaveBeenCalledTimes(1)
    expect(fake.query.mock.calls.find(([sql]) => sql.startsWith('SELECT request_hash'))?.[0]).toContain(`created_at < now() - interval '${KEY_STUCK_MINUTES} minutes' AS stuck`)
  })

  it('same key, different body: IDEMPOTENCY_MISMATCH, done or in progress', async () => {
    const fake = fakeDb()
    const { route, handler } = chargeRoute(fake.db)

    await route(post({ amount: 10 }))
    const response = await route(post({ amount: 20 }))

    expect(response.status).toBe(422)
    expect(await response.json()).toMatchObject({ error: { code: 'IDEMPOTENCY_MISMATCH' } })
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('the key is required, and must look like one', async () => {
    const fake = fakeDb()
    const { route, handler } = chargeRoute(fake.db)

    for (const key of [null, 'short', 'has spaces in the key!']) {
      const response = await route(post({ amount: 10 }, key))
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({ error: { code: 'VALIDATION', field: 'Idempotency-Key' } })
    }
    expect(handler).not.toHaveBeenCalled()
    expect(fake.idempotency.size).toBe(0)
  })

  it('invalid input claims no key, so the corrected request can use it', async () => {
    const fake = fakeDb()
    const { route, handler } = chargeRoute(fake.db)

    expect((await route(post({ amount: 'ten' }))).status).toBe(400)
    expect(fake.idempotency.size).toBe(0)

    expect((await route(post({ amount: 10 }))).status).toBe(200)
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('a failed handler stores its error: a retry gets the same failure and does not run again', async () => {
    const fake = fakeDb()
    const handler = vi.fn(async (): Promise<{ runs: number }> => {
      throw new ApiError('PAYMENT_FAILED', 'Your card was declined.')
    })
    const { defineRoute } = testRouteFactory(fake.db)
    const route = defineRoute({ auth: 'staff', input, output, idempotent: true }, handler)

    const first = await route(post({ amount: 10 }))
    const firstBody = await first.json()
    const retry = await route(post({ amount: 10 }))

    expect(first.status).toBe(402)
    expect(retry.status).toBe(402)
    expect(await retry.json()).toEqual(firstBody)
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('a key is scoped to the endpoint and the actor', async () => {
    const fake = fakeDb()
    const { route, handler } = chargeRoute(fake.db)

    await route(post({ amount: 10 }))
    await route(
      staffRequest('/api/v1/staff/other', { method: 'POST', body: { amount: 10 }, headers: { 'idempotency-key': KEY } })
    )

    expect(handler).toHaveBeenCalledTimes(2)
    expect(fake.idempotency.size).toBe(2)
  })

  it('reports success when storing the response fails, and a retry gets CONFLICT rather than a second run', async () => {
    const fake = fakeDb({ failIdempotencyUpdate: true })
    const { route, handler, logs } = chargeRoute(fake.db)

    const first = await route(post({ amount: 10 }))
    const retry = await route(post({ amount: 10 }))

    expect(first.status).toBe(200)
    expect(logs[0]?.errorDetail).toContain('Could not store the idempotent response')
    expect(retry.status).toBe(409)
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it("keeps the handler's own error in the log when storing its failure also fails", async () => {
    const fake = fakeDb({ failIdempotencyUpdate: true })
    const { defineRoute, logs } = testRouteFactory(fake.db)
    const route = defineRoute({ auth: 'staff', input, output, idempotent: true }, async () => {
      throw new Error('the real cause')
    })

    await route(post({ amount: 10 }))

    expect(logs[0]?.errorDetail).toContain('the real cause')
    expect(logs[0]?.errorDetail).toContain('Could not store the idempotent response')
  })

  it('passes the key to the handler for Stripe calls', async () => {
    const fake = fakeDb()
    const { defineRoute } = testRouteFactory(fake.db)
    const seen = vi.fn()
    const route = defineRoute({ auth: 'staff', input, output, idempotent: true }, async ({ idempotencyKey }) => {
      seen(idempotencyKey)
      return { runs: 1 }
    })

    await route(post({ amount: 10 }))

    expect(seen).toHaveBeenCalledWith(KEY)
  })
})

// Brief W89c2 (the W89c review's S2 and S3). The staff route's own words above are unchanged: these hold the website's.
describe("W89c2: the website's routes (public, customer) word the route layer's refusals; a gate runs before the key is claimed", () => {
  const sitePost = (body: unknown, key: string | null = KEY, headers: Record<string, string> = {}) =>
    new Request('https://worker.test/api/v1/shop/orders', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}), ...headers },
      body: JSON.stringify(body),
    })

  it('S2: still running, stopped part way, another body and a bad shape, each in the website\'s reason and words; never a staff sentence', async () => {
    const fake = fakeDb()
    const handler = vi.fn(() => new Promise<{ runs: number }>(() => {}))
    const { defineRoute } = testRouteFactory(fake.db)
    const route = defineRoute({ auth: 'public', input, output, idempotent: true }, handler)
    void route(sitePost({ amount: 10 }))
    await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(1))

    const texts: string[] = []
    const answer = async (request: Request) => {
      const response = await route(request)
      const text = await response.text()
      texts.push(text)
      return [response.status, JSON.parse(text) as unknown] as const
    }
    expect(await answer(sitePost({ amount: 10 }))).toMatchObject([
      409,
      { error: { code: 'CONFLICT', message: WEBSITE_WORDS.still_working, details: { reason: 'still_working', message: WEBSITE_WORDS.still_working } } },
    ])
    Object.assign([...fake.idempotency.values()][0] as object, { stuck: true })
    expect(await answer(sitePost({ amount: 10 }))).toMatchObject([409, { error: { code: 'CONFLICT', message: WEBSITE_WORDS.key_stuck, details: { reason: 'key_stuck', message: WEBSITE_WORDS.key_stuck } } }])
    expect(await answer(sitePost({ amount: 20 }))).toMatchObject([422, { error: { code: 'IDEMPOTENCY_MISMATCH', message: WEBSITE_WORDS.refresh_needed, details: { reason: 'refresh_needed' } } }])
    expect(await answer(sitePost({ amount: 'ten' }, crypto.randomUUID()))).toMatchObject([
      400,
      { error: { code: 'VALIDATION', field: 'amount', message: ROUTE_DETAILS_WORDS, details: { reason: 'details_needed', fields: [{ path: 'amount', reason: 'invalid', message: "This isn't valid." }] } } },
    ])
    expect(await answer(sitePost({ amount: 10 }, null))).toMatchObject([
      400,
      { error: { code: 'VALIDATION', field: 'Idempotency-Key', message: ROUTE_DETAILS_WORDS, details: { reason: 'details_needed', fields: [] } } },
    ])
    for (const text of texts) expect(text).not.toMatch(/already being processed|manager|Orders page|Idempotency-Key was already used|expected number|16 to 128/)
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it("S2: a customer route the same; a handler's own refusal is left as it is", async () => {
    const fake = fakeDb()
    const { defineRoute } = testRouteFactory(fake.db)
    const route = defineRoute({ auth: 'customer', input, output, idempotent: true }, async () => {
      throw new ApiError('CONFLICT', 'Its own words.', { details: { reason: 'within_24_hours', message: 'Its own words.' } })
    })
    const signedIn = (body: unknown) => {
      fake.query.mockResolvedValueOnce([{ id: 'customer-1', email: 'sam@example.com', auth_user_id: 'auth-1' }])
      return route(sitePost(body, KEY, { authorization: 'Bearer a-token' }))
    }
    expect(await (await signedIn({ amount: 10 })).json()).toMatchObject({ error: { code: 'CONFLICT', message: 'Its own words.', details: { reason: 'within_24_hours' } } })
    expect(await (await signedIn({ amount: 20 })).json()).toMatchObject({ error: { code: 'IDEMPOTENCY_MISMATCH', details: { reason: 'refresh_needed' } } })
  })

  it('S3: a press its gate refuses claims no key and stores nothing, and the key can be used once the gate passes', async () => {
    const fake = fakeDb()
    let open = false
    const gate = vi.fn(async () => {
      if (!open) throw new ApiError('FORBIDDEN', "We couldn't check this was you.", { details: { reason: 'security_check' } })
    })
    const handler = vi.fn(async () => ({ runs: 1 }))
    const { defineRoute } = testRouteFactory(fake.db)
    const route = defineRoute({ auth: 'public', input, output, idempotent: true, gate }, handler)
    for (let i = 0; i < 5; i += 1) expect((await route(sitePost({ amount: 10 }, crypto.randomUUID()))).status).toBe(403)
    const refused = await route(sitePost({ amount: 10 }))
    expect(await refused.json()).toMatchObject({ error: { code: 'FORBIDDEN', details: { reason: 'security_check' } } })
    expect(fake.idempotency.size).toBe(0)
    expect(fake.query.mock.calls.filter(([sql]) => sql.startsWith('INSERT INTO api_idempotency'))).toHaveLength(0)
    expect(handler).not.toHaveBeenCalled()
    // The same key, now passing: it was never used.
    open = true
    expect(await (await route(sitePost({ amount: 10 }))).json()).toMatchObject({ ok: true, data: { runs: 1 } })
    expect(fake.idempotency.size).toBe(1)
  })

  it('S3: a key seen before goes to its stored answer without the gate (its token was redeemed by its first press)', async () => {
    const fake = fakeDb()
    const gate = vi.fn(async () => {})
    const handler = vi.fn(async () => ({ runs: 1 }))
    const { defineRoute } = testRouteFactory(fake.db)
    const route = defineRoute({ auth: 'public', input, output, idempotent: true, gate }, handler)
    const first = await (await route(sitePost({ amount: 10 }))).json()
    gate.mockImplementation(async () => {
      throw new ApiError('FORBIDDEN', 'refused')
    })
    const again = await route(sitePost({ amount: 10 }))
    expect([await again.json(), again.headers.get('idempotency-replayed')]).toEqual([first, 'true'])
    expect([gate.mock.calls.length, handler.mock.calls.length]).toEqual([1, 1])
  })

  it('S3: on a route with no key, the gate runs before the handler; the input is read first (a bad shape never reaches it)', async () => {
    const fake = fakeDb()
    const order: string[] = []
    const { defineRoute } = testRouteFactory(fake.db)
    const route = defineRoute(
      { auth: 'public', input, output, gate: async () => void order.push('gate') },
      async () => (order.push('handler'), { runs: 1 })
    )
    expect((await route(sitePost({ amount: 'ten' }, null))).status).toBe(400)
    expect(order).toEqual([])
    expect((await route(sitePost({ amount: 10 }, null))).status).toBe(200)
    expect(order).toEqual(['gate', 'handler'])
  })
})

// Brief W92i (W92h "Noticed" 4): an INTERNAL answer (a COMMIT with no answer: nobody can tell whether the change was
// saved) kept against a press's key was given back to the same press for ever. A route that says `internalNotStored`
// has the key let go instead, so the same press again runs, and finds the truth by the handler's own records.
describe('W92i: a route that says `internalNotStored` keeps no INTERNAL answer against the press key', () => {
  const commitUnanswered = () => new DbCommitUnknownError('The database did not confirm the change.', 'COMMIT: connection lost')

  /** A route whose handler fails with `fault()` until `mend()` is called, then answers how many times it has run. */
  function faultyRoute(db: ReturnType<typeof fakeDb>['db'], config: { internalNotStored?: boolean }, fault: () => Error) {
    let broken = true
    const gate = vi.fn(async () => {})
    const handler = vi.fn(async () => {
      if (broken) throw fault()
      return { runs: handler.mock.calls.length }
    })
    const { defineRoute, logs } = testRouteFactory(db)
    const route = defineRoute({ auth: 'staff', input, output, idempotent: true, gate, ...config }, handler)
    return { route, handler, gate, logs, mend: () => void (broken = false) }
  }

  it.each([
    ['a COMMIT with no answer', commitUnanswered],
    ['a throw nobody expected', () => new Error('something nobody expected')],
  ])('%s: 500, no row left for the key; the same press again passes the gate again, runs the handler again, and that answer is stored and replayed', async (_name, fault) => {
    const fake = fakeDb()
    const { route, handler, gate, mend } = faultyRoute(fake.db, { internalNotStored: true }, fault)

    const first = await route(post({ amount: 10 }))
    expect(first.status).toBe(500)
    expect(await first.json()).toMatchObject({ ok: false, error: { code: 'INTERNAL' } })
    // The key was claimed for the run, and let go at its end: nothing is kept against it.
    expect(fake.query.mock.calls.filter(([sql]) => sql.startsWith('INSERT INTO api_idempotency'))).toHaveLength(1)
    expect(fake.query.mock.calls.find(([sql]) => sql.startsWith('DELETE FROM api_idempotency'))?.[1]).toEqual(['staff', 'staff-1', 'POST /api/v1/staff/charge', KEY])
    expect(fake.query.mock.calls.find(([sql]) => sql.startsWith('DELETE FROM api_idempotency'))?.[0]).toContain("status = 'in_progress'")
    expect(fake.idempotency.size).toBe(0)

    // The same press again (the same key and body): not the fault given back, and not "already being processed".
    mend()
    const again = await route(post({ amount: 10 }))
    expect(again.status).toBe(200)
    expect(again.headers.get('idempotency-replayed')).toBeNull()
    expect(await again.json()).toMatchObject({ ok: true, data: { runs: 2 } })
    expect([gate.mock.calls.length, handler.mock.calls.length]).toEqual([2, 2])
    expect([...fake.idempotency.values()][0]).toMatchObject({ status: 'done', http_status: 200 })

    // Stored now: a third send is that answer, with neither the gate nor the handler run.
    const third = await route(post({ amount: 10 }))
    expect(third.headers.get('idempotency-replayed')).toBe('true')
    expect(await third.json()).toMatchObject({ ok: true, data: { runs: 2 } })
    expect([gate.mock.calls.length, handler.mock.calls.length]).toEqual([2, 2])
  })

  it('the fault again on the second run is let go again: the key is never left holding a 500', async () => {
    const fake = fakeDb()
    const { route, handler } = faultyRoute(fake.db, { internalNotStored: true }, commitUnanswered)
    for (let run = 1; run <= 3; run += 1) {
      expect((await route(post({ amount: 10 }))).status).toBe(500)
      expect(handler).toHaveBeenCalledTimes(run)
      expect(fake.idempotency.size).toBe(0)
    }
  })

  it('every other answer is kept as before: a refusal is stored and given back, and the handler does not run again', async () => {
    const fake = fakeDb()
    const { route, handler } = faultyRoute(fake.db, { internalNotStored: true }, () => new ApiError('PAYMENT_FAILED', 'Your card was declined.', { details: { reason: 'declined', message: 'Your card was declined.' } }))
    const first = await route(post({ amount: 10 }))
    const firstBody = await first.json()
    const again = await route(post({ amount: 10 }))
    expect([first.status, again.status]).toEqual([402, 402])
    expect(await again.json()).toEqual(firstBody)
    expect(again.headers.get('idempotency-replayed')).toBe('true')
    expect(handler).toHaveBeenCalledTimes(1)
    expect(fake.query.mock.calls.filter(([sql]) => sql.startsWith('DELETE FROM api_idempotency'))).toEqual([])
    expect([...fake.idempotency.values()][0]).toMatchObject({ status: 'done', http_status: 402 })
  })

  it('a route that does not say it keeps an INTERNAL answer, as every route did: the same press again gets the 500 back and never runs again', async () => {
    const fake = fakeDb()
    const { route, handler, gate, mend } = faultyRoute(fake.db, {}, commitUnanswered)
    const first = await route(post({ amount: 10 }))
    const firstBody = await first.json()
    mend()
    const again = await route(post({ amount: 10 }))
    expect([first.status, again.status]).toEqual([500, 500])
    expect(await again.json()).toEqual(firstBody)
    expect(again.headers.get('idempotency-replayed')).toBe('true')
    expect([gate.mock.calls.length, handler.mock.calls.length]).toEqual([1, 1])
    expect(fake.query.mock.calls.filter(([sql]) => sql.startsWith('DELETE FROM api_idempotency'))).toEqual([])
    expect([...fake.idempotency.values()][0]).toMatchObject({ status: 'done', http_status: 500 })
  })

  it("when the key can't be let go (the database fails again), it stays in progress: the same press again is CONFLICT, never a second run; the log says which failed", async () => {
    const fake = fakeDb({ failIdempotencyDelete: true })
    const { route, handler, logs, mend } = faultyRoute(fake.db, { internalNotStored: true }, commitUnanswered)
    expect((await route(post({ amount: 10 }))).status).toBe(500)
    expect(logs[0]?.errorDetail).toContain("Could not let the press's key go")
    expect(logs[0]?.errorDetail).toContain('COMMIT: connection lost')
    expect([...fake.idempotency.values()][0]).toMatchObject({ status: 'in_progress' })
    mend()
    const again = await route(post({ amount: 10 }))
    expect(again.status).toBe(409)
    expect(await again.json()).toMatchObject({ error: { code: 'CONFLICT', message: 'This request is already being processed' } })
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('only a route with a press key can say it: one that is not idempotent is thrown when it is defined, before any request', () => {
    const { defineRoute } = testRouteFactory(fakeDb().db)
    const handler = async () => ({ runs: 1 })
    const define = defineRoute as unknown as (config: Record<string, unknown>, handler: unknown) => unknown
    expect(() => define({ auth: 'customer', input, output, internalNotStored: true }, handler)).toThrow('A route can only say internalNotStored when it is idempotent')
    expect(() => define({ auth: 'customer', input, output, idempotent: true, internalNotStored: true }, handler)).not.toThrow()
    expect(() => define({ auth: 'customer', input, output }, handler)).not.toThrow()
  })

  it('the routes that say it are the card save, the payment of a failed renewal, Change email’s sync, closing an account, its code and the copy of their data, and a change of plan and its undo (staff and customers), and no other', async () => {
    // Read from the route files themselves: another route saying it must be shown safe to run again, and named here.
    // W92j: Change email's sync is: run again after stopping anywhere, it finds the record already holding the
    // sign-in's address and writes nothing more (one change, one notice: customer/email-change.test.ts), then finishes
    // what the change still owes (the notice's send, the Stripe customer's email). No money moves in it.
    // W92o: so are its three, and no money moves in them. Once a close has committed, the sign-in is nobody's: a repeat is
    // refused before it reaches the rule (customer/close.test.ts). A code or a copy that was written is found by its repeat,
    // which is told to wait, and no second email is owed (customer/close-code.ts, customer/data-export.ts).
    // W96: so are a change of plan and its undo. A charge is sent once, under its own record's key: a repeat finds the
    // record (or the plan it has already moved to, or the change already undone) and is refused before any charge
    // (memberships/plan-change.test.ts).
    const { readdirSync, readFileSync, statSync } = await import('node:fs')
    const { join } = await import('node:path')
    const says: string[] = []
    const walk = (folder: string): void => {
      for (const name of readdirSync(folder)) {
        const path = join(folder, name)
        if (statSync(path).isDirectory()) walk(path)
        else if (name === 'route.ts' && /internalNotStored: true/.test(readFileSync(path, 'utf8'))) says.push(path.slice(path.indexOf('app/api')))
      }
    }
    walk(join(process.cwd(), 'app', 'api'))
    expect(says.sort()).toEqual([
      'app/api/v1/customer/card/route.ts',
      'app/api/v1/customer/close/code/route.ts',
      'app/api/v1/customer/close/route.ts',
      'app/api/v1/customer/email/sync/route.ts',
      'app/api/v1/customer/export/route.ts',
      'app/api/v1/customer/memberships/[membershipId]/plan-change/route.ts',
      'app/api/v1/customer/memberships/[membershipId]/plan-change/undo/route.ts',
      'app/api/v1/customer/memberships/[membershipId]/retry-payment/route.ts',
      'app/api/v1/staff/memberships/[membershipId]/plan-change/route.ts',
      'app/api/v1/staff/memberships/[membershipId]/plan-change/undo/route.ts',
    ])
  })
})

describe('stableStringify and hashRequest', () => {
  it('ignores key order at every level, and not array order', async () => {
    expect(stableStringify({ b: 1, a: { d: 2, c: [{ f: 3, e: 4 }] } })).toBe('{"a":{"c":[{"e":4,"f":3}],"d":2},"b":1}')
    expect(await hashRequest({ a: 1, b: 2 })).toBe(await hashRequest({ b: 2, a: 1 }))
    expect(await hashRequest([1, 2])).not.toBe(await hashRequest([2, 1]))
  })

  it('gives a sha-256 hex digest that changes with the content', async () => {
    expect(await hashRequest({ a: 1 })).toMatch(/^[0-9a-f]{64}$/)
    expect(await hashRequest({ a: 1 })).not.toBe(await hashRequest({ a: 2 }))
  })
})

describe('stripeIdempotencyKey', () => {
  it('is stable for a record and step, and unique per step', () => {
    expect(stripeIdempotencyKey(KEY, 'charge')).toBe(stripeIdempotencyKey(KEY, 'charge'))
    expect(stripeIdempotencyKey(KEY, 'charge')).not.toBe(stripeIdempotencyKey(KEY, 'refund'))
    expect(stripeIdempotencyKey(KEY, 'charge')).not.toBe(stripeIdempotencyKey('another-record-id', 'charge'))
  })

  it("stays within Stripe's 255 characters for the longest key", () => {
    expect(stripeIdempotencyKey('k'.repeat(128), 's'.repeat(64)).length).toBeLessThanOrEqual(255)
  })

  it('refuses a step that could collide with another', () => {
    expect(() => stripeIdempotencyKey(KEY, '')).toThrow()
    expect(() => stripeIdempotencyKey(KEY, 'a:b')).toThrow()
  })
})
