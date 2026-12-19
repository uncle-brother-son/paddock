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
import { FAKE_NOW, fakeLock, fakeOrders, keptAttempt, placed, refusedWith, settled, type FakeAnswer } from '@/components/checkout/sample-payment'
import { websiteOrderOutputSchema, websiteOrderRefusalReasonSchema, type GuestOrderInput, type WebsiteOrderRefusalReason } from '@/contracts/website-order'
import { confirmationAddress as bookNowLanding } from '@/lib/book/book-now'
import { confirmationAddress } from '@/lib/routes/checkout'
import { SETTLE_WORDS, WEBSITE_WORDS, websiteWords } from '@/server/rules/orders/website-words'

import { ATTEMPT_STORAGE_KEY, browserStorage, isAttempt, isKeptPress, keepAttempt, KEPT_STORAGE_KEYS, PRESS_STORAGE_KEY, readAttempt, readPress, WAIT_STORAGE_KEY, type AttemptStorage } from './attempt'
import { fontSourceFor } from './field-look'
import { checkoutInput, NO_FIELDS, type CheckoutFields } from './form'
import {
  checkoutPress,
  LET_GO_AFTER_MS,
  orderBody,
  orderLines,
  readRefusal,
  SETTLE_EVERY_MS,
  SETTLE_FOR_MS,
  STILL_WORKING_TRIES,
  tabsLock,
  UNCONFIRMED_WAIT_MS,
  type CheckoutPress,
  type PaymentAsked,
  type PlaceOrderRequest,
  type PressLock,
  type PressResult,
} from './place-order'
import { pagePath, shownFor, type Kept } from './refusals'
import { applePayOf, outcomeOf, styleOf, takeAway } from './stripe'
import { EARLY_TOKEN_FOR_MS, tokenAhead } from './turnstile'
import { cardSaveOnly, penceOf, recurringFor, walletFor, WALLETS, walletsOffered, wayToPay } from './wallet'
import { CHECKOUT_COPY as COPY, PAYMENT_WORDS as WORDS } from './words'

// W90b: payment on the checkout page. The press (its key, Turnstile's token, the order routes), settle and its polling,
// the attempt kept in the browser, what the page does with each refusal, and a paid order's lines taken out of the bag
// only when it is paid. W90b2: the W90b review's fixes (S1, S2, S5, S7) and W90b's follow-ups (items 10, 11 and 15).
// Stripe and the Worker's routes are faked (components/checkout/sample-payment.ts); the press under test is the real one.

const WEB = path.resolve(__dirname, '../..')

const BODY: GuestOrderInput = { bookings: [], events: [], products: [], giftCards: [], agreed: { terms: true }, confirmed: { amountDue: '45.00', toPay: '45.00' }, payWith: 'card', saveCard: false, contact: { email: 'sam@example.com' } }
const OTHER_BODY: GuestOrderInput = { ...BODY, confirmed: { amountDue: '50.00', toPay: '50.00' } }
/** The bag lines the order holds (item 15). */
const LINES = ['line-tee', 'line-mug']

const TOKEN = 'guest-link-token-0123456789abcdefghijklmnopqrstuvwxyz'
const AWAITING = placed({ orderId: 'order-1', status: 'pending_payment', token: TOKEN, payment: { kind: 'payment', clientSecret: 'pi_1_secret_1', amount: '45.00', savedCard: false } })
const PAID_AT_ONCE = placed({ orderId: 'order-1', status: 'paid', token: TOKEN })
const REFUSED = refusedWith(409, { reason: 'line_unavailable', message: 'This session is now full.', line: { kind: 'booking', index: 0, lineId: 'line-session' } })
const SWITCHED_OFF = refusedWith(501, { reason: 'switched_off', message: WEBSITE_WORDS.switched_off })
const STILL_WORKING = refusedWith(409, { reason: 'still_working', message: WEBSITE_WORDS.still_working })
/** The Worker's gate to a key it has never seen that comes with no Turnstile token (403 FORBIDDEN, nothing written). */
const NEVER_SEEN = refusedWith(403, { reason: 'security_check', message: WEBSITE_WORDS.security_check })

/**
 * The real press on faked routes, with keys that count up and a bag that only notes which lines were taken out of it.
 * `press`: one page's. `tab()`: another page's on the same browser (its storage, its lock, the same Worker), as a
 * reload or a second tab is.
 */
function rig(script: { order?: readonly FakeAnswer[]; settle?: readonly FakeAnswer[] }, kept?: Map<string, string>) {
  const orders = fakeOrders(script, kept)
  const emptied = vi.fn<(lines: readonly string[]) => void>()
  let keys = 0
  const tab = (): CheckoutPress => checkoutPress({ ...orders, newKey: () => `press-key-${String(++keys).padStart(8, '0')}`, removePaid: emptied })
  const press = tab()
  const ordersSent = () => orders.sent.filter((request) => !request.address.endsWith('/settle'))
  const settlesSent = () => orders.sent.filter((request) => request.address.endsWith('/settle'))
  const keysSent = () => ordersSent().map((request) => request.headers['idempotency-key'])
  return { orders, emptied, press, tab, ordersSent, settlesSent, keysSent }
}

type Asks = { turnstileToken: ReturnType<typeof vi.fn<() => Promise<string | null>>>; confirm: ReturnType<typeof vi.fn<(payment: PaymentAsked) => Promise<{ cardWords: string | null }>>> }

