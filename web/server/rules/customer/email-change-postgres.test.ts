import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db, Tx } from '@/server/db'
import { postgresRefusal } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { createCustomer } from '@/server/rules/customers/create'
import { insert } from '@/server/rules/testing/database'
import { deferred } from '@/server/rules/testing/race'
import { startRealPostgres, type RealPostgres } from '@/server/rules/testing/real-postgres'
import { EMAIL_CHANGE_REFUSED_ACTION, mendEmailAtSignIn, syncCustomerEmail, type EmailLogin } from './email-change'
import { EMAIL_CHANGED_ACTION } from './email-stripe'

vi.setConfig({ testTimeout: 60_000 })

// Brief W92j on real Postgres 17.6 (the saved schema, carrying migration 045), each client on its own connection: a
// change of email at the same moment as another writer. The first writer's transaction is held open after its work
// (nothing committed) until Postgres reports the second as waiting on it, so nothing passes by timing (the harness is
// sign-in-postgres.test.ts's).
//  - Two customers changing to one address: one gets it; the other waits on the unique rule, runs once more and is
//    refused as taken. Never two customers with one address, and never a fault.
//  - A customer made by staff with the address at that moment, either way round: one of the two is refused.
//  - The popup's press and a sign-in's mend of the same change at once (the page signs in again as the code is
//    confirmed): the second waits for the customer's row and finds the change made: one change, one notice.
//  - A change waits for anything else holding the customer's row.

let pg: RealPostgres
let first: Db
let second: Db
let third: Db
let staffId: string
let n = 0

beforeAll(async () => {
  pg = await startRealPostgres()
  first = pg.connect()
  second = pg.connect()
  third = pg.connect()
  staffId = await insert(first, 'staff', { role: 'staff', first_name: 'Jo', last_name: 'Staff', email: 'w92j-race@example.com', can_issue_refunds: false })
}, 120_000)
afterAll(() => pg.stop())

const fresh = (who: string): string => `w92j.race.${who}.${(n += 1)}@example.com`

interface SignedIn {
  id: string
  login: (email: string) => EmailLogin
}
async function signedIn(email: string): Promise<SignedIn> {
  const authUserId = crypto.randomUUID()
  await pg.admin.unsafe(`INSERT INTO auth.users (id) VALUES ('${authUserId}')`)
  const id = await insert(third, 'customers', { first_name: 'Race', last_name: 'Change', email, auth_user_id: authUserId })
  return { id, login: (address) => ({ authUserId, email: address }) }
}

/** The popup's press, as the route calls the rule. No customer here has a Stripe customer, so no client is ever made. */
const sync = (db: Db, who: SignedIn, email: string) =>
  syncCustomerEmail(db, {
    customerId: who.id,
    login: who.login(email),
    requestId: crypto.randomUUID(),
    startedAt: Date.now(),
    stripe: () => {
      throw new Error('No Stripe customer in these tests.')
    },
  })
const staffCreate = (db: Db, email: string) => createCustomer(db, { firstName: 'Staff', lastName: 'Made', email, dateOfBirth: '1985-05-05' }, { channel: 'staff', staffId, requestId: crypto.randomUUID() })

type Outcome<T> = { answered: T } | { refused: string } | { database: string; constraint: string | null }
async function outcome<T>(work: Promise<T>): Promise<Outcome<T>> {
  try {
    return { answered: await work }
  } catch (err) {
    if (err instanceof ApiError) return { refused: String((err.details as { reason?: unknown } | undefined)?.reason ?? err.code) }
    const refused = postgresRefusal(err)
    if (refused) return { database: refused.code, constraint: refused.constraint }
    throw err
  }
}

