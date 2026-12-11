import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST as codeRoute } from '@/app/api/v1/customer/close/code/route'
import { GET as quoteRoute, POST as closeRoute } from '@/app/api/v1/customer/close/route'
import { GET as stateRoute, POST as askRoute } from '@/app/api/v1/customer/export/route'
import type { AccountCloseInput } from '@/contracts'
import { closeView, dataCopyNote, refusedQuoteOf, showsAgain, type CloseView } from '@/lib/account/close'
import { ACCOUNT_WRITES as PAGE, asRead, letsKeyGo, type AccountWrite } from '@/lib/account/writes'
import { DbCommitUnknownError, type Db, type Tx } from '@/server/db'
import {
  CLOSE_ON,
  closeScene,
  desk,
  digitsSent,
  emailChanged,
  inTurn,
  later,
  membershipEnding,
  membershipOver,
  MO,
  NOBODY,
  PLACE_IN_FULL,
  SAM,
  SEAT,
  SOAP_ORDER,
  type Prepare,
} from '@/server/rules/testing/close-account'
import { ID } from '@/server/rules/testing/replay/scenarios'
import { withSwitch } from '@/server/rules/testing/sweep/booking-presses'
import { startReplay, type ReplayEnvironment, type ScenarioContext } from '@/server/rules/testing/sweep/run'
import { ACCOUNT_CLOSE_WORDS as WORDS } from './close-words'

// Briefs W92o and W92o2: the website's own calls (lib/account/writes.ts) answered by the Worker's own routes, so what the
// Close pages and Preferences send, and how they read each answer, is held to what the Worker takes and gives, and not only
// to the stories' samples. The address, the headers and the body are the page's, as a browser would send them; the database
// is the replay's, with migration 047 in it. What each rule does is close-quote, close, closed-accounts and data-export's.

vi.setConfig({ testTimeout: 120_000 })

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({ openRequestDb: () => holder.db as Db, closeRequestDb: () => {} }))
vi.mock('@/server/stripe/client', async (importOriginal) => {
  const { stripeClientMock } = await import('@/server/rules/testing/replay/stripe-binding')
  return stripeClientMock(await importOriginal<typeof import('@/server/stripe/client')>())
})
// The token here is the login's id.
vi.mock('@/server/auth/customer', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/auth/customer')>()),
  defaultTokenVerifier: () => async (token: string) => ({ authUserId: token }),
}))
vi.mock('@/server/http/rate-limit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/http/rate-limit')>()),
  checkoutAllowed: async () => true,
}))
vi.mock('@/server/email/resend', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/email/resend')>()),
  sendOwedEmailsNow: async () => null,
}))

type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>
/** The Worker's routes, by the file each is in: an address the page gets wrong finds none. */
const ROUTES: Record<string, unknown> = {
  'GET /api/v1/customer/close': quoteRoute,
  'POST /api/v1/customer/close': closeRoute,
  'POST /api/v1/customer/close/code': codeRoute,
  'GET /api/v1/customer/export': stateRoute,
  'POST /api/v1/customer/export': askRoute,
}
/** ORDER_SWITCH while the page asks. */
const switched = { on: CLOSE_ON }
async function worker(address: string | URL | Request, init?: RequestInit): Promise<Response> {
  const request = new Request(new URL(String(address), 'https://worker.test'), init)
  const route = ROUTES[`${request.method} ${new URL(request.url).pathname}`]
  if (!route) throw new Error(`No such route: ${request.method} ${request.url}`)
  later(1)
  return withSwitch(switched.on, () => (route as Handler)(request, { params: Promise.resolve({}) }))
}

let environment: ReplayEnvironment
let db: Db
beforeAll(async () => {
  environment = await startReplay()
  db = environment.database.db
})
afterAll(() => environment.stop())
beforeEach(() => {
  holder.db = db
  switched.on = CLOSE_ON
  vi.stubGlobal('fetch', worker)
  return () => vi.unstubAllGlobals()
})
/** Mo's membership has ended, as it must have before the account can be closed (WQ253); `memberScene`: still renewing. */
const scene = (work: (context: ScenarioContext) => Promise<void>, prepare?: Prepare) => closeScene(environment, work, inTurn(membershipOver, prepare))
const memberScene = (work: (context: ScenarioContext) => Promise<void>, prepare?: Prepare) => closeScene(environment, work, prepare)

const ONE_THING = 'There’s one thing to sort out before you can close your account. Once it’s sorted, come back here to close your account.'
const WAIT = 'For your security, you can do this from 17 November 2026, 7 days after your email address was changed.'

