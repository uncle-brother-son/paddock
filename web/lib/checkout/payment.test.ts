import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  ALL_SECTIONS_BAG,
  ALL_SECTIONS_QUOTE,
  allSectionsAnswer,
  MAX_PUBLIC_BAG,
  MAX_PUBLIC_QUOTE,
  maxPublicAnswer,
  MEMBER_SESSION_BAG,
  MEMBER_SESSION_QUOTE,
  memberSessionAnswer,
  MERCH_BAG,
  MERCH_QUOTE,
  merchAnswer,
  WITH_MEMBERSHIP_BAG,
  WITH_MEMBERSHIP_QUOTE,
  withMembershipAnswer,
} from '@/components/checkout/sample-checkout'
import { fakeOrders, placed, refusedWith, settled, type FakeAnswer } from '@/components/checkout/sample-payment'
import { websiteOrderOutputSchema, websiteOrderRefusalReasonSchema, type GuestOrderInput, type WebsiteOrderRefusalReason } from '@/contracts/website-order'
import { confirmationAddress as bookNowLanding } from '@/lib/book/book-now'
import { confirmationAddress } from '@/lib/routes/checkout'
import { SETTLE_WORDS, WEBSITE_WORDS, websiteWords } from '@/server/rules/orders/website-words'

import { ATTEMPT_STORAGE_KEY, isAttempt, keepAttempt, readAttempt, WAIT_STORAGE_KEY, type AttemptStorage } from './attempt'
import { fontSourceFor } from './field-look'
import { checkoutInput, NO_FIELDS, type CheckoutFields } from './form'
import { checkoutPress, orderBody, readRefusal, SETTLE_EVERY_MS, SETTLE_FOR_MS, STILL_WORKING_TRIES, UNCONFIRMED_WAIT_MS, type PaymentAsked, type PlaceOrderRequest, type PressResult } from './place-order'
import { pagePath, shownFor, type Kept } from './refusals'
import { applePayOf, outcomeOf, styleOf, takeAway } from './stripe'
import { EARLY_TOKEN_FOR_MS, tokenAhead } from './turnstile'
import { penceOf, recurringFor, walletFor, wayToPay } from './wallet'
import { CHECKOUT_COPY as COPY, PAYMENT_WORDS as WORDS } from './words'

// W90b: payment on the checkout page. The press (its key, Turnstile's token, the order routes), settle and its polling,
// the attempt kept in the tab, what the page does with each refusal, and the bag emptied only when an order is paid.
// Stripe and the Worker's routes are faked (components/checkout/sample-payment.ts); the press under test is the real one.

const WEB = path.resolve(__dirname, '../..')

const BODY: GuestOrderInput = { bookings: [], events: [], products: [], giftCards: [], agreed: { terms: true }, confirmed: { amountDue: '45.00', toPay: '45.00' }, payWith: 'card', saveCard: false, contact: { email: 'sam@example.com' } }
const OTHER_BODY: GuestOrderInput = { ...BODY, confirmed: { amountDue: '50.00', toPay: '50.00' } }

const TOKEN = 'guest-link-token-0123456789abcdefghijklmnopqrstuvwxyz'
const AWAITING = placed({ orderId: 'order-1', status: 'pending_payment', token: TOKEN, payment: { kind: 'payment', clientSecret: 'pi_1_secret_1', amount: '45.00', savedCard: false } })
const PAID_AT_ONCE = placed({ orderId: 'order-1', status: 'paid', token: TOKEN })
const REFUSED = refusedWith(409, { reason: 'line_unavailable', message: 'This session is now full.', line: { kind: 'booking', index: 0, lineId: 'line-session' } })
const SWITCHED_OFF = refusedWith(501, { reason: 'switched_off', message: WEBSITE_WORDS.switched_off })
const STILL_WORKING = refusedWith(409, { reason: 'still_working', message: WEBSITE_WORDS.still_working })

/** The real press on faked routes, with keys that count up and a bag that only notes when it is emptied. */
function rig(script: { order?: readonly FakeAnswer[]; settle?: readonly FakeAnswer[] }, kept?: Map<string, string>) {
  const orders = fakeOrders(script, kept)
  const emptied = vi.fn()
  let keys = 0
  const press = checkoutPress({ ...orders, newKey: () => `press-key-${String(++keys).padStart(8, '0')}`, emptyBag: emptied })
  const ordersSent = () => orders.sent.filter((request) => !request.address.endsWith('/settle'))
  const settlesSent = () => orders.sent.filter((request) => request.address.endsWith('/settle'))
  const keysSent = () => ordersSent().map((request) => request.headers['idempotency-key'])
  return { orders, emptied, press, ordersSent, settlesSent, keysSent }
}

type Asks = { turnstileToken: ReturnType<typeof vi.fn<() => Promise<string | null>>>; confirm: ReturnType<typeof vi.fn<(payment: PaymentAsked) => Promise<{ cardWords: string | null }>>> }

/** What the page hands the press: the body, a Turnstile token for each ask, nobody signed in, and Stripe saying nothing. */
function request(over: Partial<PlaceOrderRequest> = {}): PlaceOrderRequest & Asks {
  let tokens = 0
  const turnstileToken = vi.fn(async (): Promise<string | null> => `turnstile-${++tokens}`)
  const confirm = vi.fn(async (): Promise<{ cardWords: string | null }> => ({ cardWords: null }))
  return { signedIn: false, body: BODY, turnstileToken, loginToken: async () => null, confirm, ...over } as PlaceOrderRequest & Asks
}

afterEach(() => vi.restoreAllMocks())