/** What the page hands the press: the body and its lines, a Turnstile token for each ask, nobody signed in, and Stripe saying nothing. */
function request(over: Partial<PlaceOrderRequest> = {}): PlaceOrderRequest & Asks {
  let tokens = 0
  const turnstileToken = vi.fn(async (): Promise<string | null> => `turnstile-${++tokens}`)
  const confirm = vi.fn(async (): Promise<{ cardWords: string | null }> => ({ cardWords: null }))
  return { signedIn: false, body: BODY, lines: LINES, turnstileToken, loginToken: async () => null, confirm, ...over } as PlaceOrderRequest & Asks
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

  it('a changed body is a new key, even after no answer (the same key with another body would be refused): the press that had no answer is asked about first, as it was', async () => {
    const { press, keysSent, ordersSent } = rig({ order: ['no answer', NEVER_SEEN, PAID_AT_ONCE] })
    await press.placeOrder(request())
    expect((await press.placeOrder(request({ body: OTHER_BODY }))).kind).toBe('paid')
    expect(keysSent()).toEqual(['press-key-00000001', 'press-key-00000001', 'press-key-00000002'])
    // The kept key only ever goes with the body it was made for.
    expect(ordersSent().map((sent) => sent.body)).toEqual([JSON.stringify(BODY), JSON.stringify(BODY), JSON.stringify(OTHER_BODY)])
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
    const press = checkoutPress({ ...fakeOrders({}), fetch: fetched, removePaid: () => {} })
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
    expect(readAttempt(orders.storage?.())).toEqual({ orderId: 'order-1', key: 'press-key-00000001', token: TOKEN, at: FAKE_NOW, lines: LINES })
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

  it('an order that isn’t this page’s to settle is let go', async () => {
    const notOurs = rig({ order: [AWAITING], settle: [NOT_FOUND] })
    expect(await notOurs.press.placeOrder(request())).toMatchObject({ kind: 'refused', refusal: { reason: null, message: WORDS.unclear } })
    expect(notOurs.orders.kept.size).toBe(0)
  })
})

const NOT_FOUND: FakeAnswer = { status: 404, body: { ok: false, error: { code: 'NOT_FOUND', message: SETTLE_WORDS.not_found } } }
/** The Worker to a login it won't take (it has run out, or is no login at all). */
const UNAUTHORISED: FakeAnswer = { status: 401, body: { ok: false, error: { code: 'UNAUTHORISED', message: 'Your session has ended. Sign in again.' } } }
/** A signed-in customer's order awaiting its card (no link token: their login is who). */
const THEIRS_AWAITING = placed({ orderId: 'order-1', status: 'pending_payment', payment: { kind: 'payment', clientSecret: 'pi_1_secret_1', amount: '45.00', savedCard: false } })
/** What a signed-in customer's earlier visit left: an attempt with no token, a minute old. */
const THEIRS = { orderId: 'order-9', key: 'press-key-of-last-visit', token: null, lines: LINES }

describe('W90b2 S1: a login that runs out while the customer is with their bank (3D Secure)', () => {
  /**
   * The W90b review's own test (briefs/W90b-review-logs/w90b-review.test.ts), which failed on 886ad96. The Worker's
   * customer settle refuses a login that has run out (401) and answers "paid" to one that hasn't. The login the press
   * took before Stripe was asked is `login-old`; by the time Stripe has answered it has run out, and the browser holds a
   * fresh one (`login-new`: Supabase renews it).
   */
  function expiring() {
    const kept = new Map<string, string>()
    const sent: { address: string; authorization: string | undefined }[] = []
    let stripeAnswered = false
    let clock = FAKE_NOW
    const emptied = vi.fn<(lines: readonly string[]) => void>()
    const press = checkoutPress({
      fetch: async (address, init) => {
        const authorization = (init.headers as Record<string, string>).authorization
        sent.push({ address, authorization })
        const answer = !address.endsWith('/settle') ? THEIRS_AWAITING : authorization === 'Bearer login-new' ? settled('paid') : UNAUTHORISED
        if (answer === 'no answer') throw new TypeError('Failed to fetch')
        return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'content-type': 'application/json' } })
      },
      newKey: () => 'press-key-00000001',
      storage: () => ({ getItem: (name) => kept.get(name) ?? null, setItem: (name, value) => void kept.set(name, value), removeItem: (name) => void kept.delete(name) }),
      wait: async (ms) => void (clock += ms),
      now: () => clock,
      removePaid: emptied,
      lock: fakeLock(),
    })
    const asked = request({
      signedIn: true,
      loginToken: async () => (stripeAnswered ? 'login-new' : 'login-old'),
      // 3D Secure took longer than the login had left: the bank said yes, and the card is charged.
      confirm: vi.fn(async () => {
        stripeAnswered = true
        return { cardWords: null }
      }),
    })
    return { press, asked, kept, sent, emptied }
  }

  it('the settle after Stripe uses the login as it is then, so a paid order is shown as paid', async () => {
    const { press, asked, sent, emptied } = expiring()
    expect(await press.placeOrder(asked)).toEqual({ kind: 'paid', orderId: 'order-1', token: null })
    expect(emptied).toHaveBeenCalledTimes(1)
    // The order went with the login as it was at the press; settle asked for it again, and got the fresh one.
    expect(sent).toEqual([
      { address: '/api/v1/customer/orders', authorization: 'Bearer login-old' },
      { address: '/api/v1/customer/orders/order-1/settle', authorization: 'Bearer login-new' },
    ])
  })

  it('settle asks for the login before each try: one that comes back part way is used from then on', async () => {
    const { orders, press, settlesSent } = rig({ order: [THEIRS_AWAITING], settle: [UNAUTHORISED, settled('paid')] })
    let asks = 0
    const logins: (string | null)[] = []
    const loginToken = async () => {
      asks += 1
      // The press's own read, then settle's: it had run out, the browser can't read one, then it is renewed.
      const login = asks === 1 ? 'login-1' : asks === 2 ? 'login-run-out' : asks === 3 ? null : 'login-renewed'
      logins.push(login)
      return login
    }
    expect(await press.placeOrder(request({ signedIn: true, loginToken }))).toEqual({ kind: 'paid', orderId: 'order-1', token: null })
    expect(logins).toEqual(['login-1', 'login-run-out', null, 'login-renewed'])
    // With no login to send nothing is asked of the Worker: two settles in all, 2 seconds apart, never one without a login.
    expect(settlesSent().map((sent) => sent.headers.authorization)).toEqual(['Bearer login-run-out', 'Bearer login-renewed'])
    expect((orders.now?.() ?? 0) - FAKE_NOW).toBe(2 * SETTLE_EVERY_MS)
  })

  it('a login the Worker won’t take once Stripe has answered never says nothing was charged: it is asked again for 30 seconds, then "still being confirmed", the attempt and the bag kept', async () => {
    const { orders, press, emptied, settlesSent } = rig({ order: [THEIRS_AWAITING], settle: [UNAUTHORISED] })
    const result = await press.placeOrder(request({ signedIn: true, loginToken: async () => 'login-1' }))
    expect(result).toEqual({ kind: 'pending', orderId: 'order-1', token: null, message: WORDS.stillConfirming })
    expect(JSON.stringify(result)).not.toMatch(/nothing has been charged/i)
    expect(settlesSent()).toHaveLength(16)
    expect((orders.now?.() ?? 0) - FAKE_NOW).toBe(SETTLE_FOR_MS)
    expect(orders.kept.has(ATTEMPT_STORAGE_KEY)).toBe(true)
    expect(emptied).not.toHaveBeenCalled()
    // The same when the login can't be read at all after Stripe: nothing is sent without one, and it ends the same way.
    const unread = rig({ order: [THEIRS_AWAITING], settle: [settled('paid')] })
    let reads = 0
    const gone = await unread.press.placeOrder(request({ signedIn: true, loginToken: async () => (++reads === 1 ? 'login-1' : null) }))
    expect(gone).toEqual({ kind: 'pending', orderId: 'order-1', token: null, message: WORDS.stillConfirming })
    expect(unread.settlesSent()).toHaveLength(0)
    expect(unread.orders.kept.has(ATTEMPT_STORAGE_KEY)).toBe(true)
  })

  it('"Nothing has been charged" is said of a login only before anything is sent', async () => {
    const { press, orders } = rig({ order: [THEIRS_AWAITING] })
    expect(await press.placeOrder(request({ signedIn: true, loginToken: async () => null }))).toMatchObject({ kind: 'refused', refusal: { reason: null, message: WORDS.signInAgain } })
    expect(orders.sent).toHaveLength(0)
    expect(orders.kept.size).toBe(0)
    expect(WORDS.signInAgain).toMatch(/Nothing has been charged\.$/)
    expect(WORDS.logInAgain).not.toMatch(/charged/i)
    // The press is the only place those words are used.
    const source = readFileSync(path.join(WEB, 'lib/checkout/place-order.ts'), 'utf8')
    expect(source.match(/WORDS\.signInAgain/g)).toHaveLength(1)
  })
})