const answered = <Answer>(result: AccountWrite<Answer>): Answer => {
  if (result.kind !== 'done') throw new Error(`Not answered: ${JSON.stringify(result)}`)
  return result.answer
}
type Confirm = Extract<CloseView, { kind: 'confirm' }>
type Blocked = Extract<CloseView, { kind: 'blocked' }>
/** The page read and drawn. */
const shown = async (login: string): Promise<CloseView> => closeView(answered(await PAGE.closeQuote(login)))
const toConfirm = (view: CloseView): Confirm => {
  if (view.kind !== 'confirm') throw new Error(`Something is in the way: ${JSON.stringify(view)}`)
  return view
}
const inTheWay = (view: CloseView | null): Blocked => {
  if (view?.kind !== 'blocked') throw new Error(`The page should show what is in the way: ${JSON.stringify(view)}`)
  return view
}
/** The page read, the code asked for and read from its email: what Close my account then sends. */
async function ready(login: string): Promise<{ view: Confirm; input: AccountCloseInput }> {
  const view = toConfirm(await shown(login))
  answered(await PAGE.closeCode(login, crypto.randomUUID()))
  return { view, input: { code: await digitsSent(db), confirmed: view.confirmed } }
}
const pressed = (login: string, input: AccountCloseInput, key: string = crypto.randomUUID()) => PAGE.close(login, key, input)
/** An answer as the page reads it, with whether the press's key is let go (kept only for a press that had no answer). */
const heard = (result: AccountWrite<unknown>) => ({ kind: result.kind, keyLetGo: letsKeyGo(result), ...(result.kind === 'refused' ? { reason: result.reason, field: result.field, message: result.message } : {}) })
const recordOf = async (customerId: string) =>
  (await db.query<{ closed: boolean; linked: boolean }>('SELECT closed_at IS NOT NULL AS closed, auth_user_id IS NOT NULL AS linked FROM customers WHERE id = $1::uuid', [customerId]))[0]
/** `db` with the next transaction (a press's own) committed, or not, and no answer given to its COMMIT. */
function commitUnanswered(saved: boolean): Db {
  let ended = false
  return new Proxy(db, {
    get(target, property, receiver) {
      if (property !== 'transaction' || ended) return Reflect.get(target, property, receiver) as unknown
      ended = true
      return async (work: (tx: Tx) => Promise<unknown>) => {
        if (saved) await target.transaction(work)
        throw new DbCommitUnknownError('The database did not confirm the change.', 'COMMIT: connection lost')
      }
    },
  })
}
/** Sam with no store credit: nothing for them to sort out first, and a pass to lose. */
const samSorted: Prepare = async (seedDb) => void (await seedDb.query('UPDATE customers SET store_credit_balance = 0 WHERE id = $1::uuid', [ID.customer]))