describe('the press key: one a press, kept after no answer, new after any answer or refusal, new when the body changes', () => {
  it('sends the press to the guest route with its key and a fresh Turnstile token, and the body as given', async () => {
    const { press, ordersSent } = rig({ order: [PAID_AT_ONCE] })
    const asked = request()
    await press.placeOrder(asked)
    const [sent] = ordersSent()
    expect(sent?.address).toBe('/api/v1/shop/orders')
    expect(sent?.headers).toEqual({ 'content-type': 'application/json', 'idempotency-key': 'press-key-00000001', 'turnstile-token': 'turnstile-1' })
    expect(sent?.headers['idempotency-key']).toMatch(/^[A-Za-z0-9_-]{16,128}$/)
    expect(JSON.parse(sent?.body ?? '')).toEqual(BODY)
    expect(asked.turnstileToken).toHaveBeenCalledTimes(1)
  })

  it('signed in: the customer route, with the login’s token; with no login nothing is sent', async () => {
    const { press, ordersSent } = rig({ order: [PAID_AT_ONCE] })
    await press.placeOrder(request({ signedIn: true, loginToken: async () => 'login-1' }))
    expect(ordersSent()[0]?.address).toBe('/api/v1/customer/orders')
    expect(ordersSent()[0]?.headers.authorization).toBe('Bearer login-1')
    const ended = rig({ order: [PAID_AT_ONCE] })
    expect(await ended.press.placeOrder(request({ signedIn: true, loginToken: async () => null }))).toMatchObject({ kind: 'refused', refusal: { reason: null, message: WORDS.signInAgain } })
    expect(ended.orders.sent).toHaveLength(0)
  })

  it('no answer keeps the key: the same press goes again under it, with a fresh token, and gets the stored answer', async () => {
    const { press, keysSent, ordersSent, emptied } = rig({ order: ['no answer', PAID_AT_ONCE] })
    expect(await press.placeOrder(request())).toEqual({ kind: 'no_answer' })
    expect(emptied).not.toHaveBeenCalled()
    const again = request()
    expect(await press.placeOrder(again)).toEqual({ kind: 'paid', orderId: 'order-1', token: TOKEN })
    expect(keysSent()).toEqual(['press-key-00000001', 'press-key-00000001'])
    // A token is spent once: the press sent again has one of its own.
    expect(again.turnstileToken).toHaveBeenCalledTimes(1)
    expect(ordersSent().map((sent) => sent.body)).toEqual([JSON.stringify(BODY), JSON.stringify(BODY)])
  })

  it('an answer that isn’t the Worker’s (a gateway’s page, a fault with no words) is no answer: the key is kept', async () => {
    const { press, keysSent } = rig({ order: [{ status: 502, body: 'Bad gateway' }, { status: 200, body: { nothing: 'of ours' } }, PAID_AT_ONCE] })
    expect(await press.placeOrder(request())).toEqual({ kind: 'no_answer' })
    expect(await press.placeOrder(request())).toEqual({ kind: 'no_answer' })
    expect((await press.placeOrder(request())).kind).toBe('paid')
    expect(new Set(keysSent()).size).toBe(1)
  })

  it('a refusal renews the key: it is stored under its key, so the same key would only replay it', async () => {
    const { press, keysSent } = rig({ order: [REFUSED, SWITCHED_OFF, PAID_AT_ONCE] })
    expect(await press.placeOrder(request())).toMatchObject({ kind: 'refused', refusal: { reason: 'line_unavailable' } })
    // A gate's refusal too (switched off, too many tries, the security check): a new key, and a new token with it.
    expect(await press.placeOrder(request())).toMatchObject({ kind: 'refused', refusal: { reason: 'switched_off' } })
    expect((await press.placeOrder(request())).kind).toBe('paid')
    expect(keysSent()).toEqual(['press-key-00000001', 'press-key-00000002', 'press-key-00000003'])
  })

  it('an answer renews the key: the next press is a new order', async () => {
    const { press, keysSent } = rig({ order: [AWAITING], settle: [settled('not_paid', SETTLE_WORDS.not_paid)] })
    expect((await press.placeOrder(request())).kind).toBe('not_paid')
    expect((await press.placeOrder(request())).kind).toBe('not_paid')
    expect(keysSent()).toEqual(['press-key-00000001', 'press-key-00000002'])
  })

  it('a changed body is a new key, even after no answer (the same key with another body would be refused)', async () => {
    const { press, keysSent } = rig({ order: ['no answer', PAID_AT_ONCE] })
    await press.placeOrder(request())
    await press.placeOrder(request({ body: OTHER_BODY }))
    expect(keysSent()).toEqual(['press-key-00000001', 'press-key-00000002'])
  })

  it('"still working" is not an answer: the same key goes again every 2 seconds, then the Worker’s words, the key still kept', async () => {
    const quick = rig({ order: [STILL_WORKING, STILL_WORKING, PAID_AT_ONCE] })
    expect((await quick.press.placeOrder(request())).kind).toBe('paid')
    expect(quick.keysSent()).toEqual(['press-key-00000001', 'press-key-00000001', 'press-key-00000001'])

    const slow = rig({ order: [STILL_WORKING] })
    const started = slow.orders.now?.() ?? 0
    expect(await slow.press.placeOrder(request())).toMatchObject({ kind: 'refused', refusal: { reason: 'still_working', message: WEBSITE_WORDS.still_working } })
    expect(slow.keysSent()).toHaveLength(1 + STILL_WORKING_TRIES)
    expect((slow.orders.now?.() ?? 0) - started).toBe(STILL_WORKING_TRIES * SETTLE_EVERY_MS)
    await slow.press.placeOrder(request())
    expect(new Set(slow.keysSent())).toEqual(new Set(['press-key-00000001']))
  })

  it('with no Turnstile token a new press isn’t sent; one sent again goes anyway (a key the Worker has seen needs none)', async () => {
    const { press, ordersSent } = rig({ order: ['no answer', PAID_AT_ONCE] })
    expect(await press.placeOrder(request({ turnstileToken: async () => null }))).toMatchObject({ kind: 'refused', refusal: { reason: null, message: WORDS.securityCheck } })
    expect(ordersSent()).toHaveLength(0)
    await press.placeOrder(request())
    expect((await press.placeOrder(request({ turnstileToken: async () => null }))).kind).toBe('paid')
    expect(ordersSent()[1]?.headers).not.toHaveProperty('turnstile-token')
  })

  it('one press at a time: a second while the first is running sends nothing', async () => {
    let release: (answer: Response) => void = () => {}
    const fetched = vi.fn(() => new Promise<Response>((done) => (release = done)))
    const press = checkoutPress({ ...fakeOrders({}), fetch: fetched, emptyBag: () => {} })
    const first = press.placeOrder(request())
    await vi.waitFor(() => expect(fetched).toHaveBeenCalledTimes(1))
    expect(await press.placeOrder(request())).toEqual({ kind: 'busy' })
    release(new Response(JSON.stringify((PAID_AT_ONCE as { body: unknown }).body), { status: 200 }))
    expect((await first).kind).toBe('paid')
    expect(fetched).toHaveBeenCalledTimes(1)
  })
})

