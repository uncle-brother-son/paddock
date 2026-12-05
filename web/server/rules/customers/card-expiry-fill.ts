// New in W92d (migration 043; the W92 account plan's lead call L-A15): the expiries of the cards saved before 043.
// From 043 on, every card save writes the card's expiry with it (customers/saved-card.ts, K1: Replace card; orders/
// finalise-order.ts, T2: a reader tap's card, the website's checkout card), so the account's Dashboard can say "Card
// expiring" (L-A14). A card saved before has none. This fills them, a few customers at a time, on the Worker's
// five-minute schedule, after reconcile (server/scheduled.ts):
//
//   off unless ORDER_SWITCH names `card_expiry_fill`: then nothing is read, nothing asked of Stripe, nothing written
//   up to CARD_EXPIRY_FILL_LIMIT (5) customers with a saved card and no expiry, in random order, so a card Stripe can't
//     read (or that has no expiry) never holds up the rest; none started once the fill has taken CARD_EXPIRY_FILL_BUDGET_MS
//   for each: Stripe's payment method read (a read: nothing is sent), its card's expiry kept as 043's CHECK allows
//     (stripe/saved-card.ts, cardExpiryOf), then ONE UPDATE of the two expiry columns, and only while the customer's
//     saved card is still that one and still has no expiry: a card saved meanwhile wrote its own expiry (or none) with
//     it, and is left as it is (`changed`)
//   WQ204 (W92d follow-up): the same UPDATE, from the same read (no other Stripe call), also writes the card's last four
//     and brand, each only where the row has none (null or blank) and Stripe gave one: a value the row holds is never
//     written over. A card saved before the last four was kept (live: 2 of 7 on 5 Dec) then shows on the account.
//   answers what it did with each, and how many saved cards still have none, for the run's log line
//
// Nothing else is written: no other column (the customers table's own trigger stamps updated_at, as on every update of
// a customer), no audit row (the fill records a fact Stripe holds, as the save would have from 043 on). A read that
// fails, or a card with no expiry, writes nothing (its last four and brand included) and is read again by a later run
// (`left` counts it): the run's log names them.
import 'server-only'
import type { Db } from '@/server/db'
import { kindsOn } from '@/server/rules/orders/order-switch'
import type { StripeClient } from '@/server/stripe/client'
import { cardExpiryOf } from '@/server/stripe/saved-card'

/** At most this many customers' cards read from Stripe in one run (L-A15: "a few at a time"). */
export const CARD_EXPIRY_FILL_LIMIT = 5
/**
 * No card is read from Stripe once the fill has taken this long. With 5 reads of at most 10 seconds each (the
 * scheduled run's Stripe limits) a fill could take 50; this keeps it near the lapse sweep's 30 so the scheduled run
 * still ends inside its 5 minutes. A card not reached is still due: the next run reads it.
 */
export const CARD_EXPIRY_FILL_BUDGET_MS = 20_000

export interface CardExpiryFillOptions {
  /** The Worker's ORDER_SWITCH, as the run was handed it. Null or unset: every kind off. Never read from process.env here. */
  orderSwitch: string | null
  limit?: number
  /** No card is read once the fill has taken this long (CARD_EXPIRY_FILL_BUDGET_MS when absent). */
  budgetMs?: number
  /** The clock the budget is counted on (the tests'). */
  now?: () => number
}

/**
 * One customer read this run: `filled` (both expiry columns written, and the last four and brand where the row had none:
 * WQ204), `no_expiry` (Stripe's card has none, or one 043's CHECK
 * wouldn't hold: nothing written), `changed` (their saved card changed, or was given its expiry, since it was read:
 * nothing written), `failed` (Stripe's read failed: nothing written).
 */
export type CardExpiryFillItem = { customerId: string; outcome: 'filled' | 'no_expiry' | 'changed' } | { customerId: string; outcome: 'failed'; error: string }

export interface CardExpiryFillResult {
  /** False when `card_expiry_fill` is off: nothing was read. */
  ran: boolean
  items: CardExpiryFillItem[]
  /** Saved cards with no expiry after the run (later runs read them); 0: the fill is done. */
  left: number
}

/** Saved cards with no expiry, a few, in random order. */
const DUE_SQL = `
SELECT id, saved_payment_method_id FROM customers
WHERE saved_payment_method_id IS NOT NULL AND saved_card_exp_month IS NULL
ORDER BY random()
LIMIT $1::int`

/**
 * The two expiry columns, only while the card is still the one read and still has none. WQ204: and its last four
 * (`$5`) and brand (`$6`), each only where the row has none (null or blank) and Stripe gave one; a value held is kept.
 */
const FILL_SQL = `
UPDATE customers SET saved_card_exp_month = $3::integer, saved_card_exp_year = $4::integer,
       saved_card_last4 = CASE WHEN NULLIF(btrim(saved_card_last4), '') IS NULL AND $5::text IS NOT NULL THEN $5::text ELSE saved_card_last4 END,
       saved_card_brand = CASE WHEN NULLIF(btrim(saved_card_brand), '') IS NULL AND $6::text IS NOT NULL THEN $6::text ELSE saved_card_brand END
WHERE id = $1::uuid AND saved_payment_method_id = $2::text AND saved_card_exp_month IS NULL AND saved_card_exp_year IS NULL
RETURNING id`

/** A value Stripe gave, less the spaces round it; null when it gave none. */
const given = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null)

const LEFT_SQL = 'SELECT count(*)::int AS left FROM customers WHERE saved_payment_method_id IS NOT NULL AND saved_card_exp_month IS NULL'

/** Whether the switch names `card_expiry_fill`. */
export const cardExpiryFillOn = (switchValue: string | undefined | null): boolean => kindsOn(switchValue).has('card_expiry_fill')

const explain = (err: unknown): string => (err instanceof Error ? `${err.name}: ${err.message}` : String(err))

/** One run of the fill. Reads nothing, and asks Stripe nothing, when the kind is off. */
export async function fillCardExpiries(db: Db, stripe: StripeClient, options: CardExpiryFillOptions): Promise<CardExpiryFillResult> {
  if (!cardExpiryFillOn(options.orderSwitch)) return { ran: false, items: [], left: 0 }
  const now = options.now ?? Date.now
  const started = now()
  const budgetMs = options.budgetMs ?? CARD_EXPIRY_FILL_BUDGET_MS
  const due = await db.query<{ id: string; saved_payment_method_id: string }>(DUE_SQL, [options.limit ?? CARD_EXPIRY_FILL_LIMIT])
  const items: CardExpiryFillItem[] = []
  for (const customer of due) {
    if (now() - started >= budgetMs) break
    // A fault on one customer (Stripe's read, or the write) is named and never stops the others.
    try {
      const method = await stripe.paymentMethods.retrieve(customer.saved_payment_method_id)
      const { expMonth, expYear } = cardExpiryOf(method.card)
      if (expMonth === null || expYear === null) {
        items.push({ customerId: customer.id, outcome: 'no_expiry' })
        continue
      }
      // WQ204: the last four and brand from this same read, for a row that has none.
      const written = await db.query<{ id: string }>(FILL_SQL, [customer.id, customer.saved_payment_method_id, expMonth, expYear, given(method.card?.last4), given(method.card?.brand)])
      items.push({ customerId: customer.id, outcome: written.length === 1 ? 'filled' : 'changed' })
    } catch (err) {
      items.push({ customerId: customer.id, outcome: 'failed', error: explain(err) })
    }
  }
  const [count] = await db.query<{ left: number }>(LEFT_SQL)
  return { ran: true, items, left: count?.left ?? 0 }
}
