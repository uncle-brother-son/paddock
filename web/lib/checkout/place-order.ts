import { z } from 'zod'

import type { BagQuoteInput } from '@/contracts/bag'
import { websiteOrderRefusalReasonSchema, type CustomerOrderInput, type GuestOrderInput, type WebsiteOrderRefusalReason } from '@/contracts/website-order'
import { emptyBag } from '@/lib/shop/bag'

import { ORDER_ADDRESS, settleAddress, TURNSTILE_HEADER } from './api'
import { clearAttempt, clearWait, keepAttempt, keepWait, readAttempt, readWait, tabStorage, type Attempt, type AttemptStorage } from './attempt'
import type { CheckoutFields, PayWith } from './form'
import type { PaymentToConfirm, StripeOutcome } from './payment-seam'
import { PAYMENT_WORDS as WORDS } from './words'

// W90a made the seam; W90b is what it does. Pressing PAY NOW (or BOOK NOW, or the wallet's button) checks the page
// first; once nothing is missing the page calls `placeOrder` with the order as the Worker's order routes take it (W89c,
// W89d: contracts/website-order.ts). Then, in order:
//  1. The press is sent with its key (`Idempotency-Key`) and a fresh Turnstile token. The Worker runs T1: everything
//     priced and checked again, the order written, and (something to pay) its PaymentIntent made, or (a membership with
//     nothing to pay today) a SetupIntent that only saves the card.
//  2. `paid` (nothing was left to pay): the bag is emptied, and the page goes to the confirmation.
//  3. `pending_payment`: the attempt is kept in the tab (attempt.ts), the customer confirms with Stripe in the browser
//     (their card's fields, their saved card, or the wallet's sheet), and whatever Stripe answers, yes or no, the page
//     asks the Worker how it ended (settle), which reads Stripe itself: `paid`, `not_paid` (cancelled and undone: nothing
//     is held, and the next Pay is a new order: W89a plan L2), or `pending` (asked again every 2 seconds for up to 30).
//
// The press key's rules (the W89c2 report, "What W90b must know" 3):
//  - one key a press: kept after no answer, so the same press sent again gets the stored answer and never a second order;
//  - a new key after any answer or refusal (a refusal is stored under its key: the same key would only replay it), and
//    whenever the body changes (the same key with another body is refused);
//  - a press the Worker is still working on (`still_working`) is not an answer: the same key is sent again shortly.
// The bag is emptied in one place, when an order is paid, and nowhere else.

/** The order as the route takes it: the guest's (with their email) or the signed-in customer's. */
export type OrderBody = GuestOrderInput | CustomerOrderInput

/** What the order answered to confirm, and whether it is the customer's own saved card (no card form). */
export type PaymentAsked = PaymentToConfirm & { savedCard: boolean }

/** What the press needs from the page. */
export type PlaceOrderRequest = {
  signedIn: boolean
  body: OrderBody
  /** A fresh Turnstile token for Pay (action `pay`), or null when none came. */
  turnstileToken: () => Promise<string | null>
  /** The signed-in customer's login token (null: none, or a guest). */
  loginToken: () => Promise<string | null>
  /** Confirms with Stripe in the browser, however the customer is paying. It resolves once Stripe has answered. */
  confirm: (payment: PaymentAsked) => Promise<StripeOutcome>
}

/** Why the Worker refused, and what it is about. `reason` null: nothing the page knows, with the page's own words. */
export type Refusal = {
  reason: WebsiteOrderRefusalReason | null
  /** The Worker's words for a reason the page knows; the page's own for anything else. */
  message: string
  /** `line_unavailable`: the line it is about. */
  line: { kind: string; index: number; lineId: string | null } | null
  /** `details_needed`: each field, by its place in the request as sent. */
  fields: { path: string; reason: string; message: string }[]
  /** `terms_needed`: the ticks missing. */
  ticks: string[]
  /** `code_problem`: each code that can't be used. */
  codes: { code: string; message: string }[]
  /** `total_changed`: what is true now. */
  amountDue: string | null
  toPay: string | null
}

/**
 * What the press came to:
 *  - `paid`: the order is paid and the bag emptied; the page goes to its confirmation (`token`: a guest's link);
 *  - `pending`: the payment is still being confirmed after 30 seconds; the attempt stays kept, and the page goes to the
 *    confirmation's pending state;
 *  - `not_paid`: nothing was taken and nothing is held (`cardWords`: the card's own words, if Stripe gave any);
 *  - `refused`: nothing was placed (or, `payment_unconfirmed`, nothing can be charged), with why;
 *  - `no_answer`: the order route gave no answer; the press is kept to send again as it was;
 *  - `busy`: another press is still running (the page locks Pay; this is the backstop).
 */
