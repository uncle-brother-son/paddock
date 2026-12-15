import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { POST as bookingCancel } from '@/app/api/v1/customer/bookings/[bookingId]/cancel/route'
import { POST as bookingCancelQuote } from '@/app/api/v1/customer/bookings/[bookingId]/cancel/quote/route'
import { GET as bookings } from '@/app/api/v1/customer/bookings/route'
import { GET as closeQuote } from '@/app/api/v1/customer/close/route'
import { GET as dashboard } from '@/app/api/v1/customer/dashboard/route'
import { GET as details } from '@/app/api/v1/customer/details/route'
import { POST as eventCancel } from '@/app/api/v1/customer/event-bookings/[eventBookingId]/cancel/route'
import { POST as eventCancelQuote } from '@/app/api/v1/customer/event-bookings/[eventBookingId]/cancel/quote/route'
import { GET as eventBookings } from '@/app/api/v1/customer/event-bookings/route'
import { GET as exportState } from '@/app/api/v1/customer/export/route'
import { GET as me } from '@/app/api/v1/customer/me/route'
import { GET as membershipPayments } from '@/app/api/v1/customer/membership-payments/route'
import { GET as memberships } from '@/app/api/v1/customer/memberships/route'
import { GET as orders } from '@/app/api/v1/customer/orders/route'
import { GET as passes } from '@/app/api/v1/customer/passes/route'
import { GET as preferences } from '@/app/api/v1/customer/preferences/route'
import { POST as signInCreate } from '@/app/api/v1/customer/sign-in/create/route'
import { POST as signInLink } from '@/app/api/v1/customer/sign-in/link/route'
import { GET as storeCredit } from '@/app/api/v1/customer/store-credit/route'
import * as contracts from '@/contracts'
import type { Db } from '@/server/db'
import { ROUTE_DETAILS_WORDS } from '@/server/rules/orders/website-words'

// Brief W92z2 (the W92z audit's N-routes 2): a customer route reads nothing it doesn't know. Ten inputs dropped an
// unknown key without a word (`z.object`): the session and event cancels and their quotes, the sign-in's link and
// create, and the query of every list and account read. The audit's run showed no effect (a `customerId`, `customer_id`,
// `email` or `price` sent with them changed nothing: the customer is always the token's), but every other customer
// route refused all four, and a key that is dropped today is one a later change could start to read. Now every one is a
// `z.strictObject`, as elsewhere:
//  - every route under app/api/v1/customer names a contract as its input, and no object anywhere in that contract lets
//    an unknown key through (a new route with a loose input fails here);
//  - the routes the audit named, pressed as a signed-in customer with each of its four keys: 400, before anything is
//    read or written.

const WEB = path.resolve(__dirname, '..')
const CUSTOMER_ROUTES = path.join(WEB, 'app/api/v1/customer')

// --- What a contract lets through

type Def = {
  type: string
  shape?: Record<string, Schema>
  catchall?: Schema
  innerType?: Schema
  element?: Schema
  options?: Schema[]
  left?: Schema
  right?: Schema
  items?: Schema[]
  rest?: Schema | null
  keyType?: Schema
  valueType?: Schema
  in?: Schema
  out?: Schema
  getter?: () => Schema
}
type Schema = { _zod: { def: Def } }

/** The kinds of schema that hold no other schema. */
const LEAVES = new Set(['string', 'number', 'bigint', 'boolean', 'date', 'symbol', 'null', 'undefined', 'void', 'never', 'nan', 'literal', 'enum', 'template_literal', 'file', 'transform', 'custom'])
/** The kinds that wrap one schema (`innerType`). */
const WRAPPERS = new Set(['optional', 'nullable', 'default', 'prefault', 'nonoptional', 'readonly', 'catch', 'success', 'promise'])

/**
 * Where in a contract an unknown key would be let through: every object that isn't strict (`z.object` drops the key,
 * `z.looseObject` keeps it), and every value that takes anything (`z.unknown`, `z.any`), by its path. A kind of schema
 * this doesn't know is an error, never a pass.
 */