describe('Close my account, pressed by the page itself', () => {
  it('a membership (WQ253): cancelled first, then the day it ends, and nothing to press until it has', () =>
    memberScene(async ({ stripe }) => {
      const renewing = inTheWay(await shown(MO))
      expect([renewing.title, renewing.intro]).toEqual(['Closing your account', ONE_THING])
      expect(renewing.rows.map((row) => [row.title, row.lines, row.note, row.link])).toEqual([
        ['Your Core membership', [], 'Cancel your membership first, then you can close your account once it has ended.', { words: 'View membership', href: '/account/membership' }],
      ])
      const asked = await PAGE.closeCode(MO, crypto.randomUUID())
      expect([heard(asked).reason, refusedQuoteOf(asked)]).toEqual(['blocked', answered(await PAGE.closeQuote(MO))])
      await membershipEnding('2026-12-09')(db, stripe)
      expect(inTheWay(await shown(MO)).rows.map((row) => row.note)).toEqual(['Your membership ends on 10 December 2026. You can close your account after that.'])
      await membershipEnding('2026-11-01')(db, stripe)
      expect(inTheWay(await shown(MO)).rows.map((row) => [row.note, row.link.href])).toEqual([['Please contact us first', '/contact']])
      await db.query("UPDATE customer_memberships SET subscription_status = 'cancelled' WHERE id = $1::uuid", [ID.membership])
      expect((await shown(MO)).kind).toBe('confirm')
    }))

  it('a change of email (WQ254): the day it can be closed, on its own or over the rest', () =>
    memberScene(async () => {
      const both = inTheWay(await shown(MO))
      expect([both.intro, both.rows.length]).toEqual([`${ONE_THING} ${WAIT}`, 1])
      const asked = await PAGE.closeCode(MO, crypto.randomUUID())
      expect(heard(asked)).toEqual({ kind: 'refused', keyLetGo: true, reason: 'email_changed', field: null, message: WAIT })
      expect([showsAgain(asked), refusedQuoteOf(asked)]).toEqual([true, answered(await PAGE.closeQuote(MO))])
      await db.query("UPDATE customer_memberships SET subscription_status = 'cancelled' WHERE id = $1::uuid", [ID.membership])
      expect(inTheWay(await shown(MO))).toMatchObject({ intro: WAIT, rows: [] })
    }, emailChanged('2026-11-10T08:30:00Z')))

  it('a pass and no membership', () =>
    scene(async () => {
      const { view, input } = await ready(SAM)
      expect(view.happens).toEqual([{ key: `pass:${ID.ownedPass}`, title: 'You’ll lose 3 sessions on your Five Sessions pass', body: 'Unused pass sessions can’t be refunded or transferred.' }])
      expect(view.confirmed).toEqual({ passes: [{ passId: ID.ownedPass, sessionsLeft: 3 }] })
      expect([view.title, view.intro, view.email, view.tick]).toEqual(['Close your account', 'What happens to your passes', 'sam@example.com', 'I understand I’ll lose my remaining pass sessions.'])
      expect(view.closed.intro).toContain('sam@example.com')
      expect(heard(await pressed(SAM, input))).toMatchObject({ kind: 'done' })
      expect(await recordOf(ID.customer)).toEqual({ closed: true, linked: false })
    }, samSorted))

  it('no answer to the press: its key is kept, and the same press again tells the page the account has closed', () =>
    scene(async () => {
      const { input } = await ready(MO)
      const key = crypto.randomUUID()
      holder.db = commitUnanswered(true)
      expect(heard(await pressed(MO, input, key))).toEqual({ kind: 'no_answer', keyLetGo: false })
      holder.db = db
      // The page reads `notLinked`, after its own press had no answer, as closed (AccountClose.tsx); so does its next read.
      expect(await pressed(MO, input, key)).toEqual({ kind: 'signed_out', notLinked: true })
      expect(await PAGE.closeQuote(MO)).toEqual({ kind: 'signed_out', notLinked: true })
      expect(await recordOf(ID.member)).toEqual({ closed: true, linked: false })
    }))

  it('no answer, and nothing had been written: the same press again closes the account', () =>
    scene(async () => {
      const { input } = await ready(MO)
      const key = crypto.randomUUID()
      holder.db = commitUnanswered(false)
      expect(heard(await pressed(MO, input, key))).toEqual({ kind: 'no_answer', keyLetGo: false })
      holder.db = db
      expect(await recordOf(ID.member)).toEqual({ closed: false, linked: true })
      expect(heard(await pressed(MO, input, key))).toMatchObject({ kind: 'done' })
      expect(await recordOf(ID.member)).toEqual({ closed: true, linked: false })
    }))

  it('something came up since (a booking and an order at the desk): the page shows the Worker’s new list, each with its button', () =>
    scene(async (context) => {
      const { input } = await ready(MO)
      await desk(context, SEAT)
      await desk(context, SOAP_ORDER)
      const refused = await pressed(MO, input)
      expect(heard(refused)).toEqual({ kind: 'refused', keyLetGo: true, reason: 'blocked', field: null, message: WORDS.blocked })
      expect(showsAgain(refused)).toBe(true)
      const quote = refusedQuoteOf(refused)
      expect(quote).toEqual(answered(await PAGE.closeQuote(MO)))
      const view = inTheWay(quote && closeView(quote))
      expect(view.rows.map((row) => [row.title, row.lines.length, row.link.words])).toEqual([
        ['Upcoming booking', 1, 'View bookings'],
        ['Shop order not yet collected', 1, 'View order'],
      ])
      expect(view.rows[0]?.lines).toEqual(['Sauna - 10:00 - Thursday 12 November'])
      expect(await recordOf(ID.member)).toEqual({ closed: false, linked: true })
      // Asking for the code again gives the same list.
      const code = await PAGE.closeCode(MO, crypto.randomUUID())
      expect([heard(code).reason, refusedQuoteOf(code)]).toEqual(['blocked', quote])
    }))

  it('an event booked and money owed to them: their rows, in the Worker’s order and the page’s words', () =>
    scene(async (context) => {
      await desk(context, PLACE_IN_FULL)
      await db.query('UPDATE orders SET refund_owed_amount = 12.50 WHERE customer_id = $1::uuid', [ID.member])
      const view = inTheWay(await shown(MO))
      expect(view.rows.map((row) => [row.title, row.lines, row.note, row.link.href])).toEqual([
        ['Upcoming event', ['Full Moon Sauna - Tuesday 1 December'], 'Attend it or cancel it first', '/account/events'],
        ['We owe you £12.50', [], 'Please contact us first', '/contact'],
      ])
    }))

  it('a session used at the desk since they confirmed: the page shows the new figures, and confirmed again it closes with the same code', () =>
    scene(async () => {
      const { input } = await ready(SAM)
      await db.query('UPDATE customer_session_passes SET sessions_remaining = 2 WHERE id = $1::uuid', [ID.ownedPass])
      const refused = await pressed(SAM, input)
      expect(heard(refused)).toEqual({ kind: 'refused', keyLetGo: true, reason: 'figures_changed', field: null, message: WORDS.figuresChanged })
      const quote = refusedQuoteOf(refused)
      if (!quote) throw new Error('the refusal should give the new figures')
      const view = toConfirm(closeView(quote))
      expect(view.happens.map((part) => part.title)).toEqual(['You’ll lose 2 sessions on your Five Sessions pass'])
      expect(heard(await pressed(SAM, { code: input.code, confirmed: view.confirmed }))).toMatchObject({ kind: 'done' })
    }, samSorted))

  it('a code that is wrong, and one that has ended: the words go under the code’s field, and the page stays as it is', () =>
    scene(async () => {
      const { input } = await ready(MO)
      const wrong = await pressed(MO, { ...input, code: input.code === '123456' ? '654321' : '123456' })
      expect(heard(wrong)).toEqual({ kind: 'refused', keyLetGo: true, reason: 'code_wrong', field: 'code', message: WORDS.codeWrong })
      expect([showsAgain(wrong), refusedQuoteOf(wrong)]).toEqual([false, null])
      later(10 * 60)
      expect(heard(await pressed(MO, input))).toEqual({ kind: 'refused', keyLetGo: true, reason: 'code_expired', field: 'code', message: WORDS.codeExpired })
    }))

  it('the rest: too soon, switched off, and a sign-in that is no customer’s, each in the Worker’s words', () =>
    scene(async () => {
      answered(await PAGE.closeCode(MO, crypto.randomUUID()))
      expect(heard(await PAGE.closeCode(MO, crypto.randomUUID()))).toEqual({ kind: 'refused', keyLetGo: true, reason: 'too_soon', field: null, message: WORDS.codeTooSoon })
      switched.on = ''
      const off = { kind: 'refused', keyLetGo: true, reason: 'switched_off', field: null, message: WORDS.switchedOff }
      expect([heard(await PAGE.closeQuote(MO)), heard(await PAGE.closeCode(MO, crypto.randomUUID())), heard(await PAGE.exportData(MO, crypto.randomUUID()))]).toEqual([off, off, off])
      expect(asRead(await PAGE.exportState(MO))).toEqual({ kind: 'not_found', message: WORDS.switchedOff })
      switched.on = CLOSE_ON
      expect([await PAGE.closeQuote(NOBODY), await PAGE.exportState(NOBODY)]).toEqual([
        { kind: 'signed_out', notLinked: true },
        { kind: 'signed_out', notLinked: true },
      ])
    }))
})

