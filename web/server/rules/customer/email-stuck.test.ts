import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST as addressRoute } from '@/app/api/v1/customer/address/route'
import { GET as detailsRoute, POST as saveDetailsRoute } from '@/app/api/v1/customer/details/route'
import { POST as syncRoute } from '@/app/api/v1/customer/email/sync/route'
import { POST as linkRoute } from '@/app/api/v1/customer/sign-in/link/route'
import { customerDetailsOutputSchema } from '@/contracts'
import type { Db } from '@/server/db'
import { insert, startTestDatabase, type TestDatabase } from '@/server/rules/testing/database'
import { seed } from '@/server/rules/testing/replay/scenarios'
import { replayStripe } from '@/server/rules/testing/replay/stripe-binding'
import { staffAppDir } from '@/server/rules/testing/staff-app-dir'
import { withSwitch } from '@/server/rules/testing/sweep/booking-presses'
import { bindStaffRoutes } from '@/server/rules/testing/sweep/staff-routes'
import { FakeStripe } from '@/server/stripe/fake'
import { EMAIL_CHANGE_REFUSED_ACTION } from './email-change'

// Brief W92j2 (WQ246, the W92j review's S1): a stuck email change is told. A sign-in's mend refused because another
// record holds the sign-in's address (`customer.email_change_refused`), and W85a's sign-in turned away because the
// record with its address is linked to another sign-in (`customer.sign_in_refused`), the same gap:
//  - the customer: Personal info's details read says so (`emailChangeStuck`), for the signed-in customer alone, until
//    the record and the sign-in agree again (the sign-in's address is the token's own, never anything the request sends);
//  - staff: a Worker read (GET /api/v1/staff/customers/stuck-emails, staff only) lists each such customer with the
//    address the sign-in has and the one the record has, until it clears; the staff app's thin read and its words.
// A login's token is stood in for as "<auth user id>|<the email Supabase holds for it>", as email-change.test.ts's: the
// sign-in routes' verifier answers both, and so does the customer routes' (its `email`, the token's own claim).

vi.setConfig({ testTimeout: 60_000 })

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({
  openRequestDb: () => holder.db as Db,
  closeRequestDb: () => {},
}))
vi.mock('@/server/auth/customer', async (importOriginal) => {
  const login = (token: string) => {
    const [authUserId = '', email = ''] = token.split('|')
    return { authUserId, email }
  }
  return {
    ...(await importOriginal<typeof import('@/server/auth/customer')>()),
    defaultSignInVerifier: () => async (token: string) => login(token),
    // The token's own `email` claim: the address Supabase held for the login when the token was issued (none: null).
    defaultTokenVerifier: () => async (token: string) => {
      const { authUserId, email } = login(token)
      return { authUserId, email: email || null }
    },
  }
})
vi.mock('@/server/http/rate-limit', () => ({
  codeLimiterFor: () => null,
  checkoutAllowed: async () => true,
}))
vi.mock('@/server/stripe/client', async (importOriginal) => {
  const { stripeClientMock } = await import('@/server/rules/testing/replay/stripe-binding')
  return stripeClientMock(await importOriginal<typeof import('@/server/stripe/client')>())
})
vi.mock('@/server/email/resend', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/email/resend')>()),
  sendOwedEmailsNow: async () => null,
}))

/** ORDER_SWITCH with Change email on (a sign-in mends, and a mend that can't is refused). */
const ON = 'customer_email'
/** With Personal info's saves on too. */
const SAVES_ON = 'customer_email,customer_details'
const STUCK = '/api/v1/staff/customers/stuck-emails'
const STAFF_KEY = 'w92j2-staff-key-for-tests'
const STAFF_USER = { email: 'jo@example.com' }
const CLEARED = 'customer.email_change_cleared'

let database: TestDatabase
let db: Db
let stripe: FakeStripe
beforeAll(async () => {
  process.env.STAFF_API_KEY = STAFF_KEY
  database = await startTestDatabase({ schema: 'live' })
  db = database.db
  holder.db = db
  stripe = new FakeStripe()
  await seed(db, stripe)
  replayStripe.current = stripe
}, 120_000)
afterAll(() => {
  replayStripe.current = null
  return database.stop()
})
beforeEach(() => {
  holder.db = db
})

type Body = { ok: boolean; data?: Record<string, unknown>; error?: { code: string; message: string } }
type Answer = { status: number; body: Body }
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>

