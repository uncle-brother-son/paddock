// W90b (W89a plan 3.5; the W89c report's "What W90b must know" 4): the page's own attempt. From the moment the order
// route answers "pending_payment" the order is held (its spaces, and for a guest their new record) until it is settled:
// paid, or cancelled and undone. The page settles its own attempt at once; this keeps what that takes (the order's id,
// the press key it was placed under, a guest's link token, when it was made and the bag lines the order holds). A
// guest's attempt keeps their record until it is undone, so until then their own email reads as "on file" (WQ140): the
// page never runs the email check, or Pay, with one unsettled.
//
// W90b2 (the W90b review's S7, the lead's call): it is kept in this browser's local storage, not the tab's session
// storage, so a closed tab doesn't lose it: the checkout opened again in any tab settles it first. It is the browser's,
// so two tabs see the same one; only one settles it at a time (the press's lock, lib/checkout/place-order.ts). It is let
// go only on a definite answer.
//
// W90b2 (item 10): the press itself is kept the same way from the moment it is sent until the order route answers (its
// key, the body it was for, whose it is, its time and its lines), so a reload with no answer can ask about that same
// press again under its key.
//
// The token opens the order's page, so it is never logged, never put in a message and never sent anywhere but the
// guest's settle and confirmation. Nothing here goes into an address.

export const ATTEMPT_STORAGE_KEY = 'paddock-checkout-attempt'
export const PRESS_STORAGE_KEY = 'paddock-checkout-press'

export type Attempt = {
  orderId: string
  /** The press key (Idempotency-Key) the order was placed under. */
  key: string
  /** A guest's order token; null for a signed-in customer (their login is who). */
  token: string | null
  /** When the page kept it (this browser's clock, epoch milliseconds): what "older than the Worker's own check" is counted from. */
  at: number
  /** The bag lines the order holds, by their ids: taken out of the bag once it is paid, and no others. */
  lines: string[]
}

/** A press sent that the order route has not answered: sent again only as it was, under the same key. */
export type KeptPress = {
  key: string
  /** The order's body as it was sent (JSON text). */
  body: string
  /** Whose it is: the signed-in customer's route (their login is who), or a guest's. */
  signedIn: boolean
  at: number
  lines: string[]
}

/** The little of `Storage` the attempt uses. */
export type AttemptStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

const inMemory = new Map<string, string>()

/** Kept only as long as the page where the browser refuses storage (a private window, storage switched off). */
const MEMORY: AttemptStorage = {
  getItem: (name) => inMemory.get(name) ?? null,
  setItem: (name, value) => void inMemory.set(name, value),
  removeItem: (name) => void inMemory.delete(name),
}

/** This browser's local storage (every tab's, kept when a tab is closed), or memory where the browser refuses it. */
export function browserStorage(): AttemptStorage {
  try {
    return typeof window === 'undefined' ? MEMORY : window.localStorage
  } catch {
    return MEMORY
  }
}

const isText = (value: unknown, most: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= most
const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0
/** Bag line ids (lib/shop/bag.ts: at most 64 characters each; far fewer lines than this in any bag). */
const isLines = (value: unknown): value is string[] => Array.isArray(value) && value.length <= 200 && value.every((line) => isText(line, 64))
const fieldsOf = (value: unknown): Record<string, unknown> | null => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null)

/** An attempt as it must be to be settled: anything else kept there (an older shape, a hand-edited one) is none. */
export function isAttempt(value: unknown): value is Attempt {
  const fields = fieldsOf(value)
  return fields !== null && isText(fields.orderId, 64) && isText(fields.key, 128) && (fields.token === null || isText(fields.token, 200)) && isTime(fields.at) && isLines(fields.lines)
}

/** A kept press as it must be to be sent again (the longest order body is far under this). */
export function isKeptPress(value: unknown): value is KeptPress {
  const fields = fieldsOf(value)
  return fields !== null && isText(fields.key, 128) && isText(fields.body, 200_000) && typeof fields.signedIn === 'boolean' && isTime(fields.at) && isLines(fields.lines)
}

function read(name: string, storage: AttemptStorage): unknown {
  try {
    const kept = storage.getItem(name)
    return kept === null ? null : (JSON.parse(kept) as unknown)
  } catch {
    return null
  }
}