describe('paying: Stripe confirms in the browser, then the Worker says how it ended', () => {
  it('"paid" with nothing to pay goes straight to the confirmation: no Stripe, no settle', async () => {
    const { press, settlesSent } = rig({ order: [PAID_AT_ONCE] })
    const asked = request()
    expect(await press.placeOrder(asked)).toEqual({ kind: 'paid', orderId: 'order-1', token: TOKEN })
    expect(asked.confirm).not.toHaveBeenCalled()
    expect(settlesSent()).toHaveLength(0)
  })

  it('"pending_payment": Stripe is given what the order answered, and settle is asked only once Stripe has answered', async () => {
    const { press, orders } = rig({ order: [AWAITING], settle: [settled('paid')] })
    const steps: string[] = []
    const asked = request({
      confirm: vi.fn(async (payment: PaymentAsked) => {
        steps.push(`confirm with ${orders.sent.length} sent`)
        expect(payment).toEqual({ kind: 'payment', clientSecret: 'pi_1_secret_1', savedCard: false })
        return { cardWords: null }
      }),
    })
    expect(await press.placeOrder(asked)).toEqual({ kind: 'paid', orderId: 'order-1', token: TOKEN })
    // Only the order had been sent when Stripe was asked: settle came after.
    expect(steps).toEqual(['confirm with 1 sent'])
    expect(orders.sent.map((sent) => sent.address)).toEqual(['/api/v1/shop/orders', '/api/v1/shop/orders/order-1/settle'])
  })

  it('a card-save (a membership with nothing to pay today) and the saved card are handed to Stripe as the order says', async () => {
    const setup = rig({ order: [placed({ orderId: 'order-1', status: 'pending_payment', payment: { kind: 'setup', clientSecret: 'seti_1_secret_1', amount: '0.00', savedCard: true } })], settle: [settled('paid')] })
    const asked = request({ signedIn: true, loginToken: async () => 'login-1' })
    await setup.press.placeOrder(asked)
    expect(asked.confirm).toHaveBeenCalledWith({ kind: 'setup', clientSecret: 'seti_1_secret_1', savedCard: true })
    // Signed in: their login is who, and no token goes anywhere.
    expect(setup.settlesSent()[0]).toMatchObject({ address: '/api/v1/customer/orders/order-1/settle', body: '{}', headers: { authorization: 'Bearer login-1' } })
  })

  it('Stripe says no: settle is still asked, and its words and the card’s own come back; nothing is held', async () => {
    const { press, settlesSent, orders } = rig({ order: [AWAITING], settle: [settled('not_paid', SETTLE_WORDS.not_paid)] })
    const result = await press.placeOrder(request({ confirm: async () => ({ cardWords: 'Your card was declined.' }) }))
    expect(result).toEqual({ kind: 'not_paid', message: SETTLE_WORDS.not_paid, cardWords: 'Your card was declined.' })
    expect(settlesSent()).toHaveLength(1)
    expect(orders.kept.size).toBe(0)
  })

  it('Stripe.js failing outright is still settled (the Worker reads Stripe itself)', async () => {
    const { press, settlesSent } = rig({ order: [AWAITING], settle: [settled('not_paid', SETTLE_WORDS.card_not_confirmed)] })
    const result = await press.placeOrder(
      request({
        confirm: async () => {
          throw new Error('Stripe.js fell over')
        },
      })
    )
    expect(result).toEqual({ kind: 'not_paid', message: SETTLE_WORDS.card_not_confirmed, cardWords: null })
    expect(settlesSent()).toHaveLength(1)
  })

  it('every way settle says "not paid" is shown in the Worker’s own words', async () => {
    for (const words of [SETTLE_WORDS.not_paid, SETTLE_WORDS.refunding, SETTLE_WORDS.membership_refunded, SETTLE_WORDS.membership_not_set_up, SETTLE_WORDS.card_not_confirmed, ORDER_NOT_COMPLETED]) {
      const { press } = rig({ order: [AWAITING], settle: [settled('not_paid', words)] })
      expect(await press.placeOrder(request()), words).toMatchObject({ kind: 'not_paid', message: words })
    }
    // With no words from the Worker, Figma's own.
    const bare = rig({ order: [AWAITING], settle: [settled('not_paid')] })
    expect(await bare.press.placeOrder(request())).toMatchObject({ kind: 'not_paid', message: COPY.paymentNotConfirmed })
  })

  it('a stored answer sent again with its client secret taken out (after 15 minutes) is settled, not paid', async () => {
    const pruned = placed({ orderId: 'order-1', status: 'pending_payment', token: TOKEN, payment: { kind: 'payment', amount: '45.00', savedCard: false } })
    const { press, settlesSent } = rig({ order: ['no answer', pruned], settle: [settled('not_paid', SETTLE_WORDS.not_paid)] })
    await press.placeOrder(request())
    const asked = request()
    expect((await press.placeOrder(asked)).kind).toBe('not_paid')
    expect(asked.confirm).not.toHaveBeenCalled()
    expect(settlesSent()).toHaveLength(1)
  })

  it('reads the order’s answer as the contract gives it, and lets a field it doesn’t know by (a page left open over a deploy)', async () => {
    const answer = { orderId: 'order-1', orderNumber: 'PAD-10046', status: 'pending_payment' as const, token: TOKEN, payment: { kind: 'payment' as const, paymentIntentId: 'pi_1', clientSecret: 'pi_1_secret_1', amount: '45.00', savedCard: false } }
    expect(websiteOrderOutputSchema.safeParse(answer).success).toBe(true)
    const newer = { status: 200, body: { ok: true, data: { ...answer, somethingNew: true, payment: { ...answer.payment, alsoNew: 1 } } } }
    for (const body of [{ status: 200, body: { ok: true, data: answer } }, newer]) {
      const { press } = rig({ order: [body], settle: [settled('paid')] })
      const asked = request()
      expect(await press.placeOrder(asked)).toEqual({ kind: 'paid', orderId: 'order-1', token: TOKEN })
      expect(asked.confirm).toHaveBeenCalledWith({ kind: 'payment', clientSecret: 'pi_1_secret_1', savedCard: false })
    }
  })

  it('an answer it can’t read is never taken for paid: the page can’t tell, and says so', async () => {
    const { press, emptied, keysSent } = rig({ order: [{ status: 200, body: { ok: true, data: { status: 'paid' } } }, PAID_AT_ONCE] })
    expect(await press.placeOrder(request())).toMatchObject({ kind: 'refused', refusal: { reason: null, message: WORDS.unclear } })
    expect(emptied).not.toHaveBeenCalled()
    await press.placeOrder(request())
    expect(new Set(keysSent()).size).toBe(2)
  })
})

/** The order read's words for an order that wasn't completed (server/rules/orders/website-words.ts), which settle never gives: any words pass through. */
const ORDER_NOT_COMPLETED = "This order wasn't completed and nothing was charged."

describe('settle’s polling (W89a plan L21): asked at once, then every 2 seconds for up to 30', () => {
  it('the figures are the plan’s: every 2 seconds for 30; a press still worked on 5 more times; 15 minutes after "payment_unconfirmed"', () => {
    expect([SETTLE_EVERY_MS, SETTLE_FOR_MS, STILL_WORKING_TRIES, UNCONFIRMED_WAIT_MS]).toEqual([2_000, 30_000, 5, 900_000])
  })

  it('still pending: sixteen asks over 30 seconds, then the Worker’s words; the attempt and the bag are kept', async () => {
    const { press, settlesSent, orders, emptied } = rig({ order: [AWAITING], settle: [settled('pending', SETTLE_WORDS.pending)] })
    const started = orders.now?.() ?? 0
    expect(await press.placeOrder(request())).toEqual({ kind: 'pending', orderId: 'order-1', token: TOKEN, message: SETTLE_WORDS.pending })
    expect(settlesSent()).toHaveLength(16)
    expect((orders.now?.() ?? 0) - started).toBe(30_000)
    expect(readAttempt(orders.storage?.())).toEqual({ orderId: 'order-1', key: 'press-key-00000001', token: TOKEN })
    expect(emptied).not.toHaveBeenCalled()
  })

  it('paid on a later ask: the asking stops there', async () => {
    const { press, settlesSent, orders } = rig({ order: [AWAITING], settle: [settled('pending', SETTLE_WORDS.pending), settled('pending', SETTLE_WORDS.pending), settled('paid')] })
    const started = orders.now?.() ?? 0
    expect((await press.placeOrder(request())).kind).toBe('paid')
    expect(settlesSent()).toHaveLength(3)
    expect((orders.now?.() ?? 0) - started).toBe(2 * SETTLE_EVERY_MS)
  })

  it('no answer from settle is asked again like "pending"; with never a word from the Worker, the page’s own', async () => {
    const lost = rig({ order: [AWAITING], settle: ['no answer', { status: 500, body: { ok: false, error: { code: 'INTERNAL', message: 'x' } } }, settled('paid')] })
    expect((await lost.press.placeOrder(request())).kind).toBe('paid')
    expect(lost.settlesSent()).toHaveLength(3)

    const silent = rig({ order: [AWAITING], settle: ['no answer'] })
    expect(await silent.press.placeOrder(request())).toEqual({ kind: 'pending', orderId: 'order-1', token: TOKEN, message: WORDS.stillConfirming })
    expect(WORDS.stillConfirming.replace(/’/g, "'")).toBe(SETTLE_WORDS.pending)
    expect(silent.orders.kept.has(ATTEMPT_STORAGE_KEY)).toBe(true)
  })

  it('an order that isn’t this page’s to settle is let go; a login that has ended keeps it for when they are back', async () => {
    const notOurs = rig({ order: [AWAITING], settle: [{ status: 404, body: { ok: false, error: { code: 'NOT_FOUND', message: SETTLE_WORDS.not_found } } }] })
    expect(await notOurs.press.placeOrder(request())).toMatchObject({ kind: 'refused', refusal: { reason: null, message: WORDS.unclear } })
    expect(notOurs.orders.kept.size).toBe(0)

    const ended = rig({ order: [placed({ orderId: 'order-1', status: 'pending_payment', payment: { kind: 'payment', clientSecret: 's', amount: '45.00', savedCard: true } })], settle: [{ status: 401, body: { ok: false, error: { code: 'UNAUTHORISED', message: 'x' } } }] })
    expect(await ended.press.placeOrder(request({ signedIn: true, loginToken: async () => 'login-1' }))).toMatchObject({ kind: 'refused', refusal: { message: WORDS.signInAgain } })
    expect(ended.orders.kept.has(ATTEMPT_STORAGE_KEY)).toBe(true)
  })
})