function letsThrough(schema: Schema, at = '', found: string[] = [], seen = new Set<Schema>()): string[] {
  if (seen.has(schema)) return found
  seen.add(schema)
  const def = schema._zod.def
  const inside = (inner: Schema | null | undefined, where = at) => {
    if (inner) letsThrough(inner, where, found, seen)
  }
  if (def.type === 'object') {
    if (def.catchall?._zod.def.type !== 'never') found.push(at || '(the input itself)')
    for (const [key, value] of Object.entries(def.shape ?? {})) inside(value, at ? `${at}.${key}` : key)
  } else if (def.type === 'unknown' || def.type === 'any') found.push(`${at || '(the input itself)'}: ${def.type}`)
  else if (WRAPPERS.has(def.type)) inside(def.innerType)
  else if (def.type === 'array' || def.type === 'set') inside(def.element ?? def.valueType, `${at}[]`)
  else if (def.type === 'union') for (const option of def.options ?? []) inside(option)
  else if (def.type === 'intersection') [def.left, def.right].forEach((side) => inside(side))
  else if (def.type === 'tuple') [...(def.items ?? []), def.rest].forEach((item) => inside(item, `${at}[]`))
  else if (def.type === 'record' || def.type === 'map') [def.keyType, def.valueType].forEach((side) => inside(side, `${at}{}`))
  else if (def.type === 'pipe') [def.in, def.out].forEach((side) => inside(side))
  else if (def.type === 'lazy') inside(def.getter?.())
  else if (!LEAVES.has(def.type)) throw new Error(`This test doesn't know a "${def.type}" schema (at ${at || 'the input itself'}): add it to letsThrough.`)
  return found
}

function routeFilesUnder(dir: string): string[] {
  return readdirSync(dir)
    .flatMap((name) => {
      const full = path.join(dir, name)
      return statSync(full).isDirectory() ? routeFilesUnder(full) : name === 'route.ts' ? [path.relative(WEB, full).split(path.sep).join('/')] : []
    })
    .sort()
}

/** Every `defineRoute` in a route file, with the contract it names as its input (null when it names none). */
function inputsOf(file: string): Array<{ route: string; input: string | null }> {
  const source = readFileSync(path.join(WEB, file), 'utf8')
  return source
    .split(/\bdefineRoute\(/)
    .slice(1)
    .map((config, index) => ({ route: `${file}#${index + 1}`, input: /^\s*\{[^}]*?\binput: ([A-Za-z0-9_]+)\s*[,}]/.exec(config)?.[1] ?? null }))
}

describe('W92z2 (N-routes 2): a customer route refuses a key it does not know', () => {
  it('the check itself: a plain or loose object is found wherever it sits, and a strict one is not', () => {
    const strict = z.strictObject({ a: z.string(), b: z.strictObject({ c: z.number() }).optional(), d: z.array(z.strictObject({ e: z.guid().toLowerCase() })).nullable() })
    expect(letsThrough(strict as unknown as Schema)).toEqual([])
    expect(letsThrough(strict.extend({ f: z.boolean() }) as unknown as Schema)).toEqual([])
    expect(letsThrough(strict.refine(() => true) as unknown as Schema)).toEqual([])
    expect(letsThrough(z.object({}) as unknown as Schema)).toEqual(['(the input itself)'])
    expect(letsThrough(z.looseObject({}) as unknown as Schema)).toEqual(['(the input itself)'])
    expect(letsThrough(z.object({ a: z.string() }).extend({ b: z.string() }) as unknown as Schema)).toEqual(['(the input itself)'])
    expect(
      letsThrough(
        z.strictObject({
          a: z.object({ b: z.string() }).optional(),
          c: z.array(z.object({})),
          d: z.union([z.strictObject({ e: z.literal(1) }), z.object({ e: z.literal(2) })]),
          f: z.discriminatedUnion('g', [z.strictObject({ g: z.literal('x') }), z.strictObject({ g: z.literal('y'), h: z.object({}).nullable() })]),
          i: z.record(z.string(), z.object({})),
          j: z.unknown(),
          k: z.string().transform((text) => text.trim()),
        }) as unknown as Schema
      )
    ).toEqual(['a', 'c[]', 'd', 'f.h', 'i{}', 'j: unknown'])
  })

  it('every route under app/api/v1/customer names a contract as its input, and nothing in it lets an unknown key through', () => {
    const routes = routeFilesUnder(CUSTOMER_ROUTES).flatMap(inputsOf)
    // Every route file is read (more than fifty routes today), and each defineRoute in it names its input.
    expect(routes.length).toBeGreaterThan(50)
    expect(routes.filter((route) => route.input === null)).toEqual([])
    const known = contracts as unknown as Record<string, Schema | undefined>
    expect(routes.filter((route) => route.input !== null && known[route.input]?._zod === undefined)).toEqual([])
    const loose = routes.flatMap((route) => {
      const schema = route.input === null ? undefined : known[route.input]
      return schema ? letsThrough(schema).map((where) => `${route.route} ${route.input}: ${where}`) : []
    })
    expect(loose).toEqual([])
  })
})

