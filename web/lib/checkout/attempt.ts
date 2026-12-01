// W90b (W89a plan 3.5; the W89c report's "What W90b must know" 4): the page's own attempt. From the moment the order
// route answers "pending_payment" the order is held (its spaces, and for a guest their new record) until it is settled:
// paid, or cancelled and undone. The page settles its own attempt at once; this keeps what that takes (the order's id,
// the press key it was placed under, and a guest's link token) in the tab's session storage, so a reload, or coming
// back to the checkout in the same tab, settles it first. A guest's attempt keeps their record until it is undone, so
// until then their own email reads as "on file" (WQ140): the page never runs the email check, or Pay, with one unsettled.
// A closed tab is the Worker's: Stripe's notice finishes a payment that went through, and the automatic check undoes
// the rest at 15 minutes.
//
// The token opens the order's page, so it is never logged, never put in a message and never sent anywhere but the
// guest's settle and confirmation.

export const ATTEMPT_STORAGE_KEY = 'paddock-checkout-attempt'

export type Attempt = {
  orderId: string
  /** The press key (Idempotency-Key) the order was placed under. */
  key: string
  /** A guest's order token; null for a signed-in customer (their login is who). */
  token: string | null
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

/** The tab's session storage, or memory where the browser refuses it. */
export function tabStorage(): AttemptStorage {
  try {
    return typeof window === 'undefined' ? MEMORY : window.sessionStorage
  } catch {
    return MEMORY
  }
}

const isText = (value: unknown, most: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= most

/** An attempt as it must be to be settled: anything else kept there (an older shape, a hand-edited one) is none. */
export function isAttempt(value: unknown): value is Attempt {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const fields = value as Record<string, unknown>
  return isText(fields.orderId, 64) && isText(fields.key, 128) && (fields.token === null || isText(fields.token, 200))
}

/** The attempt kept in this tab, or null. */
export function readAttempt(storage: AttemptStorage = tabStorage()): Attempt | null {
  try {
    const kept = storage.getItem(ATTEMPT_STORAGE_KEY)
    if (kept === null) return null
    const parsed: unknown = JSON.parse(kept)
    return isAttempt(parsed) ? { orderId: parsed.orderId, key: parsed.key, token: parsed.token } : null
  } catch {
    return null
  }
}

/** Keeps the attempt (one at a time: a new order is only ever placed with none unsettled). */
export function keepAttempt(attempt: Attempt, storage: AttemptStorage = tabStorage()): void {
  try {
    storage.setItem(ATTEMPT_STORAGE_KEY, JSON.stringify({ orderId: attempt.orderId, key: attempt.key, token: attempt.token }))
  } catch {
    // Storage full or refused: the attempt is this page's only, and the Worker settles it if the page is lost.
  }
}

/** Lets the attempt go: it is settled (paid, or not paid and undone), or it is no longer this page's to settle. */
export function clearAttempt(storage: AttemptStorage = tabStorage()): void {
  try {
    storage.removeItem(ATTEMPT_STORAGE_KEY)
  } catch {
    // Nothing kept there.
  }
}

// --- The wait after "payment_unconfirmed" (W89c2, "What W90b must know" 2).
//
// The Worker couldn't tell whether the payment was started, so the order is held with nothing the page can pay or
// settle (a guest has no token for it). Nothing can be charged, and the automatic check undoes it at 15 minutes; until
// then another Pay would only be refused (a signed-in customer's as "another order is still being paid for", a guest's
// as "this email already has an account", since their held order keeps their record). So the page doesn't ask: it
// shows the Worker's own words again until the time is up.

export const WAIT_STORAGE_KEY = 'paddock-checkout-wait'

/** Until when (epoch milliseconds) Pay isn't sent, and the Worker's words to show meanwhile. */
export type Wait = { until: number; message: string }

export function readWait(storage: AttemptStorage = tabStorage()): Wait | null {
  try {
    const kept = storage.getItem(WAIT_STORAGE_KEY)
    if (kept === null) return null
    const parsed: unknown = JSON.parse(kept)
    if (typeof parsed !== 'object' || parsed === null) return null
    const { until, message } = parsed as Record<string, unknown>
    return typeof until === 'number' && Number.isFinite(until) && isText(message, 500) ? { until, message } : null
  } catch {
    return null
  }
}

export function keepWait(wait: Wait, storage: AttemptStorage = tabStorage()): void {
  try {
    storage.setItem(WAIT_STORAGE_KEY, JSON.stringify(wait))
  } catch {
    // Not kept: a press sent meanwhile is refused by the Worker in its own words.
  }
}

export function clearWait(storage: AttemptStorage = tabStorage()): void {
  try {
    storage.removeItem(WAIT_STORAGE_KEY)
  } catch {
    // Nothing kept there.
  }
}