/** True when it was written (storage full or refused: it is this page's only, and the Worker settles it if the page is lost). */
function keep(name: string, value: unknown, storage: AttemptStorage): boolean {
  try {
    storage.setItem(name, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}

function clear(name: string, storage: AttemptStorage): void {
  try {
    storage.removeItem(name)
  } catch {
    // Nothing kept there.
  }
}

/** The attempt kept in this browser, or null. */
export function readAttempt(storage: AttemptStorage = browserStorage()): Attempt | null {
  const kept = read(ATTEMPT_STORAGE_KEY, storage)
  return isAttempt(kept) ? { orderId: kept.orderId, key: kept.key, token: kept.token, at: kept.at, lines: [...kept.lines] } : null
}

/** Keeps the attempt (one at a time: a new order is only ever placed with none unsettled). False: it could not be written. */
export function keepAttempt(attempt: Attempt, storage: AttemptStorage = browserStorage()): boolean {
  return keep(ATTEMPT_STORAGE_KEY, { orderId: attempt.orderId, key: attempt.key, token: attempt.token, at: attempt.at, lines: attempt.lines }, storage)
}

/** Lets the attempt go: it is settled (paid, or not paid and undone), or it is no longer this page's to settle. */
export function clearAttempt(storage: AttemptStorage = browserStorage()): void {
  clear(ATTEMPT_STORAGE_KEY, storage)
}

/** The press sent with no answer yet, or null. */
export function readPress(storage: AttemptStorage = browserStorage()): KeptPress | null {
  const kept = read(PRESS_STORAGE_KEY, storage)
  return isKeptPress(kept) ? { key: kept.key, body: kept.body, signedIn: kept.signedIn, at: kept.at, lines: [...kept.lines] } : null
}

/** Keeps the press, as it is about to be sent (one at a time: a new one takes the last one's place). */
export function keepPress(press: KeptPress, storage: AttemptStorage = browserStorage()): boolean {
  return keep(PRESS_STORAGE_KEY, { key: press.key, body: press.body, signedIn: press.signedIn, at: press.at, lines: press.lines }, storage)
}

/** Lets the press go: the order route answered it, one way or the other. */
export function clearPress(storage: AttemptStorage = browserStorage()): void {
  clear(PRESS_STORAGE_KEY, storage)
}

// --- The wait after "payment_unconfirmed" (W89c2, "What W90b must know" 2).
//
// The Worker couldn't tell whether the payment was started, so the order is held with nothing the page can pay or
// settle (a guest has no token for it). Nothing can be charged, and the automatic check undoes it at 15 minutes; until
// then another Pay would only be refused (a signed-in customer's as "another order is still being paid for", a guest's
// as "this email already has an account", since their held order keeps their record). So the page doesn't ask: it
// shows the Worker's own words again until the time is up. Kept where the attempt is (W90b2: this browser's local
// storage), so another tab waits too.

export const WAIT_STORAGE_KEY = 'paddock-checkout-wait'

/** Until when (epoch milliseconds) Pay isn't sent, and the Worker's words to show meanwhile. */
export type Wait = { until: number; message: string }

export function readWait(storage: AttemptStorage = browserStorage()): Wait | null {
  const fields = fieldsOf(read(WAIT_STORAGE_KEY, storage))
  if (!fields) return null
  const { until, message } = fields
  return typeof until === 'number' && Number.isFinite(until) && isText(message, 500) ? { until, message } : null
}

export function keepWait(wait: Wait, storage: AttemptStorage = browserStorage()): void {
  // Not kept: a press sent meanwhile is refused by the Worker in its own words.
  keep(WAIT_STORAGE_KEY, wait, storage)
}

export function clearWait(storage: AttemptStorage = browserStorage()): void {
  clear(WAIT_STORAGE_KEY, storage)
}

/** What the checkout keeps in this browser: a change to any of them in another tab is this tab's to look at again. */
export const KEPT_STORAGE_KEYS: readonly string[] = [ATTEMPT_STORAGE_KEY, PRESS_STORAGE_KEY, WAIT_STORAGE_KEY]