describe('the page’s own attempt, kept in the tab (W89a plan 3.5)', () => {
  const stored = (attempt: { orderId: string; key: string; token: string | null }) => new Map([[ATTEMPT_STORAGE_KEY, JSON.stringify(attempt)]])
  const GUESTS = { orderId: 'order-9', key: 'press-key-of-last-visit', token: TOKEN }

  it('is kept from the moment the order is placed (its id, its press key, a guest’s token), before Stripe is asked', async () => {
    const { press, orders } = rig({ order: [AWAITING], settle: [settled('paid')] })
    let keptWhileConfirming: unknown = null
    await press.placeOrder(
      request({
        confirm: async () => {
          keptWhileConfirming = readAttempt(orders.storage?.())
          return { cardWords: null }
        },
      })
    )
    expect(keptWhileConfirming).toEqual({ orderId: 'order-1', key: 'press-key-00000001', token: TOKEN })
    // Paid: let go.
    expect(orders.kept.size).toBe(0)
  })

  it('on the next visit it is settled first: paid empties the bag and is that order’s confirmation', async () => {
    const { press, orders, emptied, settlesSent } = rig({ settle: [settled('paid')] }, stored(GUESTS))
    expect(press.held()).toBe(true)
    expect(await press.settleAttempt(async () => null)).toEqual({ kind: 'paid', orderId: 'order-9', token: TOKEN })
    expect(settlesSent()[0]).toMatchObject({ address: '/api/v1/shop/orders/order-9/settle', body: JSON.stringify({ token: TOKEN }) })
    expect(emptied).toHaveBeenCalledTimes(1)
    expect(orders.kept.size).toBe(0)
    expect(press.held()).toBe(false)
  })

  it('not paid: nothing is held, the bag is kept, and the words are the Worker’s', async () => {
    const { press, orders, emptied } = rig({ settle: [settled('not_paid', SETTLE_WORDS.not_paid)] }, stored(GUESTS))
    expect(await press.settleAttempt(async () => null)).toEqual({ kind: 'not_paid', message: SETTLE_WORDS.not_paid, cardWords: null })
    expect(emptied).not.toHaveBeenCalled()
    expect(orders.kept.size).toBe(0)
  })

  it('with none kept there is nothing to settle, and nothing is asked', async () => {
    const { press, orders } = rig({})
    expect(press.held()).toBe(false)
    expect(await press.settleAttempt(async () => null)).toEqual({ kind: 'none' })
    expect(orders.sent).toHaveLength(0)
  })

  it('a press never goes while one is unsettled: paid is that order (no new one is sent); not paid, the new press goes on', async () => {
    const paid = rig({ order: [PAID_AT_ONCE], settle: [settled('paid')] }, stored(GUESTS))
    expect(await paid.press.placeOrder(request())).toEqual({ kind: 'paid', orderId: 'order-9', token: TOKEN })
    expect(paid.ordersSent()).toHaveLength(0)

    const undone = rig({ order: [PAID_AT_ONCE], settle: [settled('not_paid', SETTLE_WORDS.not_paid)] }, stored(GUESTS))
    expect(await undone.press.placeOrder(request())).toEqual({ kind: 'paid', orderId: 'order-1', token: TOKEN })
    expect(undone.orders.sent.map((sent) => sent.address)).toEqual(['/api/v1/shop/orders/order-9/settle', '/api/v1/shop/orders'])

    const pending = rig({ order: [PAID_AT_ONCE], settle: [settled('pending', SETTLE_WORDS.pending)] }, stored(GUESTS))
    expect((await pending.press.placeOrder(request())).kind).toBe('pending')
    expect(pending.ordersSent()).toHaveLength(0)
  })

  it('a signed-in customer’s is settled with their login; with nobody signed in it is let go (the Worker settles it)', async () => {
    const theirs = { orderId: 'order-9', key: 'press-key-of-last-visit', token: null }
    const signedIn = rig({ settle: [settled('paid')] }, stored(theirs))
    expect((await signedIn.press.settleAttempt(async () => 'login-1')).kind).toBe('paid')
    expect(signedIn.settlesSent()[0]).toMatchObject({ address: '/api/v1/customer/orders/order-9/settle', headers: { authorization: 'Bearer login-1' } })

    const signedOut = rig({ settle: [settled('paid')] }, stored(theirs))
    expect(await signedOut.press.settleAttempt(async () => null)).toEqual({ kind: 'none' })
    expect(signedOut.orders.sent).toHaveLength(0)
    expect(signedOut.orders.kept.size).toBe(0)
    expect(signedOut.emptied).not.toHaveBeenCalled()
  })

  it('anything else kept under its name (an older shape, a hand-edited one) is no attempt', () => {
    for (const kept of ['not json', '{}', '{"orderId":"","key":"k","token":null}', '{"orderId":"o","key":"k"}', '{"orderId":"o","key":"k","token":5}', 'null', '[]']) {
      const storage: AttemptStorage = { getItem: () => kept, setItem: () => {}, removeItem: () => {} }
      expect(readAttempt(storage), kept).toBeNull()
    }
    expect(isAttempt({ orderId: 'o', key: 'k', token: null })).toBe(true)
  })

  it('storage the browser refuses never stops a payment: the attempt is this page’s only', async () => {
    const refuses: AttemptStorage = {
      getItem: () => {
        throw new Error('refused')
      },
      setItem: () => {
        throw new Error('refused')
      },
      removeItem: () => {
        throw new Error('refused')
      },
    }
    expect(() => keepAttempt({ orderId: 'o', key: 'k', token: null }, refuses)).not.toThrow()
    const orders = fakeOrders({ order: [AWAITING], settle: [settled('paid')] })
    const press = checkoutPress({ ...orders, storage: () => refuses, emptyBag: () => {} })
    expect((await press.placeOrder(request())).kind).toBe('paid')
  })
})

describe('the bag is emptied when an order is paid, and only then', () => {
  const outcomes: [string, { order?: readonly FakeAnswer[]; settle?: readonly FakeAnswer[] }, PressResult['kind'], number][] = [
    ['paid with nothing to pay', { order: [PAID_AT_ONCE] }, 'paid', 1],
    ['paid by card', { order: [AWAITING], settle: [settled('paid')] }, 'paid', 1],
    ['still being confirmed', { order: [AWAITING], settle: [settled('pending', SETTLE_WORDS.pending)] }, 'pending', 0],
    ['not paid', { order: [AWAITING], settle: [settled('not_paid', SETTLE_WORDS.not_paid)] }, 'not_paid', 0],
    ['refused', { order: [REFUSED] }, 'refused', 0],
    ['no answer', { order: ['no answer'] }, 'no_answer', 0],
    ['placed, settle never answering', { order: [AWAITING], settle: ['no answer'] }, 'pending', 0],
  ]
  it.each(outcomes)('%s', async (_name, script, kind, times) => {
    const { press, emptied } = rig(script)
    expect((await press.placeOrder(request())).kind).toBe(kind)
    expect(emptied).toHaveBeenCalledTimes(times)
  })
})

