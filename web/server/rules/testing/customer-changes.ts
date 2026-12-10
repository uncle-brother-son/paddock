import type { BookingChangePayInput, BookingChangePayQuote, BookingChangePayment, CustomerBookingDetail } from '@/contracts'
import { changePaySentOf } from '@/lib/account/change-pay'
import type { Db } from '@/server/db'
import type { FakeStripe } from '@/server/stripe/fake'
import { ID, laterPublicSession, seed, timetableMade } from './replay/scenarios'
import { withSwitch } from './sweep/booking-presses'

/*
 * W92lmn: the customer's own booking changes (add-ons, a guest, a move, paying a Payment needed booking) pressed as the
 * website presses them: through their routes, signed in, with the figures a quote answered sent back by the website's own
 * code (lib/account/change-pay.ts, `changePaySentOf`). Shared by the tests of each change; the mocks every one of them
 * needs (the database, the sign-in, Stripe, the emails' send) are in the test files, where vitest hoists them.
 */

/** Sam's (ID.customer) and Mo's (ID.member) website logins: the token a test signs in with is the login's id. */
export const SAM = '33000000-0000-4000-8000-00000000a501'
export const MO = '33000000-0000-4000-8000-00000000a502'

/** ORDER_SWITCH as live, with the customer's own booking changes on. */
export const CHANGES_ON =
  'no_stripe,saved_card,reader,membership,booking_changes,reader_flows,order_refunds,event_cancels,membership_changes,payment_date_changes,card_moves,lapse_sweep,payment_retries,plan_changes,customer_cancels,website_flows'

/** The add-ons' Sanity ids, as the website sends them. The seed's own add-ons have none. */
export const TOWEL = 'addOn-towel'
export const ROBE = 'addOn-robe'

/** The two logins: `auth.users` is Supabase's, so it is written once, as its owner, and the replay's truncate leaves it. */
export const LOGINS_SQL = `RESET ROLE; INSERT INTO auth.users (id) VALUES ('${SAM}'), ('${MO}') ON CONFLICT DO NOTHING; SET ROLE paddock_worker;`

/** The replay's seed, with both customers signed up and the add-ons on the website. */
export async function seedWithLogins(db: Db, stripe: FakeStripe): Promise<void> {
  await seed(db, stripe)
  await db.query('UPDATE customers SET auth_user_id = $1::uuid WHERE id = $2::uuid', [SAM, ID.customer])
  await db.query('UPDATE customers SET auth_user_id = $1::uuid WHERE id = $2::uuid', [MO, ID.member])
  await db.query('UPDATE addons SET sanity_addon_id = $1::text WHERE id = $2::uuid', [TOWEL, ID.addon])
  await db.query('UPDATE addons SET sanity_addon_id = $1::text WHERE id = $2::uuid', [ROBE, ID.robe])
}

/** The seed to move bookings in: a later public session at the same price (20 Nov), and the timetable made. */
export async function seedToMove(db: Db, stripe: FakeStripe): Promise<void> {
  await seedWithLogins(db, stripe)
  await laterPublicSession(db)
  await timetableMade(db)
}

export interface Answer<Data = Record<string, unknown>> {
  status: number
  replayed: boolean
  body: { ok: boolean; data?: Data; error?: { code: string; message: string; field?: string; details?: { reason?: string; message?: string; kinds?: string[] } } }
}
export interface Press {
  /** The login; null: signed out. */
  as?: string | null
  /** The press's Idempotency-Key. A quote and the finish take none. */
  key?: string
  /** ORDER_SWITCH for the press; the changes are on when left out. */
  kinds?: string
}

type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>

/** A POST to one of the customer's routes, as the page sends it. */
export async function post<Data>(route: unknown, url: string, params: Record<string, string>, body: unknown, { as = SAM, key, kinds = CHANGES_ON }: Press = {}): Promise<Answer<Data>> {
  return withSwitch(kinds, async () => {
    const response = await (route as Handler)(
      new Request(`https://worker.test${url}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(as === null ? {} : { authorization: `Bearer ${as}` }), ...(key ? { 'idempotency-key': key } : {}) },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve(params) }
    )
    return { status: response.status, replayed: response.headers.get('Idempotency-Replayed') === 'true', body: (await response.json()) as Answer<Data>['body'] }
  })
}

/** The account's booking page, as it reads it. */
export async function readBooking(bookingId: string, as = SAM): Promise<CustomerBookingDetail> {
  const { GET } = await import('@/app/api/v1/customer/bookings/[bookingId]/route')
  const response = await (GET as unknown as Handler)(new Request(`https://worker.test/api/v1/customer/bookings/${bookingId}`, { headers: { authorization: `Bearer ${as}` } }), {
    params: Promise.resolve({ bookingId }),
  })
  const body = (await response.json()) as { data?: CustomerBookingDetail; error?: unknown }
  if (!body.data) throw new Error(`The booking was not read: ${JSON.stringify(body.error)}`)
  return body.data
}

/** POST booking-payments/:pendingId/finish, as the page asks it once the browser is done with the payment. */
export async function finishPayment(pendingId: string, as: string | null = SAM): Promise<Answer<{ pendingId: string; status: string; message?: string }>> {
  const { POST } = await import('@/app/api/v1/customer/booking-payments/[pendingId]/finish/route')
  return post(POST, `/api/v1/customer/booking-payments/${pendingId}/finish`, { pendingId }, {}, { as })
}

/** What an answer carried, or a throw naming the refusal. */
export function dataOf<Data>(answer: Answer<Data>): Data {
  if (!answer.body.data) throw new Error(`Refused: ${JSON.stringify(answer.body.error)}`)
  return answer.body.data
}
/** The refusal an answer carried: its code, reason, words and field. */
export function refusalOf(answer: Answer<unknown>): { code: string; reason: string | undefined; message: string; field?: string } {
  const { error } = answer.body
  if (!error) throw new Error(`Not refused: ${JSON.stringify(answer.body.data)}`)
  return { code: error.code, reason: error.details?.reason, message: error.message, ...(error.field ? { field: error.field } : {}) }
}

/** Nothing chosen: the whole of it on a card. */
export const ON_A_CARD = { storeCredit: null, giftCard: null }

/** What a press sends of how it is paid: the quote's figures as the website sends them back. */
export const payingAs = (quote: { pay: BookingChangePayQuote }, way: 'card' | 'saved_card' = 'card'): BookingChangePayInput => changePaySentOf(quote.pay, way)

/** The payment a press answered for the browser to confirm. */
export function paymentOf(answer: Answer<{ payment: BookingChangePayment | null }>): BookingChangePayment {
  const { payment } = dataOf(answer)
  if (!payment) throw new Error('The press answered no payment.')
  return payment
}