/** `db`, with its first transaction held open after its work is done (nothing committed) until `finish`; `fail` rolls it back. */
function heldOpen(db: Db): { db: Db; pid: Promise<number>; finish(): void; fail(): void } {
  const release = deferred()
  let rollBack = false
  let announce: (pid: number) => void = () => {}
  const pid = new Promise<number>((resolve) => {
    announce = resolve
  })
  let count = 0
  const held = new Proxy(db, {
    get(target, property, receiver) {
      if (property !== 'transaction') return Reflect.get(target, property, receiver) as unknown
      return async <T>(work: (tx: Tx) => Promise<T>): Promise<T> => {
        count += 1
        if (count > 1) return target.transaction(work)
        return target.transaction(async (tx) => {
          const result = await work(tx)
          announce(Number((await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid'))[0]?.pid))
          await release.promise
          if (rollBack) throw new Error('rolled back by the test')
          return result
        })
      }
    },
  })
  return {
    db: held,
    pid,
    finish: () => release.resolve(),
    fail: () => {
      rollBack = true
      release.resolve()
    },
  }
}

async function blockedBy(holding: number): Promise<void> {
  const giveUpAt = Date.now() + 4_000
  while (Date.now() < giveUpAt) {
    const rows = await pg.admin.unsafe<{ pid: number }[]>('SELECT pid FROM pg_stat_activity WHERE $1::int = ANY(pg_blocking_pids(pid))', [holding])
    if (rows[0]) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('Nothing waited on the holder.')
}

async function race<A, B>(held: (db: Db) => Promise<A>, waiter: (db: Db) => Promise<B>, firstEnds: 'commit' | 'rollback' = 'commit'): Promise<{ held: Outcome<A> | { rolledBack: true }; waiter: Outcome<B> }> {
  const holding = heldOpen(first)
  const heldWork = outcome(held(holding.db)).catch((err: unknown) => {
    if (err instanceof Error && err.message === 'rolled back by the test') return { rolledBack: true as const }
    throw err
  })
  const holdingPid = await Promise.race([holding.pid, heldWork.then(() => Promise.reject(new Error('The first ended before it could be held.')))])
  let settled = false
  const waiting = outcome(waiter(second)).finally(() => {
    settled = true
  })
  await blockedBy(holdingPid)
  expect(settled).toBe(false)
  if (firstEnds === 'commit') holding.finish()
  else holding.fail()
  return { held: await heldWork, waiter: await waiting }
}

const emailOf = async (customerId: string) => (await third.query<{ email: string }>('SELECT email FROM customers WHERE id = $1', [customerId]))[0]?.email
const holders = async (email: string) => (await third.query<{ id: string }>('SELECT id FROM customers WHERE lower(email) = lower($1) ORDER BY id', [email])).map((row) => row.id)
const actionsOf = async (customerId: string) =>
  (await third.query<{ action: string }>("SELECT action FROM audit_log WHERE entity_type = 'customer' AND entity_id = $1 ORDER BY at, ctid", [customerId])).map((row) => row.action)
const noticesTo = async (customerId: string) =>
  (await third.query<{ recipient: string }>("SELECT recipient FROM email_outbox WHERE kind = 'email_changed_notice' AND subject_id = $1::uuid ORDER BY created_at, key", [customerId])).map((row) => row.recipient)

describe('a change of email against another writer, at the same moment (W92j)', () => {
  it('two customers changing to one address: the first gets it; the second waits on the unique rule, runs once more and is refused as taken, with its row for staff; one customer has the address', async () => {
    const [bob, pat, shared] = [await signedIn(fresh('bob')), await signedIn(fresh('pat')), fresh('shared')]
    const patWas = await emailOf(pat.id)
    const result = await race(
      (db) => sync(db, bob, shared),
      (db) => sync(db, pat, shared)
    )
    expect(result.held).toMatchObject({ answered: { answer: { email: shared, changed: true } } })
    expect(result.waiter).toEqual({ refused: 'email_taken' })
    expect([await holders(shared), await emailOf(pat.id)]).toEqual([[bob.id], patWas])
    expect([await actionsOf(bob.id), await actionsOf(pat.id)]).toEqual([[EMAIL_CHANGED_ACTION], [EMAIL_CHANGE_REFUSED_ACTION]])
    expect([(await noticesTo(bob.id)).length, await noticesTo(pat.id)]).toEqual([1, []])
  })

  it('the first rolled back instead: the second, which waited on it, makes its change', async () => {
    const [bob, pat, shared] = [await signedIn(fresh('bob')), await signedIn(fresh('pat')), fresh('shared')]
    const bobWas = await emailOf(bob.id)
    const result = await race(
      (db) => sync(db, bob, shared),
      (db) => sync(db, pat, shared),
      'rollback'
    )
    expect(result.held).toEqual({ rolledBack: true })
    expect(result.waiter).toMatchObject({ answered: { answer: { email: shared, changed: true } } })
    expect([await holders(shared), await emailOf(bob.id), await actionsOf(bob.id), await noticesTo(bob.id)]).toEqual([[pat.id], bobWas, [], []])
  })

  it('a customer made by staff with the address at that moment: the change waits on it and is refused as taken; the other way round, staff are refused their duplicate', async () => {
    const [bob, taken] = [await signedIn(fresh('bob')), fresh('staff-first')]
    const staffFirst = await race(
      (db) => staffCreate(db, taken),
      (db) => sync(db, bob, taken)
    )
    expect('answered' in staffFirst.held).toBe(true)
    expect(staffFirst.waiter).toEqual({ refused: 'email_taken' })
    expect((await holders(taken)).length).toBe(1)
    expect(await holders(taken)).not.toContain(bob.id)

    const changed = fresh('change-first')
    const changeFirst = await race(
      (db) => sync(db, bob, changed),
      (db) => staffCreate(db, changed)
    )
    expect(changeFirst.held).toMatchObject({ answered: { answer: { email: changed, changed: true } } })
    expect(changeFirst.waiter).toEqual({ refused: 'duplicate_email' })
    expect(await holders(changed)).toEqual([bob.id])
  })

  it("the popup's press and a sign-in's mend of the same change at once: the second waits for the customer's row and finds the change made: one change, one notice to the old address", async () => {
    // The press first, the mend waiting.
    const [bob, bobNew] = [await signedIn(fresh('bob')), fresh('bob-new')]
    const bobWas = String(await emailOf(bob.id))
    const pressFirst = await race(
      (db) => sync(db, bob, bobNew),
      (db) => mendEmailAtSignIn(db, { id: bob.id, email: bobWas }, bob.login(bobNew), crypto.randomUUID())
    )
    expect(pressFirst.held).toMatchObject({ answered: { answer: { email: bobNew, changed: true } } })
    expect(pressFirst.waiter).toEqual({ answered: bobNew })
    expect([await actionsOf(bob.id), await noticesTo(bob.id)]).toEqual([[EMAIL_CHANGED_ACTION], [bobWas]])

    // The mend first, the press waiting: the press finds nothing to change, and is given the mend's notice to send.
    const [pat, patNew] = [await signedIn(fresh('pat')), fresh('pat-new')]
    const patWas = String(await emailOf(pat.id))
    const mendFirst = await race(
      (db) => mendEmailAtSignIn(db, { id: pat.id, email: patWas }, pat.login(patNew), crypto.randomUUID()),
      (db) => sync(db, pat, patNew)
    )
    expect(mendFirst.held).toEqual({ answered: patNew })
    expect(mendFirst.waiter).toMatchObject({ answered: { answer: { email: patNew, changed: false } } })
    expect((mendFirst.waiter as { answered: { emails: string[] } }).answered.emails).toHaveLength(1)
    expect([await actionsOf(pat.id), await noticesTo(pat.id)]).toEqual([[EMAIL_CHANGED_ACTION], [patWas]])
  })

  it("a change waits for whatever else holds the customer's row (the lock a save of their details takes), then is made", async () => {
    const [bob, bobNew] = [await signedIn(fresh('bob')), fresh('bob-new')]
    const result = await race(
      (db) => db.transaction((tx) => tx.query('SELECT id FROM customers WHERE id = $1::uuid FOR NO KEY UPDATE', [bob.id])),
      (db) => sync(db, bob, bobNew)
    )
    expect(result.waiter).toMatchObject({ answered: { answer: { email: bobNew, changed: true } } })
    expect(await emailOf(bob.id)).toBe(bobNew)
  })
})