describe('"payment_unconfirmed": nothing can be charged, and Pay isn’t sent again for 15 minutes (W89c2)', () => {
  const UNCONFIRMED = refusedWith(502, { reason: 'payment_unconfirmed', message: WEBSITE_WORDS.payment_unconfirmed, orderId: 'order-1' })

  it('shows the Worker’s words, and for 15 minutes shows them again without asking; then Pay goes again', async () => {
    const { press, orders, ordersSent } = rig({ order: [UNCONFIRMED, PAID_AT_ONCE] })
    const refused = { kind: 'refused', refusal: { reason: 'payment_unconfirmed', message: WEBSITE_WORDS.payment_unconfirmed } }
    expect(await press.placeOrder(request())).toMatchObject(refused)
    expect(press.waiting()).toBe(WEBSITE_WORDS.payment_unconfirmed)
    expect(press.held()).toBe(true)
    // No attempt is kept: there is nothing the page could pay or settle.
    expect(orders.kept.has(ATTEMPT_STORAGE_KEY)).toBe(false)
    expect(await press.placeOrder(request())).toMatchObject(refused)
    expect(ordersSent()).toHaveLength(1)

    await orders.wait?.(UNCONFIRMED_WAIT_MS - 1)
    expect(press.waiting()).not.toBeNull()
    await orders.wait?.(1)
    expect(press.waiting()).toBeNull()
    expect(orders.kept.has(WAIT_STORAGE_KEY)).toBe(false)
    expect((await press.placeOrder(request())).kind).toBe('paid')
    expect(ordersSent()).toHaveLength(2)
  })

  it('is kept in the tab, so a reload waits too', async () => {
    const first = rig({ order: [UNCONFIRMED] })
    await first.press.placeOrder(request())
    const reloaded = rig({ order: [PAID_AT_ONCE] }, new Map(first.orders.kept))
    expect(reloaded.press.waiting()).toBe(WEBSITE_WORDS.payment_unconfirmed)
  })
})

const KEPT: Kept = { bookings: [1, 3], events: [0], products: [2], giftCards: [] }

/**
 * What the page does with each reason the Worker refuses an order for (contracts/website-order.ts). A reason added to
 * the contract fails here until the page says where its words go.
 */
const WHERE: Record<WebsiteOrderRefusalReason, 'above Pay' | 'under its fields' | 'under its ticks' | 'above Pay and under the codes' | 'total changed' | 'in Contact'> = {
  switched_off: 'above Pay',
  not_built: 'above Pay',
  too_many_tries: 'above Pay',
  security_check: 'above Pay',
  email_needs_code: 'in Contact',
  details_needed: 'under its fields',
  terms_needed: 'under its ticks',
  line_unavailable: 'above Pay',
  code_problem: 'above Pay and under the codes',
  order_still_processing: 'above Pay',
  total_changed: 'total changed',
  waiver_unavailable: 'above Pay',
  payment_not_started: 'above Pay',
  payment_unconfirmed: 'above Pay',
  not_saved: 'above Pay',
  cannot_buy: 'above Pay',
  still_working: 'above Pay',
  key_stuck: 'above Pay',
  refresh_needed: 'above Pay',
  checkout_needed: 'above Pay',
}

/** The refusal as the Worker sends it for a reason: its own words (website-words.ts), and what it is about. */
function refusalOf(reason: WebsiteOrderRefusalReason) {
  const message = websiteWords(reason, 4800)
  const about: Record<string, unknown> =
    reason === 'details_needed'
      ? { fields: [{ path: 'bookings.1.guests.0.email', reason: 'required', message: 'Enter an email address.' }, { path: 'contact.phone', reason: 'invalid', message: 'Enter a shorter mobile number.' }] }
      : reason === 'terms_needed'
        ? { ticks: ['terms', 'membership'] }
        : reason === 'code_problem'
          ? { codes: [{ code: 'WELCOME10', reason: 'expired', message: 'This code has expired.' }] }
          : reason === 'total_changed'
            ? { amountDue: '48.00', toPay: '36.00' }
            : reason === 'line_unavailable'
              ? { line: { kind: 'booking', index: 1, lineId: 'line-b' } }
              : {}
  const sent = refusedWith(409, { reason, message, ...about })
  return { message, refusal: readRefusal(409, (sent as { body: unknown }).body) }
}

describe('words for every refusal reason: the Worker’s own for a reason the page knows, the page’s for anything else', () => {
  it('knows every reason in the contract, and no other', () => {
    expect(Object.keys(WHERE).sort()).toEqual([...websiteOrderRefusalReasonSchema.options].sort())
    expect(Object.keys(WEBSITE_WORDS).sort()).toEqual(Object.keys(WHERE).sort())
  })

  it.each(websiteOrderRefusalReasonSchema.options)('%s: the Worker’s words, where they belong', (reason) => {
    const { message, refusal } = refusalOf(reason)
    expect(refusal).toMatchObject({ reason, message })
    const shown = shownFor(refusal, KEPT)
    const where = WHERE[reason]
    if (where === 'above Pay') expect(shown).toMatchObject({ notice: { type: 'words', message }, fields: [], codes: [], sendCode: false })
    if (where === 'under its fields') {
      // The fields named, by the page's own places (the order sent only the kept lines), and they are the notice.
      expect(shown.fields).toEqual([
        { path: 'bookings.3.guests.0.email', reason: 'required', message: 'Enter an email address.' },
        { path: 'contact.phone', reason: 'invalid', message: 'Enter a shorter mobile number.' },
      ])
      expect(shown.notice).toBeNull()
    }
    if (where === 'under its ticks') {
      expect(shown.fields).toEqual([
        { path: 'agreed.terms', reason: 'not_confirmed', message },
        { path: 'agreed.membership', reason: 'not_confirmed', message },
      ])
      expect(shown.notice).toBeNull()
    }
    if (where === 'above Pay and under the codes') expect(shown).toMatchObject({ notice: { type: 'words', message }, codes: [{ code: 'WELCOME10', message: 'This code has expired.' }] })
    // Figma's own notice, with what the card pays now (the order summary's TOTAL), not the amount before store credit.
    if (where === 'total changed') expect(shown.notice).toEqual({ type: 'total changed', total: '36.00' })
    // WQ140: the code is sent, and Contact asks for it with these same words (not twice on the page).
    if (where === 'in Contact') {
      expect(shown).toMatchObject({ notice: null, sendCode: true })
      expect(COPY.emailOnFile).toBe(message)
    }
  })

  it('asks the quote again after the refusals that mean the page is out of date', () => {
    const again = websiteOrderRefusalReasonSchema.options.filter((reason) => shownFor(refusalOf(reason).refusal, KEPT).requote)
    expect(again.sort()).toEqual(['code_problem', 'details_needed', 'line_unavailable', 'refresh_needed', 'terms_needed', 'total_changed'])
  })

  it('a refusal that names nothing is its words above Pay (the route layer’s "details needed", a tick list left out)', () => {
    const bare = (reason: WebsiteOrderRefusalReason) => readRefusal(400, { ok: false, error: { code: 'VALIDATION', message: 'm', details: { reason, message: 'Please check your details and try again.' } } })
    expect(shownFor(bare('details_needed'), KEPT).notice).toEqual({ type: 'words', message: 'Please check your details and try again.' })
    expect(shownFor(bare('terms_needed'), KEPT).notice).toEqual({ type: 'words', message: 'Please check your details and try again.' })
    // "total changed" with no figure falls back to the Worker's sentence; with only the amount due, that.
    expect(shownFor(bare('total_changed'), KEPT).notice).toEqual({ type: 'words', message: 'Please check your details and try again.' })
    expect(shownFor({ ...bare('total_changed'), amountDue: '48.00' }, KEPT).notice).toEqual({ type: 'total changed', total: '48.00' })
  })

  it('a reason it doesn’t know, or no reason at all, is never shown in someone else’s words', () => {
    const staff = 'This press started more than 5 minutes ago and never finished: tell a manager.'
    expect(readRefusal(409, { ok: false, error: { code: 'CONFLICT', message: staff, details: { reason: 'a_new_reason', message: staff } } })).toMatchObject({ reason: null, message: WORDS.cannotPlace })
    expect(readRefusal(401, { ok: false, error: { code: 'UNAUTHORISED', message: staff } })).toMatchObject({ reason: null, message: WORDS.cannotPlace })
    // A fault the Worker answered (the order may have been placed): the page can't tell, and says so.
    expect(readRefusal(500, { ok: false, error: { code: 'INTERNAL', message: staff } })).toMatchObject({ reason: null, message: WORDS.unclear })
    expect(readRefusal(400, null)).toMatchObject({ reason: null, message: WORDS.cannotPlace })
  })

  it('a field’s place counts the lines as sent: each is turned back to the page’s own', () => {
    expect(pagePath('bookings.0.guests.1.email', KEPT)).toBe('bookings.1.guests.1.email')
    expect(pagePath('bookings.1.guestsOver18Confirmed', KEPT)).toBe('bookings.3.guestsOver18Confirmed')
    expect(pagePath('events.0.attendees.0.name', KEPT)).toBe('events.0.attendees.0.name')
    expect(pagePath('products.0', KEPT)).toBe('products.2')
    // A line the page never sent, and fields that aren't on a line, are as they came.
    expect(pagePath('bookings.5.guests', KEPT)).toBe('bookings.5.guests')
    expect(pagePath('delivery.address.postcode', KEPT)).toBe('delivery.address.postcode')
    expect(pagePath('buyer.dateOfBirth', KEPT)).toBe('buyer.dateOfBirth')
  })
})