export type PressResult =
  | { kind: 'paid'; orderId: string; token: string | null }
  | { kind: 'pending'; orderId: string; token: string | null; message: string }
  | { kind: 'not_paid'; message: string; cardWords: string | null }
  | { kind: 'refused'; refusal: Refusal }
  | { kind: 'no_answer' }
  | { kind: 'busy' }

/** The same for the attempt kept in the tab, settled before anything else; `none`: there was none to settle. */
export type SettledAttempt = Exclude<PressResult, { kind: 'no_answer' }> | { kind: 'none' }

export type CheckoutPress = {
  placeOrder: (request: PlaceOrderRequest) => Promise<PressResult>
  /** Settles the attempt kept in this tab, if there is one (the checkout opened again, a reload). */
  settleAttempt: (loginToken: () => Promise<string | null>) => Promise<SettledAttempt>
  /** Whether an attempt is kept, or the wait after `payment_unconfirmed` is still running: the email check holds off. */
  held: () => boolean
  /** The Worker's words while the wait after `payment_unconfirmed` is running (Pay isn't sent), else null. */
  waiting: () => string | null
}

/** How often, and for how long, the page asks again while a payment is still being confirmed (W89a plan L21). */
export const SETTLE_EVERY_MS = 2_000
export const SETTLE_FOR_MS = 30_000
/** How many more times a press the Worker is still working on is sent, 2 seconds apart, before the page says so. */
export const STILL_WORKING_TRIES = 5
/** After `payment_unconfirmed` the automatic check undoes the order at 15 minutes: the page waits that long. */
export const UNCONFIRMED_WAIT_MS = 15 * 60 * 1_000

export type PressDeps = {
  fetch: (address: string, init: RequestInit) => Promise<Response>
  newKey: () => string
  storage: () => AttemptStorage
  wait: (ms: number) => Promise<void>
  now: () => number
  emptyBag: () => void
}

const DEPS: PressDeps = {
  fetch: (address, init) => fetch(address, init),
  newKey: () => crypto.randomUUID(),
  storage: tabStorage,
  wait: (ms) => new Promise((done) => setTimeout(done, ms)),
  now: () => Date.now(),
  emptyBag,
}

type Fields = Record<string, unknown>
const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value)
const isText = (value: unknown): value is string => typeof value === 'string'

/**
 * The order's answer as the page reads it (contracts/website-order.ts `websiteOrderOutputSchema`), taking only what it
 * uses and letting anything else by, so a page left open over a deploy still reads a newer Worker's answer. A stored
 * answer sent again after 15 minutes has had its client secret taken out (server/http/idempotency.ts): by then the
 * order is settled, so the page settles rather than pays.
 */
const placedSchema = z.object({
  orderId: z.string().min(1).max(64),
  status: z.enum(['paid', 'pending_payment']),
  token: z.string().max(200).optional(),
  payment: z.object({ kind: z.enum(['payment', 'setup']), clientSecret: z.string().optional(), savedCard: z.boolean().optional() }).nullable().optional(),
})

const settledSchema = z.object({ status: z.enum(['paid', 'pending', 'not_paid']), message: z.string().optional() })

const KNOWN_REASONS: ReadonlySet<string> = new Set(websiteOrderRefusalReasonSchema.options)
const knownReason = (reason: unknown): WebsiteOrderRefusalReason | null => (isText(reason) && KNOWN_REASONS.has(reason) ? (reason as WebsiteOrderRefusalReason) : null)

/** A refusal that is about nothing but its words. */
const wordsOnly = (reason: WebsiteOrderRefusalReason | null, message: string): Refusal => ({ reason, message, line: null, fields: [], ticks: [], codes: [], amountDue: null, toPay: null })

/** A refusal in the page's own words (nothing the Worker gave a reason for). */
const ownWords = (message: string): Refusal => wordsOnly(null, message)

const textList = <Row>(value: unknown, read: (row: Fields) => Row | null): Row[] => (Array.isArray(value) ? value.flatMap((row) => (isFields(row) ? (read(row) ?? []) : [])) : [])

/**
 * A refusal as the page shows it. Only a reason the page knows (the contract's) is shown in the Worker's words; any
 * other answer gets the page's own: a refusal it doesn't know as "couldn't place your order", a fault as "can't tell".
 */
