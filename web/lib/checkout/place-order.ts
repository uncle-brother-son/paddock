import { z } from 'zod'

import type { BagQuoteInput } from '@/contracts/bag'
import { websiteOrderRefusalReasonSchema, type CustomerOrderInput, type GuestOrderInput, type WebsiteOrderRefusalReason } from '@/contracts/website-order'
import { newPressKey } from '@/lib/press-key'
import { removePaid, type BagItem } from '@/lib/shop/bag'

import { ORDER_ADDRESS, settleAddress, TURNSTILE_HEADER } from './api'
import { browserStorage, clearAttempt, clearPress, clearWait, keepAttempt, keepPress, keepWait, readAttempt, readPress, readWait, type Attempt, type AttemptStorage, type KeptPress } from './attempt'
import type { CheckoutFields, PayWith } from './form'
import type { PaymentToConfirm, StripeOutcome } from './payment-seam'
import { PAYMENT_WORDS as WORDS } from './words'

// W90a made the seam; W90b is what it does. Pressing PAY NOW (or BOOK NOW, or the wallet's button) checks the page
// first; once nothing is missing the page calls `placeOrder` with the order as the Worker's order routes take it (W89c,
// W89d: contracts/website-order.ts). Then, in order:
//  1. The press is kept in this browser (attempt.ts) and sent with its key (`Idempotency-Key`) and a fresh Turnstile
//     token. The Worker runs T1: everything priced and checked again, the order written, and (something to pay) its
//     PaymentIntent made, or (a membership with nothing to pay today) a SetupIntent that only saves the card.
//  2. `paid` (nothing was left to pay): the order's lines are taken out of the bag, and the page goes to the confirmation.
//  3. `pending_payment`: the attempt is kept in this browser (attempt.ts), the customer confirms with Stripe in the
//     browser (their card's fields, their saved card, or the wallet's sheet), and whatever Stripe answers, yes or no, the
//     page asks the Worker how it ended (settle), which reads Stripe itself: `paid`, `not_paid` (cancelled and undone:
//     nothing is held, and the next Pay is a new order: W89a plan L2), or `pending` (asked again every 2 seconds for up
//     to 30).
//
// The press key's rules (the W89c2 report, "What W90b must know" 3):
//  - one key a press: kept after no answer, so the same press sent again gets the stored answer and never a second order;
//  - a new key after any answer or refusal (a refusal is stored under its key: the same key would only replay it), and
//    whenever the body changes (the same key with another body is refused);
//  - a press the Worker is still working on (`still_working`) is not an answer: the same key is sent again shortly.
// The bag is changed in one place, when an order is paid, and nowhere else.
//
// W90b2 (the W90b review's fixes):
//  - S1: settle asks for the customer's login before each try (it is renewed while they are with their bank). A login
//    the Worker won't take once Stripe has answered never ends the press as "nothing has been charged": it is asked
//    again like a payment still being confirmed. Those words are only for before anything is sent.
//  - S2: what is kept for a signed-in customer is theirs alone to ask about. With nobody signed in the page asks
//    nothing and clears nothing, and says to log in again; it is let go only on a definite answer, or once it is older
//    than the Worker's own check with a margin (`LET_GO_AFTER_MS`).
//  - S7: the attempt is the browser's, not the tab's, so two tabs hold the same one: one press or settle at a time
//    across them (`PressLock`).
//  - Item 10: a press with no answer is kept across a reload, and asked about again under its key with no new Turnstile
//    token: the Worker answers from what it stored if it took the press, and refuses at its gate if it never saw it, so
//    no order is placed that nobody pressed for.
//  - Item 15: a paid order takes only its own lines out of the bag.

/** The order as the route takes it: the guest's (with their email) or the signed-in customer's. */
export type OrderBody = GuestOrderInput | CustomerOrderInput

/** What the order answered to confirm, and whether it is the customer's own saved card (no card form). */
export type PaymentAsked = PaymentToConfirm & { savedCard: boolean }