// --- Through the routes

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({ openRequestDb: () => holder.db as Db, closeRequestDb: () => {} }))
// The token here is the login's id (checking a real token is server/auth/customer.test.ts's); the customer is still
// found from it by the real authenticateCustomer.
vi.mock('@/server/auth/customer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/auth/customer')>()),
  defaultTokenVerifier: () => async (token: string) => ({ authUserId: token }),
  defaultSignInVerifier: () => async (token: string) => ({ authUserId: token, email: 'sam@example.test' }),
}))

const LOGIN = '33000000-0000-4000-8000-00000000c401'
const CUSTOMER = '10000000-0000-4000-8000-00000000c401'
const OTHER = '10000000-0000-4000-8000-00000000c402'
const BOOKING = '20000000-0000-4000-8000-00000000c401'
const SIGN_IN_READ = 'SELECT id, email, auth_user_id FROM customers WHERE auth_user_id = $1 LIMIT 2'

/** The four keys the audit sent: another customer's id (two spellings), another address, a price. */
const EXTRAS: ReadonlyArray<[string, string]> = [
  ['customerId', OTHER],
  ['customer_id', OTHER],
  ['email', 'someone.else@example.test'],
  ['price', '0.00'],
]

/** A database that answers the sign-in's own read and nothing else: any other question means a handler ran. */
function signInOnly(): { db: Db; asked: string[] } {
  const asked: string[] = []
  const db = {
    query: async (sql: string): Promise<unknown[]> => {
      asked.push(sql)
      if (sql === SIGN_IN_READ) return [{ id: CUSTOMER, email: 'sam@example.test', auth_user_id: LOGIN }]
      throw new Error('a handler ran')
    },
    transaction: async (): Promise<never> => {
      asked.push('a transaction')
      throw new Error('a handler ran')
    },
  }
  return { db: db as unknown as Db, asked }
}

type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>
type Answer = { status: number; error: { code?: string; message?: string; field?: string; details?: { reason?: string; message?: string; issues?: Array<{ field: string; message: string }> } } | null; asked: string[]; logged: { status?: number; errorCode?: string; errorDetail?: string } }

let logged: string[] = []
beforeEach(() => {
  logged = []
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => void logged.push(String(line)))
  vi.spyOn(console, 'error').mockImplementation((line: unknown) => void logged.push(String(line)))
})
afterEach(() => vi.restoreAllMocks())

async function press(route: unknown, method: 'GET' | 'POST', address: string, params: Record<string, string>, body: Record<string, unknown>, query: Record<string, string> = {}): Promise<Answer> {
  const { db, asked } = signInOnly()
  holder.db = db
  const url = new URL(`https://worker.test/api/v1/customer/${address}`)
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value)
  const headers: Record<string, string> = { authorization: `Bearer ${LOGIN}` }
  if (method === 'POST') Object.assign(headers, { 'content-type': 'application/json', 'idempotency-key': crypto.randomUUID() })
  const response = await (route as Handler)(new Request(url, { method, headers, ...(method === 'POST' ? { body: JSON.stringify(body) } : {}) }), { params: Promise.resolve(params) })
  const answer = (await response.json()) as { error?: Answer['error'] }
  return { status: response.status, error: answer.error ?? null, asked, logged: JSON.parse(logged.at(-1) ?? '{}') as Answer['logged'] }
}

/** The reads whose only input is the query: none takes anything. */
const READS: ReadonlyArray<[string, unknown, z.ZodType]> = [
  ['bookings', bookings, contracts.customerAccountListInputSchema],
  ['close', closeQuote, contracts.customerAccountListInputSchema],
  ['dashboard', dashboard, contracts.customerAccountListInputSchema],
  ['details', details, contracts.customerDetailsInputSchema],
  ['event-bookings', eventBookings, contracts.customerAccountListInputSchema],
  ['export', exportState, contracts.customerAccountListInputSchema],
  ['me', me, contracts.customerMeInputSchema],
  ['membership-payments', membershipPayments, contracts.customerAccountListInputSchema],
  ['memberships', memberships, contracts.customerAccountListInputSchema],
  ['orders', orders, contracts.customerAccountListInputSchema],
  ['passes', passes, contracts.customerAccountListInputSchema],
  ['preferences', preferences, contracts.customerAccountListInputSchema],
  ['store-credit', storeCredit, contracts.customerAccountListInputSchema],
]