export function readRefusal(status: number, answer: unknown): Refusal {
  const error = isFields(answer) && isFields(answer.error) ? answer.error : null
  const details = error && isFields(error.details) ? error.details : null
  const reason = knownReason(details?.reason)
  if (!reason || !error || !details) return ownWords(status >= 500 ? WORDS.unclear : WORDS.cannotPlace)
  const message = isText(details.message) ? details.message : isText(error.message) ? error.message : WORDS.cannotPlace
  const line = isFields(details.line) && isText(details.line.kind) && typeof details.line.index === 'number' ? { kind: details.line.kind, index: details.line.index, lineId: isText(details.line.lineId) ? details.line.lineId : null } : null
  return {
    reason,
    message,
    line,
    fields: textList(details.fields, (row) => (isText(row.path) && isText(row.message) ? { path: row.path, reason: isText(row.reason) ? row.reason : 'invalid', message: row.message } : null)),
    ticks: Array.isArray(details.ticks) ? details.ticks.filter(isText) : [],
    codes: textList(details.codes, (row) => (isText(row.code) && isText(row.message) ? { code: row.code, message: row.message } : null)),
    amountDue: isText(details.amountDue) ? details.amountDue : null,
    toPay: isText(details.toPay) ? details.toPay : null,
  }
}

async function jsonOf(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return null
  }
}

type Placed = z.infer<typeof placedSchema>
type Sent = { kind: 'placed'; placed: Placed } | { kind: 'refused'; refusal: Refusal } | { kind: 'no_answer' }
type Settled = { kind: 'paid' } | { kind: 'pending'; message: string | null } | { kind: 'not_paid'; message: string | null } | { kind: 'refused'; status: number } | { kind: 'no_answer' }

/** The Worker's answer envelope (`{ ok, data }` or `{ ok: false, error }`); anything else is no answer (a gateway's page, nothing at all). */
const envelopeOf = (answer: unknown): { ok: boolean; data: unknown } | null => (isFields(answer) && typeof answer.ok === 'boolean' ? { ok: answer.ok, data: answer.data } : null)