describe('W90b2 S2: a signed-in customer’s attempt when nobody is signed in', () => {
  it('the W90b review’s test: it is kept (their payment may have gone through), to settle once they are signed in again', async () => {
    const kept = keptAttempt(THEIRS)
    const orders = fakeOrders({ settle: [settled('paid')] }, kept)
    const emptied = vi.fn<(lines: readonly string[]) => void>()
    const press = checkoutPress({ ...orders, removePaid: emptied })
    // Supabase couldn't refresh the login at that moment (offline for a second), so the page has no token.
    expect(await press.settleAttempt(async () => null)).toEqual({ kind: 'refused', refusal: { reason: null, message: WORDS.logInAgain, line: null, fields: [], ticks: [], codes: [], amountDue: null, toPay: null } })
    expect(kept.has(ATTEMPT_STORAGE_KEY)).toBe(true)
    // Nothing asked, nothing cleared, and no word that nothing was charged.
    expect(orders.sent).toHaveLength(0)
    expect(emptied).not.toHaveBeenCalled()
    expect(press.held()).toBe(true)
    // Signed in again: it is settled, and found paid.
    expect(await press.settleAttempt(async () => 'login-1')).toEqual({ kind: 'paid', orderId: 'order-9', token: null })
    expect(orders.sent.map((sent) => [sent.address, sent.headers.authorization])).toEqual([['/api/v1/customer/orders/order-9/settle', 'Bearer login-1']])
    expect(emptied).toHaveBeenCalledWith(LINES)
    expect(kept.has(ATTEMPT_STORAGE_KEY)).toBe(false)
  })

  it('Pay pressed while the login can’t be read keeps it too: no new order is sent, and it says to log in again', async () => {
    const { press, orders } = rig({ order: [PAID_AT_ONCE], settle: [settled('paid')] }, keptAttempt(THEIRS))
    for (const signedIn of [true, false]) {
      const result = await press.placeOrder(request({ signedIn, loginToken: async () => null }))
      expect(result, String(signedIn)).toMatchObject({ kind: 'refused', refusal: { reason: null, message: WORDS.logInAgain } })
    }
    expect(orders.sent).toHaveLength(0)
    expect(orders.kept.has(ATTEMPT_STORAGE_KEY)).toBe(true)
  })

  it('a login the Worker won’t take, settling what an earlier visit kept: asked once, kept, and it says to log in again', async () => {
    const { press, orders, settlesSent } = rig({ settle: [UNAUTHORISED] }, keptAttempt(THEIRS))
    expect(await press.settleAttempt(async () => 'login-run-out')).toMatchObject({ kind: 'refused', refusal: { message: WORDS.logInAgain } })
    expect(settlesSent()).toHaveLength(1)
    expect(orders.kept.has(ATTEMPT_STORAGE_KEY)).toBe(true)
  })

  it('it is let go only on a definite answer: paid, not paid, or not found with a login', async () => {
    const answers: [FakeAnswer, PressResult['kind'], boolean][] = [
      [settled('paid'), 'paid', false],
      [settled('not_paid', SETTLE_WORDS.not_paid), 'not_paid', false],
      // Another customer signed in on this browser: not theirs, so not found. The Worker settles what is its own.
      [NOT_FOUND, 'refused', false],
      [settled('pending', SETTLE_WORDS.pending), 'pending', true],
      ['no answer', 'pending', true],
      [UNAUTHORISED, 'refused', true],
      [{ status: 403, body: { ok: false, error: { code: 'CUSTOMER_NOT_LINKED', message: 'x' } } }, 'refused', true],
    ]
    for (const [answer, kind, keptAfter] of answers) {
      const { press, orders } = rig({ settle: [answer] }, keptAttempt(THEIRS))
      expect((await press.settleAttempt(async () => 'login-1')).kind, JSON.stringify(answer)).toBe(kind)
      expect(orders.kept.has(ATTEMPT_STORAGE_KEY), JSON.stringify(answer)).toBe(keptAfter)
    }
  })

  it('with nobody signed in it is let go once it is older than the Worker’s 15 minutes and a margin (25 in all), and not a second sooner', async () => {
    expect(LET_GO_AFTER_MS).toBe(25 * 60 * 1_000)
    const young = rig({}, keptAttempt({ ...THEIRS, at: FAKE_NOW - (25 * 60 * 1_000 - 1) }))
    expect((await young.press.settleAttempt(async () => null)).kind).toBe('refused')
    expect(young.orders.kept.has(ATTEMPT_STORAGE_KEY)).toBe(true)
    const old = rig({ order: [PAID_AT_ONCE] }, keptAttempt({ ...THEIRS, at: FAKE_NOW - 25 * 60 * 1_000 }))
    expect(await old.press.settleAttempt(async () => null)).toEqual({ kind: 'none' })
    expect(old.orders.kept.has(ATTEMPT_STORAGE_KEY)).toBe(false)
    expect(old.orders.sent).toHaveLength(0)
    // However old, it is still asked about while its customer is signed in.
    const signedIn = rig({ settle: [settled('paid')] }, keptAttempt({ ...THEIRS, at: FAKE_NOW - 26 * 60 * 1_000 }))
    expect((await signedIn.press.settleAttempt(async () => 'login-1')).kind).toBe('paid')
    // A guest's can always be asked about (its token is who), so its age lets nothing go.
    const guest = rig({ settle: [settled('pending', SETTLE_WORDS.pending)] }, keptAttempt({ ...THEIRS, token: TOKEN, at: FAKE_NOW - 60 * 60 * 1_000 }))
    expect((await guest.press.settleAttempt(async () => null)).kind).toBe('pending')
    expect(guest.orders.kept.has(ATTEMPT_STORAGE_KEY)).toBe(true)
  })

  it('keeps the time it was made (this browser’s clock), from the moment the order is placed', async () => {
    const { press, orders } = rig({ order: [AWAITING], settle: [settled('pending', SETTLE_WORDS.pending)] })
    await orders.wait?.(5_000)
    await press.placeOrder(request())
    expect(readAttempt(orders.storage?.())?.at).toBe(FAKE_NOW + 5_000)
  })
})