describe('a guest’s token: never logged, never in an address, never in what the page shows', () => {
  it('goes only in settle’s body and the result the page turns into the confirmation’s address', async () => {
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => {}))
    const scripts: { order?: readonly FakeAnswer[]; settle?: readonly FakeAnswer[] }[] = [
      { order: [AWAITING], settle: [settled('paid')] },
      { order: [AWAITING], settle: [settled('not_paid', SETTLE_WORDS.not_paid)] },
      { order: [AWAITING], settle: [settled('pending', SETTLE_WORDS.pending)] },
      { order: [AWAITING], settle: ['no answer'] },
      { order: [AWAITING], settle: [{ status: 404, body: { ok: false, error: { code: 'NOT_FOUND', message: SETTLE_WORDS.not_found } } }] },
    ]
    for (const script of scripts) {
      const { press, orders } = rig(script)
      const result = await press.placeOrder(request())
      for (const sent of orders.sent) expect(sent.address).not.toContain(TOKEN)
      for (const sent of orders.sent) expect(JSON.stringify(sent.headers)).not.toContain(TOKEN)
      if (result.kind === 'not_paid' || result.kind === 'pending') expect(result.message).not.toContain(TOKEN)
      if (result.kind === 'refused') expect(JSON.stringify(result.refusal)).not.toContain(TOKEN)
      // A visit later, settling what was kept.
      await press.settleAttempt(async () => null)
    }
    for (const log of logs) expect(JSON.stringify(log.mock.calls)).not.toContain(TOKEN)
    for (const log of logs) expect(log).not.toHaveBeenCalled()
  })

  it('nothing in the checkout writes to the console at all', () => {
    const files = ['lib/checkout', 'components/modules/checkout', 'components/checkout'].flatMap((folder) =>
      readdirSync(path.join(WEB, folder))
        .filter((name) => /\.tsx?$/.test(name) && !/\.(test|stories)\.tsx?$/.test(name))
        .map((name) => `${folder}/${name}`)
    )
    expect(files).toContain('lib/checkout/place-order.ts')
    for (const file of files) expect(readFileSync(path.join(WEB, file), 'utf8'), file).not.toMatch(/console\.|sendBeacon|gtag\(|dataLayer/)
  })

  it('the confirmation’s address is one function: the checkout’s and Book now’s land the same way', () => {
    expect(confirmationAddress('order-1')).toBe('/checkout/confirmation/order-1')
    expect(confirmationAddress('order-1', 'a token/with?odd=signs')).toBe('/checkout/confirmation/order-1?token=a%20token%2Fwith%3Fodd%3Dsigns')
    expect(bookNowLanding).toBe(confirmationAddress)
  })
})

const fields = (over: Partial<CheckoutFields> = {}): CheckoutFields => ({ ...NO_FIELDS, ...over })

describe('the order’s body: what the way to pay sends', () => {
  const input = checkoutInput(MERCH_BAG, fields(), null)
  const args = { input, confirmed: { amountDue: '45.00', toPay: '45.00' }, keptBookings: [], keptEvents: [], keptProducts: [0], keptGiftCards: [] }

  it('"Save this card" is the typed card’s tick: a wallet or the saved card never sends it', () => {
    const ticked = fields({ email: 'sam@example.com', saveCard: true })
    expect(orderBody({ ...args, fields: ticked, signedIn: false, payWith: 'card' }).saveCard).toBe(true)
    for (const payWith of ['apple_pay', 'google_pay', 'saved_card'] as const) expect(orderBody({ ...args, fields: ticked, signedIn: true, payWith }).saveCard, payWith).toBe(false)
  })

  it('a wallet is a card to the Worker; only the saved card is sent as one', () => {
    expect(orderBody({ ...args, fields: fields(), signedIn: true, payWith: 'apple_pay' }).payWith).toBe('card')
    expect(orderBody({ ...args, fields: fields(), signedIn: true, payWith: 'saved_card' }).payWith).toBe('saved_card')
    expect(orderBody({ ...args, fields: fields(), signedIn: false, payWith: 'google_pay' }).payWith).toBe('card')
  })
})