/** The press machine: one for a checkout page, so the key kept after no answer is there for the next press. */
export function checkoutPress(given: Partial<PressDeps> = {}): CheckoutPress {
  const deps: PressDeps = { ...DEPS, ...given }
  /** The press sent last with no answer yet: its key, and the body it was for. */
  let kept: { key: string; body: string } | null = null
  let busy = false

  const send = async (request: { signedIn: boolean; body: string; key: string; login: string | null; turnstile: string | null }): Promise<Sent> => {
    let response: Response
    try {
      response = await deps.fetch(request.signedIn ? ORDER_ADDRESS.customer : ORDER_ADDRESS.guest, {
        method: 'POST',
        cache: 'no-store',
        headers: {
          'content-type': 'application/json',
          'idempotency-key': request.key,
          ...(request.login ? { authorization: `Bearer ${request.login}` } : {}),
          ...(request.turnstile ? { [TURNSTILE_HEADER]: request.turnstile } : {}),
        },
        body: request.body,
      })
    } catch {
      return { kind: 'no_answer' }
    }
    const answer = await jsonOf(response)
    const envelope = envelopeOf(answer)
    if (!envelope) return { kind: 'no_answer' }
    if (!envelope.ok) return { kind: 'refused', refusal: readRefusal(response.status, answer) }
    const placed = placedSchema.safeParse(envelope.data)
    return placed.success ? { kind: 'placed', placed: placed.data } : { kind: 'refused', refusal: ownWords(WORDS.unclear) }
  }

  /** Asks the Worker how the attempt's payment ended. A guest's goes with its token in the body, never the address. */
  const settleOnce = async (attempt: Attempt, login: string | null): Promise<Settled> => {
    const guest = attempt.token !== null
    let response: Response
    try {
      response = await deps.fetch(settleAddress(guest, attempt.orderId), {
        method: 'POST',
        cache: 'no-store',
        headers: { 'content-type': 'application/json', ...(!guest && login ? { authorization: `Bearer ${login}` } : {}) },
        body: JSON.stringify(guest ? { token: attempt.token } : {}),
      })
    } catch {
      return { kind: 'no_answer' }
    }
    const envelope = envelopeOf(await jsonOf(response))
    if (!envelope) return { kind: 'no_answer' }
    if (!envelope.ok) return response.status >= 500 ? { kind: 'no_answer' } : { kind: 'refused', status: response.status }
    const settled = settledSchema.safeParse(envelope.data)
    if (!settled.success) return { kind: 'no_answer' }
    const message = settled.data.message ?? null
    return settled.data.status === 'paid' ? { kind: 'paid' } : { kind: settled.data.status, message }
  }

  /** The one place an order is paid for the page: the attempt let go, and the bag emptied. */
  const paid = (orderId: string, token: string | null): { kind: 'paid'; orderId: string; token: string | null } => {
    clearAttempt(deps.storage())
    deps.emptyBag()
    return { kind: 'paid', orderId, token }
  }

  /**
   * Settles the attempt to its end: asked at once, then every 2 seconds while it is still being confirmed (or the
   * Worker gives no answer), for up to 30 (W89a plan L21). Paid: the bag is emptied. Not paid: nothing is held. Still
   * pending after that: the attempt stays kept, so the next visit asks again.
   */
  const settleToEnd = async (attempt: Attempt, login: string | null, cardWords: string | null): Promise<Exclude<PressResult, { kind: 'no_answer' } | { kind: 'busy' }>> => {
    const started = deps.now()
    let words: string | null = null
    for (;;) {
      const answer = await settleOnce(attempt, login)
      if (answer.kind === 'paid') return paid(attempt.orderId, attempt.token)
      if (answer.kind === 'not_paid') {
        clearAttempt(deps.storage())
        return { kind: 'not_paid', message: answer.message ?? WORDS.notPaid, cardWords }
      }
      if (answer.kind === 'refused') {
        // Not this login's to ask (it has ended): kept for when they are signed in again. Anything else (not found:
        // not this page's order after all) can't be settled from here, so it is let go; the Worker settles it.
        if (answer.status === 401 || answer.status === 403) return { kind: 'refused', refusal: ownWords(WORDS.signInAgain) }
        clearAttempt(deps.storage())
        return { kind: 'refused', refusal: ownWords(WORDS.unclear) }
      }
      if (answer.kind === 'pending' && answer.message) words = answer.message
      if (deps.now() - started >= SETTLE_FOR_MS) return { kind: 'pending', orderId: attempt.orderId, token: attempt.token, message: words ?? WORDS.stillConfirming }
      await deps.wait(SETTLE_EVERY_MS)
    }
  }

  const settleKept = async (loginToken: () => Promise<string | null>): Promise<SettledAttempt> => {
    const attempt = readAttempt(deps.storage())
    if (!attempt) return { kind: 'none' }
    // A signed-in customer's attempt is theirs alone to settle. With nobody signed in now (they logged out, or their
    // login ended) it is no longer this page's: let go, and the Worker settles it (Stripe's notice, or its own check).
    const login = attempt.token === null ? await loginToken() : null
    if (attempt.token === null && !login) {
      clearAttempt(deps.storage())
      return { kind: 'none' }
    }
    return settleToEnd(attempt, login, null)
  }

  /** The wait after `payment_unconfirmed`, while it is running (one that has run out is let go). */
  const waitNow = (): string | null => {
    const store = deps.storage()
    const wait = readWait(store)
    if (!wait) return null
    if (wait.until > deps.now()) return wait.message
    clearWait(store)
    return null
  }

  const press = async (request: PlaceOrderRequest): Promise<PressResult> => {
    const store = deps.storage()
    const waiting = waitNow()
    if (waiting !== null) return { kind: 'refused', refusal: wordsOnly('payment_unconfirmed', waiting) }

    // The page's own attempt first (W89a plan 3.5): until it is undone it holds its spaces and, for a guest, their record.
    const before = await settleKept(request.loginToken)
    if (before.kind !== 'none' && before.kind !== 'not_paid') return before

    const body = JSON.stringify(request.body)
    // Kept after no answer: the same press (the same body) goes again under its key. Anything else is a new press.
    const last = kept
    const again = last !== null && last.body === body
    const key = again ? last.key : deps.newKey()
    const turnstile = await request.turnstileToken()
    // A new press with no token would only be refused: nothing is sent. One sent again goes anyway (a key the Worker
    // has seen is answered from its stored answer, with no check).
    if (!turnstile && !again) return { kind: 'refused', refusal: ownWords(WORDS.securityCheck) }
    const login = request.signedIn ? await request.loginToken() : null
    if (request.signedIn && !login) return { kind: 'refused', refusal: ownWords(WORDS.signInAgain) }

    kept = { key, body }
    let sent = await send({ signedIn: request.signedIn, body, key, login, turnstile })
    for (let tries = 0; tries < STILL_WORKING_TRIES && sent.kind === 'refused' && sent.refusal.reason === 'still_working'; tries += 1) {
      await deps.wait(SETTLE_EVERY_MS)
      sent = await send({ signedIn: request.signedIn, body, key, login, turnstile })
    }
    if (sent.kind === 'no_answer') return { kind: 'no_answer' }
    if (sent.kind === 'refused') {
      // Still being worked on is not an answer: the key stays. Any other refusal is stored under it: a new key next time.
      if (sent.refusal.reason !== 'still_working') kept = null
      if (sent.refusal.reason === 'payment_unconfirmed') keepWait({ until: deps.now() + UNCONFIRMED_WAIT_MS, message: sent.refusal.message }, store)
      return { kind: 'refused', refusal: sent.refusal }
    }
    kept = null
    const { orderId, status, payment } = sent.placed
    const token = sent.placed.token ?? null
    if (status === 'paid') return paid(orderId, token)

    const attempt: Attempt = { orderId, key, token }
    keepAttempt(attempt, store)
    let cardWords: string | null = null
    if (payment?.clientSecret) {
      try {
        cardWords = (await request.confirm({ kind: payment.kind, clientSecret: payment.clientSecret, savedCard: payment.savedCard === true })).cardWords
      } catch {
        cardWords = null
      }
    }
    // Whatever Stripe said, the Worker says how it ended.
    return settleToEnd(attempt, login, cardWords)
  }

  const alone = async <Result>(run: () => Promise<Result>): Promise<Result | { kind: 'busy' }> => {
    if (busy) return { kind: 'busy' }
    busy = true
    try {
      return await run()
    } finally {
      busy = false
    }
  }

  return {
    placeOrder: (request) => alone(() => press(request)),
    settleAttempt: (loginToken) => alone(() => settleKept(loginToken)),
    held: () => readAttempt(deps.storage()) !== null || waitNow() !== null,
    waiting: waitNow,
  }
}