async function call(route: unknown, method: 'GET' | 'POST', ending: string, token: string, body: unknown, options: { key?: string; switchOn?: string } = {}): Promise<Answer> {
  return withSwitch(options.switchOn ?? ON, async () => {
    const response = await (route as Handler)(
      new Request(`https://worker.test/api/v1/customer/${ending}`, {
        method,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...(options.key ? { 'idempotency-key': options.key } : {}) },
        ...(method === 'POST' ? { body: JSON.stringify(body) } : {}),
      }),
      { params: Promise.resolve({}) }
    )
    return { status: response.status, body: (await response.json()) as Body }
  })
}
const details = (token: string) => call(detailsRoute, 'GET', 'details', token, undefined)
const link = (token: string) => call(linkRoute, 'POST', 'sign-in/link', token, {})
const sync = (token: string) => call(syncRoute, 'POST', 'email/sync', token, {}, { key: crypto.randomUUID() })

type StuckLine = {
  customerId: string
  firstName: string
  lastName: string
  recordEmail: string
  loginEmail: string
  kind: 'email_change' | 'sign_in'
  since: string
  heldBy: { customerId: string; name: string } | null
}
type StaffAnswer = { status: number; body: { ok: boolean; data?: { customers: StuckLine[] }; error?: { code: string } } }

/** The staff read, as the staff app's resource sends it: the key, and who is signed in to Retool. */
async function staffRead(headers: Record<string, string> = { authorization: `Bearer ${STAFF_KEY}`, 'x-staff-email': STAFF_USER.email }): Promise<StaffAnswer> {
  const { GET } = (await import('@/app/api/v1/staff/customers/stuck-emails/route')) as { GET: Handler }
  const response = await GET(new Request(`https://worker.test${STUCK}`, { headers }), { params: Promise.resolve({}) })
  return { status: response.status, body: (await response.json()) as StaffAnswer['body'] }
}
/** The staff read's lines on one customer (other tests' customers are on the list too). */
async function linesFor(customerId: string): Promise<StuckLine[]> {
  const answer = await staffRead()
  expect(answer.body.ok, JSON.stringify(answer.body)).toBe(true)
  return (answer.body.data?.customers ?? []).filter((line) => line.customerId === customerId)
}

let n = 0
/** A new login (a row in the stand-in auth.users), with no customer yet. */
async function newLogin(): Promise<string> {
  n += 1
  const login = `46000000-0000-4000-8000-${String(n).padStart(12, '0')}`
  await database.pg.exec(`RESET ROLE; INSERT INTO auth.users (id) VALUES ('${login}'); SET ROLE paddock_worker;`)
  return login
}
interface SignedIn {
  id: string
  login: string
  /** The login's token while Supabase holds `email` for it. */
  as: (email: string) => string
}
/** A customer with a login. */
async function signedIn(email: string): Promise<SignedIn> {
  const login = await newLogin()
  const id = await insert(db, 'customers', { first_name: 'Bob', last_name: 'Change', email, auth_user_id: login })
  return { id, login, as: (address) => `${login}|${address}` }
}
/** A customer with no login (staff made them, or a guest checkout). */
const otherCustomer = (email: string) => insert(db, 'customers', { first_name: 'Olive', last_name: 'Other', email })

type AuditRow = { action: string; actor_type: string; actor_id: string | null; details: Record<string, unknown> }
const auditOf = (customerId: string) =>
  db.query<AuditRow>('SELECT action, actor_type, actor_id, details FROM audit_log WHERE entity_type = $1 AND entity_id = $2 ORDER BY at, ctid', ['customer', customerId])
const actionsOf = async (customerId: string) => (await auditOf(customerId)).map((row) => row.action)