describe('the wallet’s sheet: the Worker’s own figure, digit for digit', () => {
  it('writes money text in pence with no arithmetic, and reads nothing else', () => {
    expect(penceOf('36.50')).toBe(3650)
    expect(penceOf('0.00')).toBe(0)
    expect(penceOf('0.30')).toBe(30)
    expect(penceOf('1308.00')).toBe(130800)
    // 19.99 is a figure floating point gets wrong when multiplied: here it is its digits.
    expect(penceOf('19.99')).toBe(1999)
    for (const odd of ['36.5', '36', '', '£36.50', '36.500', '-1.00', '1e3', ' 36.50']) expect(penceOf(odd), odd).toBeNull()
  })

  it('is a payment of what the card pays, or (a membership with nothing to pay today) only saves the card', () => {
    const terms = { today: '45.00', recurring: '45.00', billing: 'monthly' as const, renewsFrom: '2026-12-12', minimumMonths: 2 }
    expect(walletFor({ toPay: '63.00', cardNeeded: true, membershipTerms: terms })).toEqual({ mode: 'payment', amount: 6300, toPay: '63.00' })
    expect(walletFor({ toPay: '0.00', cardNeeded: true, membershipTerms: terms })).toEqual({ mode: 'setup', amount: 0, toPay: '0.00' })
    // Nothing asked of a card: no wallet button. Whether a card is asked for is the Worker's say (`cardNeeded`), whatever the figure reads.
    expect(walletFor({ toPay: '0.00', cardNeeded: false, membershipTerms: null })).toBeNull()
    expect(walletFor({ toPay: '45.00', cardNeeded: false, membershipTerms: terms })).toBeNull()
    expect(walletFor({ toPay: '0.00', cardNeeded: true, membershipTerms: null })).toBeNull()
    expect(walletFor({ toPay: 'lots', cardNeeded: true, membershipTerms: null })).toBeNull()
  })

  it('a wallet is the way to pay only while its button can be drawn: otherwise the customer’s usual way', () => {
    const sheet = { mode: 'payment' as const, amount: 4500, toPay: '45.00' }
    const here = { unavailable: [], cardAsked: true, sheet }
    expect(wayToPay('apple_pay', 'card', here)).toBe('apple_pay')
    expect(wayToPay('google_pay', 'saved_card', here)).toBe('google_pay')
    // WQ128: a wallet this device hasn't can't be the way to pay; the other one still can.
    expect(wayToPay('apple_pay', 'card', { ...here, unavailable: ['apple_pay'] })).toBe('card')
    expect(wayToPay('google_pay', 'saved_card', { ...here, unavailable: ['apple_pay', 'google_pay'] })).toBe('saved_card')
    expect(wayToPay('google_pay', 'card', { ...here, unavailable: ['apple_pay'] })).toBe('google_pay')
    // A card asked for and no figure for the sheet: no wallet button could be drawn, so Pay Now must have a card behind it.
    expect(wayToPay('apple_pay', 'card', { ...here, sheet: null })).toBe('card')
    expect(wayToPay('google_pay', 'saved_card', { ...here, sheet: null })).toBe('saved_card')
    // Nothing asked of a card (nothing to pay, or the quote not here yet): the customer's choice is kept.
    expect(wayToPay('apple_pay', 'card', { unavailable: [], cardAsked: false, sheet: null })).toBe('apple_pay')
    // A card, typed in or saved, is never changed.
    expect(wayToPay('card', 'saved_card', { unavailable: ['apple_pay', 'google_pay'], cardAsked: true, sheet: null })).toBe('card')
    expect(wayToPay('saved_card', 'saved_card', { unavailable: ['apple_pay', 'google_pay'], cardAsked: true, sheet: null })).toBe('saved_card')
  })

  it('Apple Pay’s recurring request is the membership’s own terms (W89d), managed at /account/membership', () => {
    const terms = { today: '45.00', recurring: '45.00', billing: 'monthly' as const, renewsFrom: '2026-12-12', minimumMonths: 2 }
    const recurring = recurringFor(terms, 'Core - 4 Sessions Membership', 'https://thepaddockwellness.co.uk')
    expect(recurring).toEqual({ description: 'Core - 4 Sessions Membership', amount: 4500, every: 'month', from: '2026-12-12', manageAt: 'https://thepaddockwellness.co.uk/account/membership' })
    expect(recurringFor({ ...terms, billing: 'yearly', recurring: '490.00' }, 'Core', 'https://x.test')).toMatchObject({ amount: 49000, every: 'year' })
    expect(recurringFor(null, 'Core', 'https://x.test')).toBeNull()
    expect(recurringFor(terms, null, 'https://x.test')).toBeNull()
    const asked = applePayOf(recurring as NonNullable<typeof recurring>).recurringPaymentRequest
    expect(asked).toMatchObject({ paymentDescription: 'Core - 4 Sessions Membership', managementURL: 'https://thepaddockwellness.co.uk/account/membership' })
    expect(asked.regularBilling).toMatchObject({ label: 'Core - 4 Sessions Membership', amount: 4500, recurringPaymentIntervalUnit: 'month', recurringPaymentIntervalCount: 1 })
    expect(asked.regularBilling.recurringPaymentStartDate.toISOString()).toBe('2026-12-12T12:00:00.000Z')
  })
})

describe('Stripe’s fields: the look from the tokens, and only a card’s own words from Stripe', () => {
  const look = { fontFamily: 'fontSecondary, "fontSecondary Fallback", sans-serif', fontSize: '14px', fontWeight: '400', color: 'rgb(246, 240, 228)', placeholderColor: 'rgba(246, 240, 228, 0.65)', fontSource: null }

  it('draws what is typed in Text/Primary and the prompt in Text/Muted Primary; a wrong entry keeps its colour', () => {
    const style = styleOf(look)
    expect(style.base).toMatchObject({ color: look.color, fontFamily: look.fontFamily, fontSize: '14px', fontWeight: '400', '::placeholder': { color: look.placeholderColor } })
    // Stripe's own red never shows: the box and the words beneath it say what is wrong.
    expect(style.invalid).toEqual({ color: look.color })
  })

  it('finds the site’s own font file for Stripe’s frame, as an absolute address', () => {
    const faces = [
      { family: 'fontPrimary', weight: '400', src: 'url(/_next/static/media/sectra.woff2) format("woff2")', base: 'https://paddock.test/_next/static/css/a.css' },
      { family: 'fontSecondary', weight: '500', src: 'url("/_next/static/media/america-medium.woff2") format("woff2")', base: 'https://paddock.test/_next/static/css/a.css' },
      { family: 'fontSecondary', weight: '400', src: "url('../media/america-regular.woff2') format('woff2')", base: 'https://paddock.test/_next/static/css/a.css' },
    ]
    expect(fontSourceFor(look.fontFamily, '400', faces)).toEqual({ family: 'fontSecondary', src: 'https://paddock.test/_next/static/media/america-regular.woff2', weight: '400' })
    expect(fontSourceFor('"fontSecondary", sans-serif', '500', faces)?.src).toBe('https://paddock.test/_next/static/media/america-medium.woff2')
    // A system font, or a weight with no file: the fallback families.
    expect(fontSourceFor('Arial, sans-serif', '400', faces)).toBeNull()
    expect(fontSourceFor(look.fontFamily, '700', faces)).toBeNull()
    expect(fontSourceFor('', '400', faces)).toBeNull()
  })

  it('public/_headers lets Stripe’s frame, and only it, load the site’s font files', () => {
    const headers = readFileSync(path.join(WEB, 'public/_headers'), 'utf8')
    expect(headers).toMatch(/\n\/_next\/static\/media\/\*\n {2}Access-Control-Allow-Origin: https:\/\/js\.stripe\.com\n/)
    expect(headers).not.toMatch(/Access-Control-Allow-Origin: \*/)
  })

  it('keeps Stripe’s words only for a card (a decline, a field it can’t read): anything else is the Worker’s to say', () => {
    expect(outcomeOf({ type: 'card_error', message: 'Your card was declined.' })).toEqual({ cardWords: 'Your card was declined.' })
    expect(outcomeOf({ type: 'validation_error', message: 'Your card number is incomplete.' })).toEqual({ cardWords: 'Your card number is incomplete.' })
    expect(outcomeOf({ type: 'invalid_request_error', message: 'We are unable to authenticate your payment method.' })).toEqual({ cardWords: null })
    expect(outcomeOf({ type: 'api_error', message: 'Something went wrong.' })).toEqual({ cardWords: null })
    expect(outcomeOf(undefined)).toEqual({ cardWords: null })
  })
})