/** The cancels and their quotes: the address, its id, a body the route takes, and its input. */
const CANCELS: ReadonlyArray<[string, unknown, Record<string, string>, Record<string, unknown>, z.ZodType]> = [
  [`bookings/${BOOKING}/cancel/quote`, bookingCancelQuote, { bookingId: BOOKING }, {}, contracts.customerBookingCancelQuoteRouteInputSchema],
  [`bookings/${BOOKING}/cancel`, bookingCancel, { bookingId: BOOKING }, { confirmed: { storeCredit: 0 } }, contracts.customerBookingCancelRouteInputSchema],
  [`event-bookings/${BOOKING}/cancel/quote`, eventCancelQuote, { eventBookingId: BOOKING }, { attendeeIds: [OTHER] }, contracts.customerEventCancelQuoteRouteInputSchema],
  [`event-bookings/${BOOKING}/cancel`, eventCancel, { eventBookingId: BOOKING }, { attendeeIds: [OTHER], confirmed: { storeCredit: 0 } }, contracts.customerEventCancelRouteInputSchema],
]

/** A refusal of the request's shape on a customer route, as the website's routes word it (W89c2), with what the log says of it. */
const refused = (answer: Answer) => [answer.status, answer.error?.code, answer.error?.details?.reason, answer.error?.message, answer.asked, answer.logged.errorDetail]

describe('W92z2 (N-routes 2): the routes the audit named, pressed by a signed-in customer with a key they do not take', () => {
  it("every list and account read: a customerId, customer_id, email or price in the query is refused (400) before anything but the sign-in's own read", async () => {
    for (const [address, route, input] of READS) {
      // Without the key the input is one the route takes, so the refusal below is the key's.
      expect(input.safeParse({}).success, address).toBe(true)
      for (const [key, value] of EXTRAS) {
        const answer = await press(route, 'GET', address, {}, {}, { [key]: value })
        expect([address, key, ...refused(answer)]).toEqual([address, key, 400, 'VALIDATION', 'details_needed', ROUTE_DETAILS_WORDS, [SIGN_IN_READ], `Unrecognized key: "${key}"`])
      }
    }
  })

  it('the session and event cancels and their quotes: the same four keys in the body, and inside `confirmed`', async () => {
    for (const [address, route, params, body, input] of CANCELS) {
      expect(input.safeParse({ ...body, ...params }).success, address).toBe(true)
      for (const [key, value] of EXTRAS) {
        const answer = await press(route, 'POST', address, params, { ...body, [key]: value })
        expect([address, key, ...refused(answer)]).toEqual([address, key, 400, 'VALIDATION', 'details_needed', ROUTE_DETAILS_WORDS, [SIGN_IN_READ], `Unrecognized key: "${key}"`])
        if (!('confirmed' in body)) continue
        const inside = await press(route, 'POST', address, params, { ...body, confirmed: { storeCredit: 0, [key]: value } })
        expect([address, key, ...refused(inside), inside.error?.field]).toEqual([address, key, 400, 'VALIDATION', 'details_needed', ROUTE_DETAILS_WORDS, [SIGN_IN_READ], `confirmed: Unrecognized key: "${key}"`, 'confirmed'])
      }
    }
  })

  it("the sign-in's link and create (a login that may have no customer yet): refused in zod's own words, the database never asked", async () => {
    const signIns: ReadonlyArray<[string, unknown, Record<string, unknown>, z.ZodType]> = [
      ['sign-in/link', signInLink, {}, contracts.customerSignInLinkInputSchema],
      ['sign-in/create', signInCreate, { firstName: 'Sam', lastName: 'Test', phone: null, marketingConsent: true }, contracts.customerSignInCreateInputSchema],
    ]
    for (const [address, route, body, input] of signIns) {
      expect(input.safeParse(body).success, address).toBe(true)
      for (const [key, value] of EXTRAS) {
        const answer = await press(route, 'POST', address, {}, { ...body, [key]: value })
        expect([address, key, answer.status, answer.error?.code, answer.error?.details?.issues, answer.asked]).toEqual([address, key, 400, 'VALIDATION', [{ field: '', message: `Unrecognized key: "${key}"` }], []])
      }
    }
  })
})