describe('the customer: Personal info says the email change is stuck (WQ246)', () => {
  it('a sign-in whose mend was refused (another record has its address): the details read says so, for that customer alone, until the record and the sign-in agree again', async () => {
    const bob = await signedIn('bob.stuck@example.com')
    // Another customer, signed in with their own login, holds the address Bob's sign-in now has.
    const holding = await signedIn('bob.new@example.com')
    const carol = await signedIn('carol.plain@example.com')
    // Bob's sign-in moved to the new address in Supabase; the sign-in's mend is refused, and staff get the row.
    expect((await link(bob.as('bob.new@example.com'))).body.data).toMatchObject({ status: 'linked', customer: { email: 'bob.stuck@example.com' } })
    expect(await actionsOf(bob.id)).toEqual([EMAIL_CHANGE_REFUSED_ACTION])

    const bobs = await details(bob.as('bob.new@example.com'))
    expect(customerDetailsOutputSchema.parse(bobs.body.data)).toMatchObject({ email: 'bob.stuck@example.com', emailChangeStuck: true })
    // Another's state is never shown: the customer whose record has the address, and one with nothing stuck.
    expect((await details(holding.as('bob.new@example.com'))).body.data).toMatchObject({ email: 'bob.new@example.com', emailChangeStuck: false })
    expect((await details(carol.as('carol.plain@example.com'))).body.data).toMatchObject({ email: 'carol.plain@example.com', emailChangeStuck: false })

    // A person put Bob's sign-in back to the record's address: they agree again, and nothing is said.
    expect((await details(bob.as('bob.stuck@example.com'))).body.data).toMatchObject({ emailChangeStuck: false })
    // A token with no address of its own says nothing either.
    expect((await details(bob.as(''))).body.data).toMatchObject({ emailChangeStuck: false })
  })

  it('a change refused after its code (Change email\'s own press): the same, and it goes once the address is free and the record takes it', async () => {
    const dot = await signedIn('dot.old@example.com')
    const olive = await otherCustomer('dot.new@example.com')
    expect((await sync(dot.as('dot.new@example.com'))).body.error).toMatchObject({ code: 'CONFLICT' })
    expect((await details(dot.as('dot.new@example.com'))).body.data).toMatchObject({ email: 'dot.old@example.com', emailChangeStuck: true })
    // The other record's email is put right (by hand): the sign-in's next mend can finish it, so nothing is stuck now.
    await db.query("UPDATE customers SET email = 'olive.dot.fixed@example.com' WHERE id = $1", [olive])
    expect((await details(dot.as('dot.new@example.com'))).body.data).toMatchObject({ emailChangeStuck: false })
    expect((await link(dot.as('dot.new@example.com'))).body.data).toMatchObject({ customer: { email: 'dot.new@example.com' } })
    expect((await details(dot.as('dot.new@example.com'))).body.data).toMatchObject({ email: 'dot.new@example.com', emailChangeStuck: false })
  })

  it('Save details and Save address answer it too, so the sentence stays after a save', async () => {
    const dan = await signedIn('dan.stuck@example.com')
    await otherCustomer('dan.new@example.com')
    const token = dan.as('dan.new@example.com')
    await link(token)
    const seen = { firstName: 'Bob', lastName: 'Change', phone: '' }
    const saved = await call(saveDetailsRoute, 'POST', 'details', token, { firstName: 'Dan', lastName: 'Change', phone: '', seen }, { key: crypto.randomUUID(), switchOn: SAVES_ON })
    expect(saved.body.data).toMatchObject({ firstName: 'Dan', email: 'dan.stuck@example.com', emailChangeStuck: true })
    const address = { line1: '1 Mill Lane', line2: '', city: 'Hebden Bridge', postcode: 'HX7 8AA' }
    const savedAddress = await call(addressRoute, 'POST', 'address', token, { address }, { key: crypto.randomUUID(), switchOn: SAVES_ON })
    expect(savedAddress.body.data).toMatchObject({ address: { line1: '1 Mill Lane' }, emailChangeStuck: true })
  })
})