/** The figures the page showed when Pay was pressed (W89a plan 3.2): the Worker refuses as "total changed" when they differ. */
export type Confirmed = { amountDue: string; toPay: string }

/**
 * The order's body from the checkout quote's own input and the page's ticks, figures and contact. The lines the last
 * quote left out are not sent (an order never leaves one out: it refuses): `keptBookings` and `keptEvents` say which by
 * their place in the quote's input. A refusal's field paths count the lines as sent here: `pagePath`
 * (lib/checkout/refusals.ts) maps them back with the same lists before they are shown.
 */
export function orderBody(args: {
  input: BagQuoteInput
  fields: CheckoutFields
  signedIn: boolean
  confirmed: Confirmed
  keptBookings: readonly number[]
  keptEvents: readonly number[]
  keptProducts: readonly number[]
  keptGiftCards: readonly number[]
  /** The way to pay chosen (a wallet is a card to the Worker). */
  payWith: PayWith
}): OrderBody {
  const { input, fields, signedIn, confirmed } = args
  // The quote's own fields but its `mode` and the bag's `promoCode` (the checkout's codes are `codes`).
  const { membership, sessionPass, postageMethod, delivery, credits, storeCredit, codes, buyer } = input
  const rest = {
    ...(membership ? { membership } : {}),
    ...(sessionPass ? { sessionPass } : {}),
    ...(postageMethod ? { postageMethod } : {}),
    ...(delivery ? { delivery } : {}),
    ...(credits ? { credits } : {}),
    ...(storeCredit ? { storeCredit } : {}),
    ...(codes ? { codes } : {}),
    ...(buyer ? { buyer } : {}),
  }
  const pick = <Line>(lines: readonly Line[] | undefined, kept: readonly number[]): Line[] => kept.flatMap((index) => (lines?.[index] ? [lines[index]] : []))
  const agreed = { terms: fields.agreed.terms, safety: fields.agreed.safety, eventWaiver: fields.agreed.eventWaiver, membership: fields.agreed.membership }
  const contact = { ...(fields.phone.trim() ? { phone: fields.phone.trim().slice(0, 40) } : {}), emailNews: fields.emailNews, textNews: fields.textNews }
  // W90b: "Save this card" is the typed card's tick: a wallet or the saved card never sends it, so the wallet's payment
  // keeps its card only for a membership, as its button's Elements are made (lib/checkout/stripe.ts).
  const saveCard = args.payWith === 'card' && fields.saveCard
  const shared = {
    ...rest,
    bookings: pick(input.bookings, args.keptBookings),
    events: pick(input.events, args.keptEvents),
    products: pick(input.products, args.keptProducts),
    giftCards: pick(input.giftCards, args.keptGiftCards),
    agreed,
    confirmed,
  }
  if (signedIn) return { ...shared, payWith: args.payWith === 'saved_card' ? 'saved_card' : 'card', saveCard, contact }
  return { ...shared, payWith: 'card', saveCard, contact: { email: fields.email.trim().slice(0, 320), ...contact } }
}
