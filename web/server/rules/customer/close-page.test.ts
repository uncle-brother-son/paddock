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
  inMinimumTerm,
  later,
  MO,
  NOBODY,
  PLACE,
  SAM,
  SEAT,
  SOAP_ORDER,
  type Prepare,
} from '@/server/rules/testing/close-account'
import { ID } from '@/server/rules/testing/replay/scenarios'
import { withSwitch } from '@/server/rules/testing/sweep/booking-presses'
import { startReplay, type ReplayEnvironment, type ScenarioContext } from '@/server/rules/testing/sweep/run'
import { ACCOUNT_CLOSE_WORDS as WORDS } from './close-words'

// Brief W92o: the website's own calls (lib/account/writes.ts) answered by the Worker's own routes, so what the Close pages
// and Preferences send, and how they read each answer, is held to what the Worker takes and gives, and not only to the
// stories' samples. The address, the headers and the body are the page's, as a browser would send them; the database is
// the replay's, with migration 047 in it. What each rule does is close-quote, close, closed-accounts and data-export's.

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
const scene = (work: (context: ScenarioContext) => Promise<void>, prepare?: Prepare) => closeScene(environment, work, prepare)

const answered = <Answer>(result: AccountWrite<Answer>): Answer => {
  if (result.kind !== 'done') throw new Error(`Not answered: ${JSON.stringify(result)}`)
  return result.answer
}
type Confirm = Extract<CloseView, { kind: 'confirm' }>
/** The page read and drawn. */
const shown = async (login: string): Promise<CloseView> => closeView(answered(await PAGE.closeQuote(login)))
const toConfirm = (view: CloseView): Confirm => {
  if (view.kind !== 'confirm') throw new Error(`Something is in the way: ${JSON.stringify(view)}`)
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
  it('a membership with a payment still to take: what the page shows is what it sends back, and it closes', () =>
    scene(async () => {
      const { view, input } = await ready(MO)
      expect(view).toMatchObject({
        title: 'Close your account',
        email: 'mo@example.com',
        intro: 'What happens to your membership',
        happens: [
          {
            title: 'Your Core membership will be cancelled',
            body: 'You’re still in your minimum term, so you’ll be charged your last payment of £40 on 20 November 2026. Your membership ends on 20 December 2026, but you won’t be able to book online once your account is closed.',
          },
        ],
        tick: 'I understand my membership will end on 20 December 2026.',
      })
      expect(view.keep).toContain('only until your last membership payment on 20 November 2026,')
      expect(view.closed.intro).toContain('mo@example.com')
      expect(heard(await pressed(MO, input))).toEqual({ kind: 'done', keyLetGo: true })
      expect(await recordOf(ID.member)).toEqual({ closed: true, linked: false })
    }, inMinimumTerm))

  it('a pass and no membership', () =>
    scene(async () => {
      const { view, input } = await ready(SAM)
      expect(view.happens).toEqual([{ key: `pass:${ID.ownedPass}`, title: 'You’ll lose 3 sessions on your Five Sessions pass', body: 'Unused pass sessions can’t be refunded or transferred.' }])
      expect(view.confirmed).toEqual({ memberships: [], passes: [{ passId: ID.ownedPass, sessionsLeft: 3 }] })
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
      const view = quote && closeView(quote)
      if (view?.kind !== 'blocked') throw new Error('the page should show the list')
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
      await desk(context, PLACE)
      await db.query('UPDATE orders SET refund_owed_amount = 12.50 WHERE customer_id = $1::uuid', [ID.member])
      const view = await shown(MO)
      if (view.kind !== 'blocked') throw new Error('the page should show the list')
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