describe('staff: Needs attention lists a stuck email change until it clears (WQ246)', () => {
  it('lists the customer with the address the sign-in has and the one the record has, and whose record has it; staff only', async () => {
    const eve = await signedIn('eve.old@example.com')
    const olive = await otherCustomer('eve.new@example.com')
    expect(await linesFor(eve.id)).toEqual([])
    await link(eve.as('eve.new@example.com'))
    const [line, ...more] = await linesFor(eve.id)
    expect(more).toEqual([])
    expect(line).toEqual({
      customerId: eve.id,
      firstName: 'Bob',
      lastName: 'Change',
      recordEmail: 'eve.old@example.com',
      loginEmail: 'eve.new@example.com',
      kind: 'email_change',
      since: expect.any(String),
      heldBy: { customerId: olive, name: 'Olive Other' },
    })
    expect(Number.isNaN(Date.parse(line?.since ?? ''))).toBe(false)
    // Staff only: no key; a customer's own token; the key with no staff member named; one no staff record matches.
    expect((await staffRead({})).status).toBe(401)
    expect((await staffRead({ authorization: `Bearer ${eve.as('eve.new@example.com')}`, 'x-staff-email': STAFF_USER.email })).status).toBe(401)
    expect((await staffRead({ authorization: `Bearer ${STAFF_KEY}` })).status).toBe(401)
    expect((await staffRead({ authorization: `Bearer ${STAFF_KEY}`, 'x-staff-email': 'eve.old@example.com' })).status).toBe(401)
  })

  it('clears once the record takes the address: it is freed by hand (the line names nobody now), and the next sign-in finishes the change', async () => {
    const fay = await signedIn('fay.old@example.com')
    const olive = await otherCustomer('fay.new@example.com')
    await link(fay.as('fay.new@example.com'))
    expect(await linesFor(fay.id)).toMatchObject([{ loginEmail: 'fay.new@example.com', heldBy: { customerId: olive } }])
    await db.query("UPDATE customers SET email = 'olive.fay.fixed@example.com' WHERE id = $1", [olive])
    // The record and the sign-in still differ until the sign-in's next mend.
    expect(await linesFor(fay.id)).toMatchObject([{ recordEmail: 'fay.old@example.com', loginEmail: 'fay.new@example.com', heldBy: null }])
    expect((await link(fay.as('fay.new@example.com'))).body.data).toMatchObject({ customer: { email: 'fay.new@example.com' } })
    expect(await linesFor(fay.id)).toEqual([])
  })

  it('clears once the sign-in is back at the record’s address (a person put it back): the next sign-in notes it with one row, and a sign-in with nothing stuck writes none', async () => {
    const gus = await signedIn('gus.old@example.com')
    await otherCustomer('gus.new@example.com')
    await link(gus.as('gus.new@example.com'))
    expect(await linesFor(gus.id)).toHaveLength(1)
    await link(gus.as('gus.old@example.com'))
    expect(await linesFor(gus.id)).toEqual([])
    await link(gus.as('gus.old@example.com'))
    expect((await auditOf(gus.id)).filter((row) => row.action === CLEARED)).toEqual([
      { action: CLEARED, actor_type: 'customer', actor_id: gus.id, details: { channel: 'customer', how: 'sign_in', email: 'gus.old@example.com' } },
    ])
    const hal = await signedIn('hal.plain@example.com')
    await link(hal.as('hal.plain@example.com'))
    expect(await actionsOf(hal.id)).toEqual([])
  })

  it('a refusal after a change that went through is listed again (one row for an address since the record last changed)', async () => {
    const ivy = await signedIn('ivy.old@example.com')
    await otherCustomer('ivy.taken@example.com')
    await link(ivy.as('ivy.taken@example.com'))
    // The sign-in moves on to a free address: the record follows, and the line goes.
    expect((await link(ivy.as('ivy.free@example.com'))).body.data).toMatchObject({ customer: { email: 'ivy.free@example.com' } })
    expect(await linesFor(ivy.id)).toEqual([])
    // Back to the taken one: refused again, and listed again.
    await link(ivy.as('ivy.taken@example.com'))
    expect(await linesFor(ivy.id)).toMatchObject([{ recordEmail: 'ivy.free@example.com', loginEmail: 'ivy.taken@example.com', kind: 'email_change' }])
    expect((await actionsOf(ivy.id)).filter((action) => action === EMAIL_CHANGE_REFUSED_ACTION)).toHaveLength(2)
    // However often it is tried now, one row.
    await link(ivy.as('ivy.taken@example.com'))
    expect((await actionsOf(ivy.id)).filter((action) => action === EMAIL_CHANGE_REFUSED_ACTION)).toHaveLength(2)
  })

  it("W85a's sign-in turned away: the record with its address is listed (the address that sign-in has) until the record moves off it", async () => {
    const jude = await signedIn('jude.held@example.com')
    // Another login has the address in Supabase now (Jude's own sign-in moved on and the record didn't follow).
    const other = await newLogin()
    expect((await link(`${other}|jude.held@example.com`)).body.error).toMatchObject({ code: 'CONFLICT' })
    expect((await auditOf(jude.id)).map((row) => [row.action, row.details])).toEqual([
      ['customer.sign_in_refused', { reason: 'email_linked_elsewhere', refusedAuthUserId: other, linkedAuthUserId: jude.login, email: 'jude.held@example.com' }],
    ])
    expect(await linesFor(jude.id)).toEqual([
      { customerId: jude.id, firstName: 'Bob', lastName: 'Change', recordEmail: 'jude.held@example.com', loginEmail: 'jude.held@example.com', kind: 'sign_in', since: expect.any(String), heldBy: null },
    ])
    // Jude's own sign-in, at its new address: the record follows it, and the address is free for the other sign-in.
    expect((await link(jude.as('jude.moved@example.com'))).body.data).toMatchObject({ customer: { email: 'jude.moved@example.com' } })
    expect(await linesFor(jude.id)).toEqual([])
  })

  it("…or until a person links the record to another sign-in", async () => {
    const kit = await signedIn('kit.held@example.com')
    const other = await newLogin()
    await link(`${other}|kit.held@example.com`)
    expect(await linesFor(kit.id)).toHaveLength(1)
    await db.query('UPDATE customers SET auth_user_id = $2::uuid WHERE id = $1', [kit.id, other])
    expect(await linesFor(kit.id)).toEqual([])
  })

  it('a stuck change clears once the record is given the address by hand (no change row of its own: the records say so)', async () => {
    const mia = await signedIn('mia.old@example.com')
    const olive = await otherCustomer('mia.new@example.com')
    await link(mia.as('mia.new@example.com'))
    expect(await linesFor(mia.id)).toHaveLength(1)
    await db.query("UPDATE customers SET email = 'olive.mia.fixed@example.com' WHERE id = $1", [olive])
    await db.query("UPDATE customers SET email = 'mia.new@example.com' WHERE id = $1", [mia.id])
    expect(await linesFor(mia.id)).toEqual([])
    expect(await actionsOf(mia.id)).toEqual([EMAIL_CHANGE_REFUSED_ACTION])
  })

  it('a turned-away sign-in clears once the record is moved off its address by hand (no change row of its own)', async () => {
    const ned = await signedIn('ned.held@example.com')
    const other = await newLogin()
    await link(`${other}|ned.held@example.com`)
    expect(await linesFor(ned.id)).toHaveLength(1)
    await db.query("UPDATE customers SET email = 'ned.moved@example.com' WHERE id = $1", [ned.id])
    expect(await linesFor(ned.id)).toEqual([])
    expect(await actionsOf(ned.id)).toEqual(['customer.sign_in_refused'])
  })
})