/** What the press needs from the page. */
export type PlaceOrderRequest = {
  signedIn: boolean
  body: OrderBody
  /** The bag lines the order holds, by their ids (`orderLines`): taken out of the bag once it is paid, and no others. */
  lines: readonly string[]
  /** A fresh Turnstile token for Pay (action `pay`), or null when none came. */
  turnstileToken: () => Promise<string | null>
  /** The signed-in customer's login token as it is when asked (null: none, or a guest). */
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
 *  - `paid`: the order is paid and its lines taken out of the bag; the page goes to its confirmation (`token`: a guest's link);
 *  - `pending`: the payment is still being confirmed after 30 seconds; the attempt stays kept, and the page goes to the
 *    confirmation's pending state;
 *  - `not_paid`: nothing was taken and nothing is held (`cardWords`: the card's own words, if Stripe gave any);
 *  - `refused`: nothing was placed (or, `payment_unconfirmed`, nothing can be charged), with why; or something kept
 *    for a signed-in customer can't be asked about with nobody signed in (`logInAgain`: nothing sent, nothing cleared);
 *  - `no_answer`: the order route gave no answer; the press is kept to send again as it was;
 *  - `busy`: another press is still running, here or in another tab (the page locks Pay; this is the backstop).
 */
export type PressResult =
  | { kind: 'paid'; orderId: string; token: string | null }
  | { kind: 'pending'; orderId: string; token: string | null; message: string }
  | { kind: 'not_paid'; message: string; cardWords: string | null }
  | { kind: 'refused'; refusal: Refusal }
  | { kind: 'no_answer' }
  /** `otherTab` (W90c): it was another tab of this browser that held the lock, so the page can say so. */
  | { kind: 'busy'; otherTab?: true }

/** The same for what is kept in this browser, settled before anything else; `none`: there was nothing to settle. */
export type SettledAttempt = PressResult | { kind: 'none' }

export type CheckoutPress = {
  placeOrder: (request: PlaceOrderRequest) => Promise<PressResult>
  /**
   * Settles what is kept in this browser, if anything is (the checkout opened again, a reload, a sign-in): an order not
   * yet settled, or a press that had no answer (asked about again under its key). It waits its turn behind another tab.
   */
  settleAttempt: (loginToken: () => Promise<string | null>) => Promise<SettledAttempt>
  /** Whether anything is kept (an attempt, a press with no answer) or the wait after `payment_unconfirmed` is still running: the email check holds off. */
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
/**
 * W90b2 (S2): how old something kept for a signed-in customer must be before it is let go unasked, with nobody signed
 * in. The Worker's automatic check finishes or undoes an order at 15 minutes and runs every 5, so by 25 it has.
 */
export const LET_GO_AFTER_MS = 25 * 60 * 1_000

/**
 * One press, or one settle, at a time across this browser's tabs (W90b2, S7). `wait` false: null at once while another
 * has it (a press never queues behind another: by its turn the bag could be paid for). `wait` true: its turn is waited
 * for (a settle: once the other tab is done there is nothing left to settle; if that tab was closed part way, this one
 * settles).
 */
export type PressLock = <Result>(wait: boolean, run: () => Promise<Result>) => Promise<Result | null>

export const PRESS_LOCK_NAME = 'paddock-checkout-press'

/**
 * The browser's own lock between its tabs (Web Locks), let go by itself when a tab is closed. A browser without it
 * holds only this page's own one-at-a-time rule (the Worker's own rules stand behind either).
 */
export const tabsLock: PressLock = async <Result>(wait: boolean, run: () => Promise<Result>): Promise<Result | null> => {
  const locks: LockManager | undefined = typeof navigator === 'undefined' ? undefined : navigator.locks
  if (!locks) return run()
  let started = false
  try {
    return (await locks.request(PRESS_LOCK_NAME, wait ? {} : { ifAvailable: true }, async (lock) => {
      if (!lock) return null
      started = true
      return run()
    })) as Result | null
  } catch (fault) {
    // The lock itself couldn't be asked for (the browser refuses it here): as a browser without it.
    if (started) throw fault
    return run()
  }
}

export type PressDeps = {
  fetch: (address: string, init: RequestInit) => Promise<Response>
  newKey: () => string
  storage: () => AttemptStorage
  wait: (ms: number) => Promise<void>
  now: () => number
  /** Takes a paid order's lines out of the bag (lib/shop/bag.ts). */
  removePaid: (lines: readonly string[]) => void | Promise<void>
  lock: PressLock
}

const DEPS: PressDeps = {
  fetch: (address, init) => fetch(address, init),
  newKey: newPressKey,
  storage: browserStorage,
  wait: (ms) => new Promise((done) => setTimeout(done, ms)),
  now: () => Date.now(),
  removePaid,
  lock: tabsLock,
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
type ToSend = { signedIn: boolean; body: string; key: string; login: string | null; turnstile: string | null }
type Sent = { kind: 'placed'; placed: Placed } | { kind: 'refused'; refusal: Refusal; status: number } | { kind: 'no_answer' }
type Settled = { kind: 'paid' } | { kind: 'pending'; message: string | null } | { kind: 'not_paid'; message: string | null } | { kind: 'refused'; status: number } | { kind: 'no_answer' }
/** How settling an attempt ended. `gone`: the Worker has no such order for whoever asked: let go, nothing more to ask. */
type Ended = Exclude<PressResult, { kind: 'no_answer' } | { kind: 'busy' }> | { kind: 'gone' }

/** A login the Worker won't take (it has ended, or isn't one): not an answer about the order. */
const notTheirs = (status: number): boolean => status === 401 || status === 403

/** The Worker's answer envelope (`{ ok, data }` or `{ ok: false, error }`); anything else is no answer (a gateway's page, nothing at all). */
const envelopeOf = (answer: unknown): { ok: boolean; data: unknown } | null => (isFields(answer) && typeof answer.ok === 'boolean' ? { ok: answer.ok, data: answer.data } : null)

/** The press machine: one for a checkout page. What it keeps is this browser's (attempt.ts), so a reload finds it. */
export function checkoutPress(given: Partial<PressDeps> = {}): CheckoutPress {
  const deps: PressDeps = { ...DEPS, ...given }
  let busy = false

  const send = async (request: ToSend): Promise<Sent> => {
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
    if (!envelope.ok) return { kind: 'refused', refusal: readRefusal(response.status, answer), status: response.status }
    const placed = placedSchema.safeParse(envelope.data)
    return placed.success ? { kind: 'placed', placed: placed.data } : { kind: 'refused', refusal: ownWords(WORDS.unclear), status: response.status }
  }

  /** Sends the press and, while the Worker is still working on it, the same again 2 seconds apart. */
  const sendThrough = async (request: ToSend): Promise<Sent> => {
    let sent = await send(request)
    for (let tries = 0; tries < STILL_WORKING_TRIES && sent.kind === 'refused' && sent.refusal.reason === 'still_working'; tries += 1) {
      await deps.wait(SETTLE_EVERY_MS)
      sent = await send(request)
    }
    return sent
  }

  /** The customer's login as it is now (Supabase renews one that has run out); null when there is none to read. */
  const loginNow = async (ask: () => Promise<string | null>): Promise<string | null> => {
    try {
      return await ask()
    } catch {
      return null
    }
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

  /** The one place an order is paid for the page: what was kept for it is let go, and its lines taken out of the bag. */
  const paid = async (order: { orderId: string; token: string | null; lines: readonly string[] }): Promise<{ kind: 'paid'; orderId: string; token: string | null }> => {
    const store = deps.storage()
    clearAttempt(store)
    clearPress(store)
    await deps.removePaid(order.lines)
    return { kind: 'paid', orderId: order.orderId, token: order.token }
  }

  /**
   * Settles the attempt to its end: asked at once, then every 2 seconds while it is still being confirmed (or the
   * Worker gives no answer), for up to 30 (W89a plan L21). Paid: its lines leave the bag. Not paid: nothing is held.
   * Still pending after that: the attempt stays kept, so the next visit asks again.
   *
   * S1: a signed-in customer's login is asked for before each try, never read once and kept. `afterStripe`: Stripe has
   * just answered in this press, so the card may be charged: a login that can't be read, or one the Worker won't take,
   * is asked again like a payment still being confirmed, and the press never ends as "nothing has been charged".
   * Settling what an earlier visit kept (`afterStripe` false), such a login ends it at once: nothing more is asked,
   * nothing is cleared, and the page says to log in again.
   */
  const settleToEnd = async (attempt: Attempt, loginToken: () => Promise<string | null>, cardWords: string | null, afterStripe: boolean): Promise<Ended> => {
    const guest = attempt.token !== null
    const started = deps.now()
    let words: string | null = null
    for (;;) {
      const login = guest ? null : await loginNow(loginToken)
      const answer: Settled = guest || login ? await settleOnce(attempt, login) : { kind: 'refused', status: 401 }
      if (answer.kind === 'paid') return paid(attempt)
      if (answer.kind === 'not_paid') {
        clearAttempt(deps.storage())
        return { kind: 'not_paid', message: answer.message ?? WORDS.notPaid, cardWords }
      }
      if (answer.kind === 'refused') {
        if (!notTheirs(answer.status)) {
          // Not found: not this page's order after all (or one undone and gone). The Worker settles what is its own.
          clearAttempt(deps.storage())
          return { kind: 'gone' }
        }
        // Not this login's to ask: kept for when they are signed in again.
        if (!afterStripe) return { kind: 'refused', refusal: ownWords(WORDS.logInAgain) }
      }
      if (answer.kind === 'pending' && answer.message) words = answer.message
      if (deps.now() - started >= SETTLE_FOR_MS) return { kind: 'pending', orderId: attempt.orderId, token: attempt.token, message: words ?? WORDS.stillConfirming }
      await deps.wait(SETTLE_EVERY_MS)
    }
  }

  /** S2: old enough that the Worker's own check has finished or undone it. */
  const oldEnough = (at: number): boolean => deps.now() - at >= LET_GO_AFTER_MS

  /**
   * Item 10: a press that had no answer, asked about again under its key, with no new Turnstile token. If the Worker
   * took the press it answers from what it stored (or says it is still working); if it never saw it, its gate refuses
   * before anything is written. So this finds out what became of the press and never places an order nobody pressed
   * for. Nothing was given to Stripe for it (the page never had its answer), so an order it placed is only settled.
   */
  const askAgain = async (press: KeptPress, loginToken: () => Promise<string | null>): Promise<SettledAttempt> => {
    const store = deps.storage()
    const login = press.signedIn ? await loginNow(loginToken) : null
    if (press.signedIn && !login) {
      // S2: theirs alone to ask about. Nothing asked, nothing cleared, until it is too old to matter.
      if (!oldEnough(press.at)) return { kind: 'refused', refusal: ownWords(WORDS.logInAgain) }
      clearPress(store)
      return { kind: 'none' }
    }
    const sent = await sendThrough({ signedIn: press.signedIn, body: press.body, key: press.key, login, turnstile: null })
    if (sent.kind === 'no_answer') return { kind: 'no_answer' }
    if (sent.kind === 'refused') {
      if (sent.refusal.reason === 'still_working') return { kind: 'refused', refusal: sent.refusal }
      // With no reason of the order's own: a login the Worker won't take, or a fault it answered. Neither says anything
      // of the press, so it stays kept (the gate's own refusals, as the security check's 403, come with their reason).
      if (sent.refusal.reason === null && notTheirs(sent.status)) return { kind: 'refused', refusal: ownWords(WORDS.logInAgain) }
      if (sent.refusal.reason === null && sent.status >= 500) return { kind: 'no_answer' }
      // A definite refusal: nothing was placed (or, `payment_unconfirmed`, nothing can be charged). The press is let go.
      clearPress(store)
      if (sent.refusal.reason !== 'payment_unconfirmed') return { kind: 'none' }
      keepWait({ until: deps.now() + UNCONFIRMED_WAIT_MS, message: sent.refusal.message }, store)
      return { kind: 'refused', refusal: sent.refusal }
    }
    const { orderId, status } = sent.placed
    const token = sent.placed.token ?? null
    if (status === 'paid') return paid({ orderId, token, lines: press.lines })
    const attempt: Attempt = { orderId, key: press.key, token, at: deps.now(), lines: press.lines }
    if (keepAttempt(attempt, store)) clearPress(store)
    const ended = await settleToEnd(attempt, loginToken, null, false)
    // An order the Worker no longer has (undone long since): nothing to say.
    return ended.kind === 'gone' ? { kind: 'none' } : ended
  }

  /**
   * What is kept in this browser, settled before anything else (W89a plan 3.5): an order not yet settled, which until
   * it is undone holds its spaces and, for a guest, their record; or a press that had no answer. `live`: the press
   * about to be sent, which goes again itself under the kept key when it is the very same one.
   */
  const settleKept = async (loginToken: () => Promise<string | null>, live: { body: string; signedIn: boolean } | null): Promise<SettledAttempt> => {
    const store = deps.storage()
    const attempt = readAttempt(store)
    if (attempt) {
      // The press it came from was answered (that is how it was made): one left behind by a page lost in between is let go.
      if (readPress(store)?.key === attempt.key) clearPress(store)
      // S2: a signed-in customer's attempt is theirs alone to settle. With nobody signed in (they logged out, or their
      // login can't be read just now) their payment may still have gone through: nothing is asked and nothing cleared.
      if (attempt.token === null && !(await loginNow(loginToken))) {
        if (!oldEnough(attempt.at)) return { kind: 'refused', refusal: ownWords(WORDS.logInAgain) }
        clearAttempt(store)
        return { kind: 'none' }
      }
      const ended = await settleToEnd(attempt, loginToken, null, false)
      return ended.kind === 'gone' ? { kind: 'refused', refusal: ownWords(WORDS.unclear) } : ended
    }
    const press = readPress(store)
    if (!press) return { kind: 'none' }
    if (live && live.body === press.body && live.signedIn === press.signedIn) return { kind: 'none' }
    return askAgain(press, loginToken)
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

    const body = JSON.stringify(request.body)
    const before = await settleKept(request.loginToken, { body, signedIn: request.signedIn })
    if (before.kind !== 'none' && before.kind !== 'not_paid') return before

    // Kept after no answer: the same press (the same body) goes again under its key. Anything else is a new press.
    const last = readPress(store)
    const again = last !== null && last.body === body && last.signedIn === request.signedIn
    const key = again ? last.key : deps.newKey()
    const turnstile = await request.turnstileToken()
    // A new press with no token would only be refused: nothing is sent. One sent again goes anyway (a key the Worker
    // has seen is answered from its stored answer, with no check).
    if (!turnstile && !again) return { kind: 'refused', refusal: ownWords(WORDS.securityCheck) }
    // Before anything is sent, and with nothing of theirs kept: the one time "nothing has been charged" is said of a login.
    const login = request.signedIn ? await loginNow(request.loginToken) : null
    if (request.signedIn && !login) return { kind: 'refused', refusal: ownWords(WORDS.signInAgain) }

    const lines = [...request.lines]
    // Item 10: kept before it is sent, so a reload while the answer is on its way can still ask about it.
    keepPress({ key, body, signedIn: request.signedIn, at: deps.now(), lines }, store)
    const sent = await sendThrough({ signedIn: request.signedIn, body, key, login, turnstile })
    if (sent.kind === 'no_answer') return { kind: 'no_answer' }
    if (sent.kind === 'refused') {
      // Still being worked on is not an answer: the key stays. Any other refusal is stored under it: a new key next time.
      if (sent.refusal.reason !== 'still_working') clearPress(store)
      if (sent.refusal.reason === 'payment_unconfirmed') keepWait({ until: deps.now() + UNCONFIRMED_WAIT_MS, message: sent.refusal.message }, store)
      return { kind: 'refused', refusal: sent.refusal }
    }
    const { orderId, status, payment } = sent.placed
    const token = sent.placed.token ?? null
    if (status === 'paid') return paid({ orderId, token, lines })

    const attempt: Attempt = { orderId, key, token, at: deps.now(), lines }
    // The press is let go only once the attempt is kept in its place: one or the other is there for a reload.
    if (keepAttempt(attempt, store)) clearPress(store)
    let cardWords: string | null = null
    if (payment?.clientSecret) {
      try {
        cardWords = (await request.confirm({ kind: payment.kind, clientSecret: payment.clientSecret, savedCard: payment.savedCard === true })).cardWords
      } catch {
        cardWords = null
      }
    }
    // Whatever Stripe said, the Worker says how it ended.
    const ended = await settleToEnd(attempt, request.loginToken, cardWords, true)
    return ended.kind === 'gone' ? { kind: 'refused', refusal: ownWords(WORDS.unclear) } : ended
  }

  const alone = async <Result>(wait: boolean, run: () => Promise<Result>): Promise<Result | { kind: 'busy'; otherTab?: true }> => {
    if (busy) return { kind: 'busy' }
    busy = true
    try {
      const result = await deps.lock(wait, run)
      // The lock was another tab's (this page's own press is `busy` above): the page says so (W90c).
      return result === null ? { kind: 'busy', otherTab: true } : result
    } finally {
      busy = false
    }
  }

  return {
    placeOrder: (request) => alone(false, () => press(request)),
    settleAttempt: (loginToken) => alone(true, () => settleKept(loginToken, null)),
    held: () => {
      const store = deps.storage()
      return readAttempt(store) !== null || readPress(store) !== null || waitNow() !== null
    },
    waiting: waitNow,
  }
}

/** The figures the page showed when Pay was pressed (W89a plan 3.2): the Worker refuses as "total changed" when they differ. */
export type Confirmed = { amountDue: string; toPay: string }

/** The lines the order sends, by their place in the quote's input (the lines the last quote kept). */
type KeptLines = { keptBookings: readonly number[]; keptEvents: readonly number[]; keptProducts: readonly number[]; keptGiftCards: readonly number[] }

/**
 * The order's body from the checkout quote's own input and the page's ticks, figures and contact. The lines the last
 * quote left out are not sent (an order never leaves one out: it refuses): `keptBookings` and `keptEvents` say which by
 * their place in the quote's input. A refusal's field paths count the lines as sent here: `pagePath`
 * (lib/checkout/refusals.ts) maps them back with the same lists before they are shown.
 */
export function orderBody(
  args: KeptLines & {
    input: BagQuoteInput
    fields: CheckoutFields
    signedIn: boolean
    confirmed: Confirmed
    /** The way to pay chosen (a wallet is a card to the Worker). */
    payWith: PayWith
  }
): OrderBody {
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

/**
 * W90b2 (item 15): the bag lines the order holds, by their ids: the lines `orderBody` sends, and the membership or
 * pass with them (the order's body names those without a line id; the bag holds one of each at most). Once the order
 * is paid these leave the bag and no others: a line the quote left out stays, and so does one added since.
 */
export function orderLines(args: KeptLines & { input: BagQuoteInput; items: readonly BagItem[] }): string[] {
  const { input, items } = args
  const ids = (lines: readonly { lineId?: string | undefined }[] | undefined, kept: readonly number[]): string[] => kept.flatMap((index) => lines?.[index]?.lineId ?? [])
  const bought = (kind: 'membership' | 'session_pass', sent: unknown): string[] => (sent ? items.filter((item) => item.kind === kind).map((item) => item.lineId) : [])
  return [
    ...ids(input.bookings, args.keptBookings),
    ...ids(input.events, args.keptEvents),
    ...ids(input.products, args.keptProducts),
    ...ids(input.giftCards, args.keptGiftCards),
    ...bought('membership', input.membership),
    ...bought('session_pass', input.sessionPass),
  ]
}