describe('the page’s own attempt, kept in the browser (W89a plan 3.5)', () => {
  const stored = keptAttempt
  const GUESTS = { orderId: 'order-9', key: 'press-key-of-last-visit', token: TOKEN, lines: LINES }

  it('is kept from the moment the order is placed (its id, its press key, a guest’s token, its time and its lines), before Stripe is asked', async () => {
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
    expect(keptWhileConfirming).toEqual({ orderId: 'order-1', key: 'press-key-00000001', token: TOKEN, at: FAKE_NOW, lines: LINES })
    // Paid: let go.
    expect(orders.kept.size).toBe(0)
  })

  it('on the next visit it is settled first: paid takes its lines out of the bag and is that order’s confirmation', async () => {
    const { press, orders, emptied, settlesSent } = rig({ settle: [settled('paid')] }, stored(GUESTS))
    expect(press.held()).toBe(true)
    expect(await press.settleAttempt(async () => null)).toEqual({ kind: 'paid', orderId: 'order-9', token: TOKEN })
    expect(settlesSent()[0]).toMatchObject({ address: '/api/v1/shop/orders/order-9/settle', body: JSON.stringify({ token: TOKEN }) })
    expect(emptied).toHaveBeenCalledTimes(1)
    expect(emptied).toHaveBeenCalledWith(LINES)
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

  it('a signed-in customer’s is settled with their login, and no token goes anywhere (with nobody signed in: S2, above)', async () => {
    const signedIn = rig({ settle: [settled('paid')] }, stored(THEIRS))
    expect((await signedIn.press.settleAttempt(async () => 'login-1')).kind).toBe('paid')
    expect(signedIn.settlesSent()[0]).toMatchObject({ address: '/api/v1/customer/orders/order-9/settle', body: '{}', headers: { authorization: 'Bearer login-1' } })
  })

  it('anything else kept under its name (an older shape, a hand-edited one) is no attempt', () => {
    const whole = { orderId: 'o', key: 'k', token: null, at: FAKE_NOW, lines: ['line-1'] }
    const others = [
      'not json',
      '{}',
      'null',
      '[]',
      // W90b's own shape, before the time and the lines were kept with it.
      '{"orderId":"o","key":"k","token":null}',
      ...[{ orderId: '' }, { key: 5 }, { token: 5 }, { at: 'now' }, { at: -1 }, { lines: 'line-1' }, { lines: [5] }, { lines: [''] }].map((odd) => JSON.stringify({ ...whole, ...odd })),
    ]
    for (const kept of others) {
      const storage: AttemptStorage = { getItem: () => kept, setItem: () => {}, removeItem: () => {} }
      expect(readAttempt(storage), kept).toBeNull()
    }
    expect(isAttempt(whole)).toBe(true)
    expect(isAttempt({ ...whole, token: TOKEN, lines: [] })).toBe(true)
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
    expect(keepAttempt({ orderId: 'o', key: 'k', token: null, at: FAKE_NOW, lines: [] }, refuses)).toBe(false)
    const orders = fakeOrders({ order: [AWAITING], settle: [settled('paid')] })
    const press = checkoutPress({ ...orders, storage: () => refuses, removePaid: () => {} })
    expect((await press.placeOrder(request())).kind).toBe('paid')
  })
})

/** A storage of its own, as a `Storage` is. */
const storageOf = (kept: Map<string, string>): AttemptStorage => ({ getItem: (name) => kept.get(name) ?? null, setItem: (name, value) => void kept.set(name, value), removeItem: (name) => void kept.delete(name) })

describe('W90b2 S7: the attempt is kept in this browser’s local storage, so a closed tab doesn’t lose it', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('is the browser’s local storage, never the tab’s session storage', () => {
    const local = new Map<string, string>()
    const session = new Map<string, string>()
    vi.stubGlobal('window', { localStorage: storageOf(local), sessionStorage: storageOf(session) })
    keepAttempt({ orderId: 'order-1', key: 'key-1', token: TOKEN, at: FAKE_NOW, lines: LINES }, browserStorage())
    expect([...local.keys()]).toEqual([ATTEMPT_STORAGE_KEY])
    expect(session.size).toBe(0)
    // A new tab (a new page on the same browser) reads the same one.
    expect(readAttempt()).toEqual({ orderId: 'order-1', key: 'key-1', token: TOKEN, at: FAKE_NOW, lines: LINES })
    // Nothing in the checkout names the tab's storage any more.
    for (const file of ['lib/checkout/attempt.ts', 'lib/checkout/place-order.ts', 'components/checkout/Checkout.tsx']) expect(readFileSync(path.join(WEB, file), 'utf8'), file).not.toMatch(/sessionStorage/)
    expect(KEPT_STORAGE_KEYS).toEqual([ATTEMPT_STORAGE_KEY, PRESS_STORAGE_KEY, WAIT_STORAGE_KEY])
  })

  it('a browser that refuses storage keeps it for the page only, and nothing throws', () => {
    vi.stubGlobal('window', {
      get localStorage(): Storage {
        throw new Error('The operation is insecure.')
      },
    })
    const storage = browserStorage()
    expect(keepAttempt({ orderId: 'order-m', key: 'key-m', token: null, at: FAKE_NOW, lines: [] }, storage)).toBe(true)
    expect(readAttempt(storage)?.orderId).toBe('order-m')
    storage.removeItem(ATTEMPT_STORAGE_KEY)
  })

  it('a closed tab: the checkout opened again in a new one settles what the first left, and takes that order’s lines out of the bag', async () => {
    // Still being confirmed for the first tab's whole 30 seconds (sixteen asks), then paid.
    const { press, tab, emptied, orders, settlesSent } = rig({ order: [AWAITING], settle: [...Array.from({ length: 16 }, () => settled('pending', SETTLE_WORDS.pending)), settled('paid')] })
    // The first tab: paid at the bank, still being confirmed, and then the tab is closed.
    let confirmed = false
    const first = press.placeOrder(
      request({
        confirm: async () => {
          confirmed = true
          return { cardWords: null }
        },
      })
    )
    await vi.waitFor(() => expect(confirmed).toBe(true))
    expect((await first).kind).toBe('pending')
    const asked = settlesSent().length
    // A new tab of the same browser: a press of its own, the same storage.
    const second = tab()
    expect(second.held()).toBe(true)
    expect(await second.settleAttempt(async () => null)).toEqual({ kind: 'paid', orderId: 'order-1', token: TOKEN })
    expect(settlesSent().length).toBe(asked + 1)
    expect(emptied).toHaveBeenCalledWith(LINES)
    expect(orders.kept.size).toBe(0)
  })

  it('two tabs: the same attempt, settled once; a press in the second sends nothing while the first is with the bank', async () => {
    const { press, tab, orders, settlesSent, ordersSent, emptied } = rig({ order: [AWAITING], settle: [settled('paid')] })
    let bankAnswers: () => void = () => {}
    const atTheBank = new Promise<void>((answered) => (bankAnswers = answered))
    let asking = false
    const first = press.placeOrder(
      request({
        confirm: async () => {
          asking = true
          await atTheBank
          return { cardWords: null }
        },
      })
    )
    await vi.waitFor(() => expect(asking).toBe(true))
    // The second tab opens the checkout while the first is in 3D Secure: it sees the same attempt.
    const second = tab()
    expect(second.held()).toBe(true)
    expect(readAttempt(orders.storage?.())?.orderId).toBe('order-1')
    // Pay pressed there: nothing is sent (not a settle that would cancel the first tab's payment, not a second order).
    // W90c: turned away by another tab's lock, which the page says ("You're already paying in another tab.").
    expect(await second.placeOrder(request())).toEqual({ kind: 'busy', otherTab: true })
    // Its own settle on arrival waits its turn.
    let settledThere: PressResult | { kind: 'none' } | null = null
    const waiting = second.settleAttempt(async () => null).then((result) => (settledThere = result))
    await new Promise((soon) => setTimeout(soon, 20))
    expect(settledThere).toBeNull()
    expect(settlesSent()).toHaveLength(0)
    expect(ordersSent()).toHaveLength(1)
    // The bank answers; the first tab settles it: paid.
    bankAnswers()
    expect(await first).toEqual({ kind: 'paid', orderId: 'order-1', token: TOKEN })
    await waiting
    // The second tab's turn comes: there is nothing left to settle. One settle in all, the bag changed once.
    expect(settledThere).toEqual({ kind: 'none' })
    expect(settlesSent()).toHaveLength(1)
    expect(emptied).toHaveBeenCalledTimes(1)
    expect(second.held()).toBe(false)
  })

  it('two tabs: the first closed while with the bank lets its lock go (the browser does), and the second settles what it left', async () => {
    // The browser's lock as a closed tab leaves it: let go, though what held it never finished.
    let closeTab: () => void = () => {}
    let held: Promise<void> | null = null
    const lock: PressLock = async (wait, run) => {
      if (held) {
        if (!wait) return null
        await held
      }
      held = new Promise<void>((letGo) => {
        closeTab = () => {
          held = null
          letGo()
        }
      })
      return run().finally(() => closeTab())
    }
    const orders = fakeOrders({ order: [AWAITING], settle: [settled('not_paid', SETTLE_WORDS.not_paid)] })
    const settles = () => orders.sent.filter((sent) => sent.address.endsWith('/settle'))
    let asking = false
    // The first tab's press never comes back from the bank: its tab is closed while 3D Secure is open.
    void checkoutPress({ ...orders, lock, removePaid: () => {} }).placeOrder(
      request({
        confirm: () => {
          asking = true
          return new Promise(() => {})
        },
      })
    )
    await vi.waitFor(() => expect(asking).toBe(true))
    const second = checkoutPress({ ...orders, lock, removePaid: () => {} })
    const waiting = second.settleAttempt(async () => null)
    await new Promise((soon) => setTimeout(soon, 20))
    expect(settles()).toHaveLength(0)
    closeTab()
    // Its turn: the attempt is still there, so this tab settles it (the Worker cancels a payment nobody finished).
    expect(await waiting).toEqual({ kind: 'not_paid', message: SETTLE_WORDS.not_paid, cardWords: null })
    expect(settles()).toHaveLength(1)
    expect(orders.kept.size).toBe(0)
  })

  it('the real lock is the browser’s own between its tabs (Web Locks); a browser without it runs the press all the same', async () => {
    const asked: { name: string; options: unknown }[] = []
    let taken = false
    vi.stubGlobal('navigator', {
      locks: {
        request: async (name: string, options: { ifAvailable?: boolean }, run: (lock: object | null) => Promise<unknown>) => {
          asked.push({ name, options })
          if (taken && options.ifAvailable) return run(null)
          taken = true
          try {
            return await run({})
          } finally {
            taken = false
          }
        },
      },
    })
    expect(await tabsLock(false, async () => 'ran')).toBe('ran')
    // Taken by another tab: a press is told so at once; nothing runs.
    taken = true
    let ran = false
    expect(
      await tabsLock(false, async () => {
        ran = true
        return 'ran'
      })
    ).toBeNull()
    expect(ran).toBe(false)
    expect(asked).toEqual([
      { name: 'paddock-checkout-press', options: { ifAvailable: true } },
      { name: 'paddock-checkout-press', options: { ifAvailable: true } },
    ])
    // A settle waits its turn instead (no `ifAvailable`).
    taken = false
    expect(await tabsLock(true, async () => 'settled')).toBe('settled')
    expect(asked.at(-1)).toEqual({ name: 'paddock-checkout-press', options: {} })
    // No Web Locks at all, or a browser that refuses them here: the press runs, once.
    vi.stubGlobal('navigator', {})
    expect(await tabsLock(false, async () => 'ran')).toBe('ran')
    let runs = 0
    vi.stubGlobal('navigator', {
      locks: {
        request: async () => {
          throw new DOMException('refused', 'SecurityError')
        },
      },
    })
    expect(await tabsLock(true, async () => ++runs)).toBe(1)
    expect(runs).toBe(1)
  })
})

describe('W90b2 item 10: the press is kept across a reload, and asked about again under its key', () => {
  const pressKept = (orders: { kept: Map<string, string> }) => JSON.parse(orders.kept.get(PRESS_STORAGE_KEY) ?? 'null') as unknown

  it('is kept as it is sent (its key, its body, whose it is, its time, its lines) and let go on any answer', async () => {
    let keptWhileSending: unknown = null
    const orders = fakeOrders({ order: [REFUSED] })
    const fetched = orders.fetch
    const press = checkoutPress({
      ...orders,
      newKey: () => 'press-key-00000001',
      removePaid: () => {},
      fetch: async (address, init) => {
        keptWhileSending = pressKept(orders)
        return (fetched as NonNullable<typeof fetched>)(address, init)
      },
    })
    await press.placeOrder(request())
    expect(keptWhileSending).toEqual({ key: 'press-key-00000001', body: JSON.stringify(BODY), signedIn: false, at: FAKE_NOW, lines: LINES })
    expect(isKeptPress(keptWhileSending)).toBe(true)
    // A refusal is an answer: let go (the next press is a new key).
    expect(orders.kept.has(PRESS_STORAGE_KEY)).toBe(false)
    // So is "placed": the attempt takes its place before Stripe is asked, and "paid" leaves nothing.
    const placedThen = rig({ order: [AWAITING], settle: [settled('pending', SETTLE_WORDS.pending)] })
    await placedThen.press.placeOrder(request())
    expect([...placedThen.orders.kept.keys()]).toEqual([ATTEMPT_STORAGE_KEY])
    const paidThen = rig({ order: [PAID_AT_ONCE] })
    await paidThen.press.placeOrder(request())
    expect(paidThen.orders.kept.size).toBe(0)
    // No answer, and "still working" (not an answer), keep it.
    for (const answer of ['no answer', STILL_WORKING] as const) {
      const kept = rig({ order: [answer] })
      await kept.press.placeOrder(request())
      expect(readPress(kept.orders.storage?.()), String(answer)).toMatchObject({ key: 'press-key-00000001', body: JSON.stringify(BODY) })
    }
  })

  it('after a reload with no answer the same press is sent again under the same key, with no new Turnstile token; the order it placed is settled, never paid for unasked', async () => {
    const { press, tab, orders, ordersSent, settlesSent, emptied } = rig({ order: ['no answer', AWAITING], settle: [settled('not_paid', SETTLE_WORDS.not_paid)] })
    expect(await press.placeOrder(request())).toEqual({ kind: 'no_answer' })
    // The reload: a new page, with nothing in memory. It finds the press, and holds the email check until it knows.
    const reloaded = tab()
    expect(reloaded.held()).toBe(true)
    expect(await reloaded.settleAttempt(async () => null)).toEqual({ kind: 'not_paid', message: SETTLE_WORDS.not_paid, cardWords: null })
    const [first, again] = ordersSent()
    expect(again?.address).toBe('/api/v1/shop/orders')
    expect(again?.headers['idempotency-key']).toBe(first?.headers['idempotency-key'])
    expect(again?.body).toBe(first?.body)
    // No live press, so no new token: the Worker answers a key it took from what it stored, and refuses one it never saw.
    expect(first?.headers['turnstile-token']).toBe('turnstile-1')
    expect(again?.headers).not.toHaveProperty('turnstile-token')
    // The order the Worker had placed is settled (its payment was never handed to this page), and nothing is held.
    expect(settlesSent()).toHaveLength(1)
    expect(orders.kept.size).toBe(0)
    expect(emptied).not.toHaveBeenCalled()
    expect(reloaded.held()).toBe(false)
  })

  it('each answer to the press asked about again: paid is that order; a press the Worker never saw is let go without a word; no answer keeps it', async () => {
    // Paid at once (nothing was left to pay): that order, and its own lines leave the bag.
    const paid = rig({ order: ['no answer', PAID_AT_ONCE] })
    await paid.press.placeOrder(request())
    expect(await paid.tab().settleAttempt(async () => null)).toEqual({ kind: 'paid', orderId: 'order-1', token: TOKEN })
    expect(paid.emptied).toHaveBeenCalledWith(LINES)
    expect(paid.orders.kept.size).toBe(0)

    // Never seen (the Worker's gate, 403, nothing written), or a refusal it stored: nothing was placed, nothing to say.
    for (const answer of [NEVER_SEEN, REFUSED, SWITCHED_OFF, refusedWith(403, { reason: 'email_needs_code', message: WEBSITE_WORDS.email_needs_code })]) {
      const gone = rig({ order: ['no answer', answer] })
      await gone.press.placeOrder(request())
      expect(await gone.tab().settleAttempt(async () => null), JSON.stringify(answer)).toEqual({ kind: 'none' })
      expect(gone.orders.kept.size, JSON.stringify(answer)).toBe(0)
      expect(gone.settlesSent()).toHaveLength(0)
    }

    // No answer again, or a fault the Worker answered: nothing is known, so it is kept, and the page says it couldn't reach the checkout.
    for (const answer of ['no answer', { status: 500, body: { ok: false, error: { code: 'INTERNAL', message: 'x' } } }] as const) {
      const still = rig({ order: ['no answer', answer] })
      await still.press.placeOrder(request())
      expect(await still.tab().settleAttempt(async () => null), JSON.stringify(answer)).toEqual({ kind: 'no_answer' })
      expect(still.orders.kept.has(PRESS_STORAGE_KEY)).toBe(true)
    }

    // Still being worked on: asked again 2 seconds apart, then the Worker's words, the press kept.
    const working = rig({ order: ['no answer', STILL_WORKING] })
    await working.press.placeOrder(request())
    expect(await working.tab().settleAttempt(async () => null)).toMatchObject({ kind: 'refused', refusal: { reason: 'still_working' } })
    expect(working.ordersSent()).toHaveLength(1 + 1 + STILL_WORKING_TRIES)
    expect(working.orders.kept.has(PRESS_STORAGE_KEY)).toBe(true)

    // "Payment unconfirmed": nothing can be charged; the wait is kept and the Worker's words shown, as at a press.
    const unconfirmed = rig({ order: ['no answer', refusedWith(502, { reason: 'payment_unconfirmed', message: WEBSITE_WORDS.payment_unconfirmed, orderId: 'order-1' })] })
    await unconfirmed.press.placeOrder(request())
    expect(await unconfirmed.tab().settleAttempt(async () => null)).toMatchObject({ kind: 'refused', refusal: { reason: 'payment_unconfirmed', message: WEBSITE_WORDS.payment_unconfirmed } })
    expect([...unconfirmed.orders.kept.keys()]).toEqual([WAIT_STORAGE_KEY])
  })

  it('an order the reload finds is only ever settled: Stripe is never asked for a payment nobody pressed for', async () => {
    const { press, tab, settlesSent } = rig({ order: ['no answer', placed({ orderId: 'order-1', status: 'pending_payment', payment: { kind: 'payment', clientSecret: 'pi_1_secret_1', amount: '45.00', savedCard: true } })], settle: [settled('not_paid', SETTLE_WORDS.not_paid)] })
    const asked = request({ signedIn: true, loginToken: async () => 'login-1' })
    await press.placeOrder(asked)
    expect((await tab().settleAttempt(async () => 'login-1')).kind).toBe('not_paid')
    // Their saved card was on the payment: the page did not confirm it.
    expect(asked.confirm).not.toHaveBeenCalled()
    expect(settlesSent()).toHaveLength(1)
  })

  it('a signed-in customer’s press is theirs alone to ask about (S2): with nobody signed in nothing is sent or cleared, until it is 25 minutes old', async () => {
    const { press, tab, orders, ordersSent } = rig({ order: ['no answer', PAID_AT_ONCE] })
    await press.placeOrder(request({ signedIn: true, loginToken: async () => 'login-1' }))
    const reloaded = tab()
    expect(await reloaded.settleAttempt(async () => null)).toMatchObject({ kind: 'refused', refusal: { reason: null, message: WORDS.logInAgain } })
    expect(ordersSent()).toHaveLength(1)
    expect(orders.kept.has(PRESS_STORAGE_KEY)).toBe(true)
    // A login the Worker won't take is not an answer about the press either.
    const refused = rig({ order: ['no answer', UNAUTHORISED] })
    await refused.press.placeOrder(request({ signedIn: true, loginToken: async () => 'login-1' }))
    expect(await refused.tab().settleAttempt(async () => 'login-run-out')).toMatchObject({ kind: 'refused', refusal: { message: WORDS.logInAgain } })
    expect(refused.orders.kept.has(PRESS_STORAGE_KEY)).toBe(true)
    // Signed in again: asked about, with their login.
    expect(await reloaded.settleAttempt(async () => 'login-2')).toEqual({ kind: 'paid', orderId: 'order-1', token: TOKEN })
    expect(ordersSent()[1]?.headers.authorization).toBe('Bearer login-2')
    // Too old to matter (the Worker has undone an order nobody could pay for): let go unasked.
    const old = rig({ order: ['no answer', PAID_AT_ONCE] })
    await old.press.placeOrder(request({ signedIn: true, loginToken: async () => 'login-1' }))
    await old.orders.wait?.(LET_GO_AFTER_MS)
    expect(await old.tab().settleAttempt(async () => null)).toEqual({ kind: 'none' })
    expect(old.orders.kept.size).toBe(0)
    expect(old.ordersSent()).toHaveLength(1)
  })

  it('Pay pressed again with the very same body goes again itself under the kept key, with a fresh token (a live press may place the order)', async () => {
    const { press, tab, keysSent, ordersSent } = rig({ order: ['no answer', PAID_AT_ONCE] })
    await press.placeOrder(request())
    // After a reload too: the key is the browser's now, not the page's memory.
    const reloaded = tab()
    expect((await reloaded.placeOrder(request())).kind).toBe('paid')
    expect(keysSent()).toEqual(['press-key-00000001', 'press-key-00000001'])
    expect(ordersSent()[1]?.headers['turnstile-token']).toBe('turnstile-1')
  })

  it('Pay pressed with another body: the kept press is asked about first, and its order, if paid, is the answer (no second order)', async () => {
    const { press, keysSent, ordersSent } = rig({ order: ['no answer', PAID_AT_ONCE] })
    await press.placeOrder(request())
    expect(await press.placeOrder(request({ body: OTHER_BODY }))).toEqual({ kind: 'paid', orderId: 'order-1', token: TOKEN })
    expect(keysSent()).toEqual(['press-key-00000001', 'press-key-00000001'])
    expect(ordersSent().every((sent) => sent.body === JSON.stringify(BODY))).toBe(true)
    // With no answer about it, the new press is not sent either: nothing is placed on top of an order nobody can see.
    const silent = rig({ order: ['no answer'] })
    await silent.press.placeOrder(request())
    expect(await silent.press.placeOrder(request({ body: OTHER_BODY }))).toEqual({ kind: 'no_answer' })
    expect(silent.ordersSent().every((sent) => sent.body === JSON.stringify(BODY))).toBe(true)
  })

  it('anything else kept under the press’s name is no press', () => {
    const whole = { key: 'k', body: '{}', signedIn: false, at: FAKE_NOW, lines: [] }
    expect(isKeptPress(whole)).toBe(true)
    for (const odd of [{ key: '' }, { body: 5 }, { body: '' }, { signedIn: 'no' }, { at: null }, { lines: null }]) expect(isKeptPress({ ...whole, ...odd }), JSON.stringify(odd)).toBe(false)
    for (const kept of ['not json', '{}', 'null', '[]']) expect(readPress({ getItem: () => kept, setItem: () => {}, removeItem: () => {} }), kept).toBeNull()
  })
})

describe('W90b2 item 15: a paid order takes its own lines out of the bag, and no others', () => {
  const input = checkoutInput(ALL_SECTIONS_BAG, { ...NO_FIELDS }, null)
  const ids = (kind: string) => ALL_SECTIONS_BAG.filter((item) => item.kind === kind).map((item) => item.lineId)

  it('the lines the order holds are the lines it sends: the kept ones, and the membership or pass with them', () => {
    const all = { keptBookings: [0], keptEvents: [0], keptProducts: (input.products ?? []).map((_line, index) => index), keptGiftCards: (input.giftCards ?? []).map((_line, index) => index) }
    const sent = orderLines({ input, items: ALL_SECTIONS_BAG, ...all })
    expect(sent.sort()).toEqual(ALL_SECTIONS_BAG.map((item) => item.lineId).sort())
    expect(sent.length).toBeGreaterThan(2)
    // A line the quote left out is not sent, so it is not the order's: it stays in the bag when the order is paid.
    const without = orderLines({ input, items: ALL_SECTIONS_BAG, ...all, keptBookings: [], keptEvents: [] })
    expect(without).not.toEqual(expect.arrayContaining(ids('booking')))
    expect(without).not.toEqual(expect.arrayContaining(ids('event')))
    expect(without).toEqual(expect.arrayContaining(ids('product')))
    // A membership or a pass is the order's when the order names one.
    const withMembership = checkoutInput(WITH_MEMBERSHIP_BAG, { ...NO_FIELDS }, null)
    const membership = WITH_MEMBERSHIP_BAG.filter((item) => item.kind === 'membership').map((item) => item.lineId)
    expect(membership).toHaveLength(1)
    expect(orderLines({ input: withMembership, items: WITH_MEMBERSHIP_BAG, keptBookings: [], keptEvents: [], keptProducts: [], keptGiftCards: [] })).toEqual(membership)
    expect(orderLines({ input: { ...withMembership, membership: null }, items: WITH_MEMBERSHIP_BAG, keptBookings: [], keptEvents: [], keptProducts: [], keptGiftCards: [] })).toEqual([])
  })

  it('every way an order ends paid takes exactly the lines it was sent with: at once, by card, on a later visit, and after a reload', async () => {
    const paidAtOnce = rig({ order: [PAID_AT_ONCE] })
    await paidAtOnce.press.placeOrder(request({ lines: ['a', 'b'] }))
    expect(paidAtOnce.emptied.mock.calls).toEqual([[['a', 'b']]])

    const byCard = rig({ order: [AWAITING], settle: [settled('paid')] })
    await byCard.press.placeOrder(request({ lines: ['c'] }))
    expect(byCard.emptied.mock.calls).toEqual([[['c']]])

    // On a later visit the lines are the attempt's own, as kept: a line added to the bag since is not among them.
    const later = rig({ settle: [settled('paid')] }, keptAttempt({ orderId: 'order-9', key: 'k', token: TOKEN, lines: ['d', 'e'] }))
    await later.press.settleAttempt(async () => null)
    expect(later.emptied.mock.calls).toEqual([[['d', 'e']]])

    const reloaded = rig({ order: ['no answer', PAID_AT_ONCE] })
    await reloaded.press.placeOrder(request({ lines: ['f'] }))
    await reloaded.tab().settleAttempt(async () => null)
    expect(reloaded.emptied.mock.calls).toEqual([[['f']]])

    // An order the reload finds awaiting its payment, that turns out paid (Stripe's notice finished it): the press's own lines.
    const found = rig({ order: ['no answer', AWAITING], settle: [settled('paid')] })
    await found.press.placeOrder(request({ lines: ['g', 'h'] }))
    expect(await found.tab().settleAttempt(async () => null)).toEqual({ kind: 'paid', orderId: 'order-1', token: TOKEN })
    expect(found.emptied.mock.calls).toEqual([[['g', 'h']]])
  })

  it('the bag’s lines are taken out in one place, the bag’s own, and nothing empties the bag any more', () => {
    const files = ['lib/checkout', 'components/modules/checkout', 'components/checkout', 'lib/shop'].flatMap((folder) =>
      readdirSync(path.join(WEB, folder))
        .filter((name) => /\.tsx?$/.test(name) && !/\.(test|stories)\.tsx?$/.test(name))
        .map((name) => `${folder}/${name}`)
    )
    const naming = files.filter((file) => /removePaid\(/.test(readFileSync(path.join(WEB, file), 'utf8')))
    expect(naming).toEqual(['lib/checkout/place-order.ts', 'lib/shop/bag.ts'])
    // In the press: called once, where an order is paid.
    expect(readFileSync(path.join(WEB, 'lib/checkout/place-order.ts'), 'utf8').match(/deps\.removePaid\(/g)).toHaveLength(1)
    for (const file of files) expect(readFileSync(path.join(WEB, file), 'utf8'), file).not.toMatch(/emptyBag/)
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
    expect(bookNowLanding).toBe(confirmationAddress)
  })

  it('W90b2 S5: a guest’s token goes after "#", which never leaves the browser: not in the path, not in the query', () => {
    expect(confirmationAddress('order-1', 'a token/with?odd=signs')).toBe('/checkout/confirmation/order-1#token=a%20token%2Fwith%3Fodd%3Dsigns')
    const address = new URL(confirmationAddress('2f4e9b6c-1d3a-4c5e-8f70-123456789abc', TOKEN), 'https://paddock.test')
    // What a browser sends for it (the request line, and the Referer of what the page asks next) is the address without its fragment.
    const sent = `${address.origin}${address.pathname}${address.search}`
    expect(sent).toBe('https://paddock.test/checkout/confirmation/2f4e9b6c-1d3a-4c5e-8f70-123456789abc')
    expect(sent).not.toContain(TOKEN)
    expect(address.search).toBe('')
    expect(address.hash).toBe(`#token=${TOKEN}`)
    // The page reads it back as it was given.
    expect(decodeURIComponent(new URL(confirmationAddress('order-1', 'a token/with?odd=signs'), 'https://paddock.test').hash.slice('#token='.length))).toBe('a token/with?odd=signs')
  })

  it('W90b2 S5, the belt: Cloudflare’s stored request logs keep nothing after "?" either', () => {
    const wrangler = readFileSync(path.join(WEB, 'wrangler.jsonc'), 'utf8')
    const observability = /"observability": \{[\s\S]*?\n {2}\}/.exec(wrangler)?.[0] ?? ''
    expect(observability).toMatch(/\n {4}"redact_query_string": true,\n/)
    expect(observability).toMatch(/"invocation_logs": true/)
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

  it('WQ153: a membership with nothing to pay today (its card is only saved) is the one case the button reads JOIN NOW', () => {
    const terms = { today: '0.00', recurring: '45.00', billing: 'monthly' as const, renewsFrom: '2026-12-12', minimumMonths: 2 }
    expect(cardSaveOnly({ toPay: '0.00', cardNeeded: true, membershipTerms: terms })).toBe(true)
    // Something to pay today, no membership, or no card asked for at all (Book now): not it.
    expect(cardSaveOnly({ toPay: '45.00', cardNeeded: true, membershipTerms: terms })).toBe(false)
    expect(cardSaveOnly({ toPay: '0.00', cardNeeded: true, membershipTerms: null })).toBe(false)
    expect(cardSaveOnly({ toPay: '0.00', cardNeeded: false, membershipTerms: terms })).toBe(false)
    expect(cardSaveOnly({ toPay: 'lots', cardNeeded: true, membershipTerms: terms })).toBe(false)
    // It is exactly when a wallet's sheet would only save the card.
    for (const toPay of ['0.00', '45.00']) for (const cardNeeded of [true, false]) for (const membershipTerms of [terms, null]) expect(cardSaveOnly({ toPay, cardNeeded, membershipTerms })).toBe(walletFor({ toPay, cardNeeded, membershipTerms })?.mode === 'setup')
    expect([COPY.joinNow, COPY.payNow, COPY.bookNow]).toEqual(['Join Now', 'Pay Now', 'Book now'])
  })

  it('a wallet is the way to pay only while its button can be drawn: otherwise the customer’s usual way', () => {
    const sheet = { mode: 'payment' as const, amount: 4500, toPay: '45.00' }
    const BOTH = ['apple_pay', 'google_pay'] as const
    const here = { wallets: BOTH, cardAsked: true, sheet }
    expect(wayToPay('apple_pay', 'card', here)).toBe('apple_pay')
    expect(wayToPay('google_pay', 'saved_card', here)).toBe('google_pay')
    // WQ128: a wallet this device hasn't can't be the way to pay; the other one still can.
    expect(wayToPay('apple_pay', 'card', { ...here, wallets: ['google_pay'] })).toBe('card')
    expect(wayToPay('google_pay', 'saved_card', { ...here, wallets: [] })).toBe('saved_card')
    expect(wayToPay('google_pay', 'card', { ...here, wallets: ['google_pay'] })).toBe('google_pay')
    // A card asked for and no figure for the sheet: no wallet button could be drawn, so Pay Now must have a card behind it.
    expect(wayToPay('apple_pay', 'card', { ...here, sheet: null })).toBe('card')
    expect(wayToPay('google_pay', 'saved_card', { ...here, sheet: null })).toBe('saved_card')
    // Nothing asked of a card (nothing to pay now): a wallet the device has, chosen earlier, is kept.
    expect(wayToPay('apple_pay', 'card', { wallets: BOTH, cardAsked: false, sheet: null })).toBe('apple_pay')
    // A card, typed in or saved, is never changed.
    expect(wayToPay('card', 'saved_card', { wallets: [], cardAsked: true, sheet: null })).toBe('card')
    expect(wayToPay('saved_card', 'saved_card', { wallets: [], cardAsked: true, sheet: null })).toBe('saved_card')
  })

  it('WQ175, W90d3: only the wallets whose own button says it is here are offered: none until its button has said so, and not one whose button has since said no', () => {
    // Not said yet: none is offered (a wallet is never drawn and then taken away).
    expect(walletsOffered({})).toEqual([])
    expect(walletsOffered({ apple_pay: true, google_pay: true })).toEqual(['apple_pay', 'google_pay'])
    expect(walletsOffered({ apple_pay: false, google_pay: true })).toEqual(['google_pay'])
    expect(walletsOffered({ apple_pay: true, google_pay: false })).toEqual(['apple_pay'])
    expect(walletsOffered({ apple_pay: false, google_pay: false })).toEqual([])
    // One has said and the other hasn't yet: only the one that has.
    expect(walletsOffered({ google_pay: true })).toEqual(['google_pay'])
    expect(walletsOffered({ apple_pay: true })).toEqual(['apple_pay'])
    // Apple Pay first, then Google Pay, as Figma draws them, whichever said first.
    expect(WALLETS).toEqual(['apple_pay', 'google_pay'])
    // A wallet that isn't offered is never the way to pay, so the two can't disagree.
    for (const said of [{}, { apple_pay: false, google_pay: false }, { apple_pay: true, google_pay: false }, { apple_pay: true }]) {
      const offered = walletsOffered(said)
      expect(wayToPay('google_pay', 'card', { wallets: offered, cardAsked: true, sheet: { mode: 'payment', amount: 4500, toPay: '45.00' } })).toBe('card')
    }
    // W90d3: nothing asks another element which wallets the device has (the unseen one that said "Apple Pay is here"
    // on Wayne's iPhone while the button itself drew nothing): the seam has the buttons alone.
    const seamFile = readFileSync(path.join(WEB, 'lib/checkout/payment-seam.ts'), 'utf8')
    const stripeFile = readFileSync(path.join(WEB, 'lib/checkout/stripe.ts'), 'utf8')
    expect(seamFile).not.toMatch(/^\s*wallets: \(\)/m)
    expect(stripeFile.match(/create\('expressCheckout'/g)).toHaveLength(1)
    expect(readFileSync(path.join(WEB, 'components/checkout/Checkout.tsx'), 'utf8')).not.toMatch(/seam\.wallets\(/)
    // The words for the wallet the customer was paying with, gone: said above Pay.
    expect(WORDS.walletGone('Apple Pay')).toBe('Apple Pay isn’t available just now. Nothing has been charged. Please pay by card instead.')
    // The words for a greyed wallet are gone with it, and WQ174's sentence is the page's own.
    expect(Object.keys(COPY)).not.toContain('walletsUnavailable')
    expect(WORDS.cardRefused).toBe('Nothing has been charged. Please try again or use another card.')
    expect(COPY.paymentNotConfirmed).toBe('Your bank didn’t confirm the payment, so nothing has been charged. Please try again or use another card.')
  })

  it('Apple Pay’s recurring request is the membership’s own terms (W89d), managed at /account/membership', () => {
    const terms = { today: '45.00', recurring: '45.00', billing: 'monthly' as const, renewsFrom: '2026-12-12', minimumMonths: 2 }
    const recurring = recurringFor(terms, 'Core - 4 Sessions Membership', 'https://thepaddockwellnessclub.co.uk')
    expect(recurring).toEqual({ description: 'Core - 4 Sessions Membership', amount: 4500, every: 'month', from: '2026-12-12', manageAt: 'https://thepaddockwellnessclub.co.uk/account/membership' })
    expect(recurringFor({ ...terms, billing: 'yearly', recurring: '490.00' }, 'Core', 'https://x.test')).toMatchObject({ amount: 49000, every: 'year' })
    expect(recurringFor(null, 'Core', 'https://x.test')).toBeNull()
    expect(recurringFor(terms, null, 'https://x.test')).toBeNull()
    const asked = applePayOf(recurring as NonNullable<typeof recurring>).recurringPaymentRequest
    expect(asked).toMatchObject({ paymentDescription: 'Core - 4 Sessions Membership', managementURL: 'https://thepaddockwellnessclub.co.uk/account/membership' })
    expect(asked.regularBilling).toMatchObject({ label: 'Core - 4 Sessions Membership', amount: 4500, recurringPaymentIntervalUnit: 'month', recurringPaymentIntervalCount: 1 })
    expect(asked.regularBilling.recurringPaymentStartDate.toISOString()).toBe('2026-12-12T12:00:00.000Z')
  })
})

describe('Stripe’s fields: the look from the tokens, and only a card’s own words from Stripe', () => {
  const look = { fontFamily: 'fontSecondary, "fontSecondary Fallback", sans-serif', fontSize: '14px', fontWeight: '400', fontVariantNumeric: 'lining-nums proportional-nums', color: 'rgb(246, 240, 228)', placeholderColor: 'rgba(246, 240, 228, 0.65)', fontSource: null }

  it('draws what is typed in Text/Primary and the prompt in Text/Muted Primary; a wrong entry keeps its colour', () => {
    const style = styleOf(look)
    expect(style.base).toMatchObject({ color: look.color, fontFamily: look.fontFamily, fontSize: '14px', fontWeight: '400', '::placeholder': { color: look.placeholderColor } })
    // W92x (WQ217): the page's numbers setting, as Stripe's one key for it.
    expect(style.base?.fontVariant).toBe('lining-nums proportional-nums')
    // Stripe's own red never shows: the box and the words beneath it say what is wrong.
    expect(style.invalid).toEqual({ color: look.color })
  })

  it('W129 (WQ462): a field the browser fills in keeps its words in Text/Primary', () => {
    // Stripe takes no fill here (it drops `backgroundColor` without a word): the fill is the box's own, which shows
    // because StripeCardField keeps Stripe's yellow off the element it mounts in (its story holds that).
    expect(styleOf(look).base?.[':-webkit-autofill']).toEqual({ color: look.color })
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
    // Every Elements group made for a wallet's button (a payment's, a card-save's) is for cards only. W90d3: there is no
    // third, the unseen one that only asked which wallets there were.
    const groups = stripe.match(/stripe\.elements\(\{ mode: [^\n]*/g) ?? []
    expect(groups).toHaveLength(2)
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
    expect(figures(withMembershipAnswer(asked(WITH_MEMBERSHIP_BAG)))).toEqual(figures(WITH_MEMBERSHIP_QUOTE))
    expect(memberSessionAnswer(asked(MEMBER_SESSION_BAG))).toEqual(MEMBER_SESSION_QUOTE)
    expect(maxPublicAnswer(asked(MAX_PUBLIC_BAG))).toEqual(MAX_PUBLIC_QUOTE)
    expect(merchAnswer(asked(MERCH_BAG, { deliveryMethod: 'collect', storeCredit: { on: true, amount: '12.00' }, codes: ['WELCOME10', 'PWC-7H3KPKDS'] }))).toEqual(MERCH_QUOTE)
  })

  it('a tick, the store credit, a code, Collect and the postage each change the figures', () => {
    expect(allSectionsAnswer(asked(ALL_SECTIONS_BAG, { postage: 'express' })).checkout?.toPay).toBe('198.00')
    expect(allSectionsAnswer(asked(ALL_SECTIONS_BAG, { deliveryMethod: 'collect' })).checkout?.toPay).toBe('188.00')
    expect(withMembershipAnswer(asked(WITH_MEMBERSHIP_BAG, { credits: { membership: false, sessionPass: true, addOns: true } })).checkout?.toPay).toBe('78.00')
    const paid = memberSessionAnswer(asked(MEMBER_SESSION_BAG, { credits: { membership: false, sessionPass: true, addOns: false } }))
    expect([paid.checkout?.toPay, paid.checkout?.cardNeeded, paid.bookings[0]?.figure]).toEqual(['18.00', true, { credits: 0, money: '18.00' }])
    expect(maxPublicAnswer(asked(MAX_PUBLIC_BAG, { storeCredit: { on: true, amount: '12.00' } })).checkout?.toPay).toBe('63.00')
    expect(merchAnswer(asked(MERCH_BAG, { deliveryMethod: 'collect' })).checkout?.toPay).toBe('45.00')
    expect(merchAnswer(asked(MERCH_BAG, { deliveryMethod: 'collect', codes: ['NOPE'] })).checkout?.codes[0]?.problem?.reason).toBe('not_recognised')
    expect(merchAnswer(asked(MERCH_BAG, { deliveryMethod: 'deliver', postage: 'express' })).checkout?.toPay).toBe('55.00')
  })
})