describe("the staff app's line (backend/paddock/getStuckEmails.ts, frontend/utils/stuckEmails.ts)", () => {
  const appDir = staffAppDir()
  const backendFunction = (name: string) => import(/* @vite-ignore */ path.join(appDir, `backend/paddock/${name}`))
  const words = () => import(/* @vite-ignore */ path.join(appDir, 'frontend/utils/stuckEmails'))

  it('the thin read answers the list as the Worker gives it, and an empty list with words saying so when the Worker gives no answer', async () => {
    const lou = await signedIn('lou.old@example.com')
    await otherCustomer('lou.new@example.com')
    await link(lou.as('lou.new@example.com'))
    const { default: getStuckEmails, STUCK_EMAILS_UNREACHABLE } = await backendFunction('getStuckEmails')
    vi.stubGlobal('paddockWorkerV1', { rawRequest: bindStaffRoutes(db) })
    try {
      const answer = (await getStuckEmails({ user: STAFF_USER })) as { customers: StuckLine[]; workerProblem?: string }
      expect(answer.customers.filter((line) => line.customerId === lou.id)).toMatchObject([{ recordEmail: 'lou.old@example.com', loginEmail: 'lou.new@example.com', kind: 'email_change' }])
      expect(answer).not.toHaveProperty('workerProblem')
    } finally {
      vi.unstubAllGlobals()
    }
    vi.stubGlobal('paddockWorkerV1', {
      rawRequest: async () => {
        throw new Error('connect ECONNREFUSED')
      },
    })
    try {
      expect(await getStuckEmails({ user: STAFF_USER })).toEqual({ customers: [], workerProblem: STUCK_EMAILS_UNREACHABLE })
      expect(STUCK_EMAILS_UNREACHABLE).toBe("The booking system didn't answer, so customers whose email or sign-in needs attention can't be listed right now. Look again in a minute.")
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('the words (drafted)', async () => {
    const { STUCK_EMAILS_HEADING, stuckEmailBadge, stuckEmailWords } = await words()
    expect(STUCK_EMAILS_HEADING).toBe('Needs attention: sign-ins')
    const held = { kind: 'email_change', recordEmail: 'sam@example.com', loginEmail: 'sam.new@example.com', heldBy: { customerId: 'c-2', name: 'Olive Other' } }
    expect(stuckEmailBadge(held)).toBe('Email change stuck')
    expect(stuckEmailWords(held)).toBe("Signs in as sam.new@example.com, but the record still has sam@example.com: another customer's record (Olive Other) has sam.new@example.com.")
    expect(stuckEmailWords({ ...held, heldBy: null })).toBe('Signs in as sam.new@example.com, but the record still has sam@example.com: sam.new@example.com is free now, so the change finishes the next time they sign in.')
    const turnedAway = { kind: 'sign_in', recordEmail: 'sam@example.com', loginEmail: 'sam@example.com', heldBy: null }
    expect(stuckEmailBadge(turnedAway)).toBe('Sign-in turned away')
    expect(stuckEmailWords(turnedAway)).toBe("A sign-in as sam@example.com was turned away: this customer's record has that email but is linked to another sign-in.")
  })
})