describe('Stripe on the site: one loader, one release, cards only', () => {
  const source = (file: string) => readFileSync(path.join(WEB, file), 'utf8')
  const walk = (folder: string): string[] =>
    readdirSync(path.join(WEB, folder), { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(`${folder}/${entry.name}`) : /\.tsx?$/.test(entry.name) ? [`${folder}/${entry.name}`] : []))

  it('is pinned exactly, with no other Stripe package for the browser', () => {
    const { dependencies } = JSON.parse(source('package.json')) as { dependencies: Record<string, string> }
    expect(dependencies['@stripe/stripe-js']).toMatch(/^\d+\.\d+\.\d+$/)
    expect(Object.keys(dependencies).filter((name) => name.startsWith('@stripe/'))).toEqual(['@stripe/stripe-js'])
  })

  it('loads the release the Worker’s own API version is: the two move together', () => {
    // The Worker makes every intent with `payment_method_types: ['card']`, and the wallet button's Elements with
    // `paymentMethodTypes: ['card']`: the release after Dahlia takes neither. Moving one means moving both.
    const worker = /STRIPE_API_VERSION = '\d{4}-\d{2}-\d{2}\.([a-z]+)'/.exec(source('server/stripe/client.ts'))?.[1]
    const loader = /RELEASE_TRAIN = '([a-z]+)'/.exec(source('node_modules/@stripe/stripe-js/dist/pure.mjs'))?.[1]
    expect(worker).toBe('dahlia')
    expect(loader).toBe(worker)
  })

  it('is loaded by one file, only when the checkout asks (never as the page loads), and nothing else names it', () => {
    const files = [...walk('app'), ...walk('components'), ...walk('lib')].filter((file) => !/\.test\.tsx?$/.test(file) && !file.startsWith('app/api/'))
    const naming = files.filter((file) => /from '@stripe\/stripe-js/.test(source(file)))
    expect(naming).toEqual(['lib/checkout/stripe.ts'])
    const stripe = source('lib/checkout/stripe.ts')
    // The `pure` loader adds Stripe's script only when it is called; the package's own entry would add it at once.
    expect(stripe).toMatch(/import \{ loadStripe \} from '@stripe\/stripe-js\/pure'/)
    // Type-only from the package itself: nothing of it runs but the loader.
    expect(stripe.match(/^import (?!type )[^\n]* from '@stripe\/stripe-js'$/m)).toBeNull()
  })

  it('never asks for a Payment Element or Link, and of the wallet button’s methods only Apple Pay and Google Pay', () => {
    const stripe = source('lib/checkout/stripe.ts')
    expect(stripe).not.toMatch(/create\('payment'|create\('linkAuthentication'|create\('card'\)/)
    expect(stripe).toMatch(/disableLink: true/)
    expect(stripe).toMatch(/link: 'never'/)
    for (const method of ['paypal', 'amazonPay', 'klarna']) expect(stripe).toMatch(new RegExp(`${method}: 'never'`))
    // Every Elements group made for a wallet (the one that only asks which wallets there are, a payment's, a card-save's) is for cards only.
    const groups = stripe.match(/stripe\.elements\(\{ mode: [^\n]*/g) ?? []
    expect(groups).toHaveLength(3)
    for (const group of groups) expect(group).toMatch(/paymentMethodTypes: \['card'\]/)
  })

  it('takes an element away even when Stripe has already destroyed it itself (one that failed to load)', () => {
    let asked = 0
    const gone = {
      destroy: () => {
        asked += 1
        throw new Error('This Element has already been destroyed. Please create a new one.')
      },
    }
    expect(() => takeAway(gone)).not.toThrow()
    expect(asked).toBe(1)
    expect(() => takeAway(null)).not.toThrow()
    // Every element the seam makes is taken away through it: nothing else calls Stripe's own destroy.
    expect(source('lib/checkout/stripe.ts').match(/\.destroy\(\)/g)).toHaveLength(1)
  })
})

describe('a Turnstile token asked for as a wallet’s sheet opens (WQ128)', () => {
  const asks = (first: string | null = 'token-1') => {
    let count = 0
    const ask = async () => {
      count += 1
      return count === 1 ? first : `token-${count}`
    }
    return { ask, count: () => count }
  }

  it('is handed to the press once, while it is young', async () => {
    const { ask, count } = asks()
    let now = 1_000
    const token = tokenAhead(ask, () => now)
    // Asked for at once, as the sheet opens.
    expect(count()).toBe(1)
    now += EARLY_TOKEN_FOR_MS - 1
    expect(await token()).toBe('token-1')
    expect(count()).toBe(1)
    // A token is spent once: asked again, it is a fresh one.
    expect(await token()).toBe('token-2')
    expect(count()).toBe(2)
  })

  it('is left alone once it is old (Cloudflare keeps a token for 5 minutes), and a fresh one is asked for', async () => {
    const { ask, count } = asks()
    let now = 1_000
    const token = tokenAhead(ask, () => now)
    now += EARLY_TOKEN_FOR_MS
    expect(await token()).toBe('token-2')
    expect(count()).toBe(2)
    expect(EARLY_TOKEN_FOR_MS).toBe(240_000)
  })

  it('asks again when none came the first time', async () => {
    const { ask, count } = asks(null)
    const token = tokenAhead(ask, () => 0)
    expect(await token()).toBe('token-2')
    expect(count()).toBe(2)
  })
})

describe('the checkout stories’ answers follow what the page sends (W90a3 noticed 2)', () => {
  const asked = (bag: Parameters<typeof checkoutInput>[0], over: Partial<CheckoutFields> = {}) => checkoutInput(bag, fields(over), null)
  const figures = (quote: { totals: unknown; checkout?: { toPay: string; cardNeeded: boolean } }) => ({ totals: quote.totals, toPay: quote.checkout?.toPay, cardNeeded: quote.checkout?.cardNeeded })

  it('as each frame is drawn, the answer is the frame’s sample to the penny', () => {
    expect(allSectionsAnswer(asked(ALL_SECTIONS_BAG))).toEqual(ALL_SECTIONS_QUOTE)
    expect(figures(withMembershipAnswer(true)(asked(WITH_MEMBERSHIP_BAG)))).toEqual(figures(WITH_MEMBERSHIP_QUOTE))
    expect(memberSessionAnswer(asked(MEMBER_SESSION_BAG))).toEqual(MEMBER_SESSION_QUOTE)
    expect(maxPublicAnswer(asked(MAX_PUBLIC_BAG))).toEqual(MAX_PUBLIC_QUOTE)
    expect(merchAnswer(asked(MERCH_BAG, { deliveryMethod: 'collect', storeCredit: { on: true, amount: '12.00' }, codes: ['WELCOME10', 'PWC-7H3KPKDS'] }))).toEqual(MERCH_QUOTE)
  })

  it('a tick, the store credit, a code, Collect and the postage each change the figures', () => {
    expect(allSectionsAnswer(asked(ALL_SECTIONS_BAG, { postage: 'express' })).checkout?.toPay).toBe('198.00')
    expect(allSectionsAnswer(asked(ALL_SECTIONS_BAG, { deliveryMethod: 'collect' })).checkout?.toPay).toBe('188.00')
    expect(withMembershipAnswer(true)(asked(WITH_MEMBERSHIP_BAG, { credits: { membership: false, sessionPass: true, addOns: true } })).checkout?.toPay).toBe('78.00')
    const paid = memberSessionAnswer(asked(MEMBER_SESSION_BAG, { credits: { membership: false, sessionPass: true, addOns: false } }))
    expect([paid.checkout?.toPay, paid.checkout?.cardNeeded, paid.bookings[0]?.figure]).toEqual(['18.00', true, { credits: 0, money: '18.00' }])
    expect(maxPublicAnswer(asked(MAX_PUBLIC_BAG, { storeCredit: { on: true, amount: '12.00' } })).checkout?.toPay).toBe('63.00')
    expect(merchAnswer(asked(MERCH_BAG, { deliveryMethod: 'collect' })).checkout?.toPay).toBe('45.00')
    expect(merchAnswer(asked(MERCH_BAG, { deliveryMethod: 'collect', codes: ['NOPE'] })).checkout?.codes[0]?.problem?.reason).toBe('not_recognised')
    expect(merchAnswer(asked(MERCH_BAG, { deliveryMethod: 'deliver', postage: 'express' })).checkout?.toPay).toBe('55.00')
  })
})