describe('Download my data, pressed by the page itself', () => {
  it('a change of email (WQ254): the day it can be asked for, there before any press, and the same words when it is pressed', () =>
    memberScene(async () => {
      const state = answered(await PAGE.exportState(MO))
      expect(dataCopyNote(state, state.email)).toBe(WAIT)
      expect(heard(await PAGE.exportData(MO, crypto.randomUUID()))).toEqual({ kind: 'refused', keyLetGo: true, reason: 'email_changed', field: null, message: WAIT })
    }, emailChanged('2026-11-10T08:30:00Z')))

  it('nothing said until one is asked for; then that it is on its way; then that it has gone, and when another can be', () =>
    scene(async () => {
      const before = answered(await PAGE.exportState(MO))
      expect([before.email, dataCopyNote(before, before.email)]).toEqual(['mo@example.com', null])
      const key = crypto.randomUUID()
      const asked = answered(await PAGE.exportData(MO, key))
      expect(dataCopyNote(asked, before.email)).toBe('We’re putting your copy together. We’ll email it to mo@example.com in a few minutes.')
      // The same press again (no answer, say): the same answer, and no second copy.
      expect(answered(await PAGE.exportData(MO, key))).toEqual(asked)
      expect(heard(await PAGE.exportData(MO, crypto.randomUUID()))).toEqual({ kind: 'refused', keyLetGo: true, reason: 'too_soon', field: null, message: WORDS.exportTooSoon })
      await db.query("UPDATE email_outbox SET sent_at = now() WHERE kind = 'data_export'")
      const gone = answered(await PAGE.exportState(MO))
      expect(dataCopyNote(gone, gone.email)).toBe('We’ve emailed you a copy of your data. You can ask for another after 10:00.')
      later(60 * 60)
      const after = answered(await PAGE.exportState(MO))
      expect(dataCopyNote(after, after.email)).toBeNull()
    }))
})
