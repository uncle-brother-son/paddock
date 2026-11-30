// Brief W89c2 (W89c review S6; builder "Noticed" 2): a guest's Stripe customer, deleted once the undo has removed the
// record their website order's T1 made (WQ140), so nobody who never bought keeps their name and email at Stripe.
//  - The undo writes what is owed in its own transaction (`customer.stripe_to_delete`: the record's id, its order and its
//    Stripe customer when the record or the order's pending record knew it), with the removal itself.
//  - Outside any transaction, the press that undid the order deletes it straight after (the order route, settle), and
//    reconcile deletes whatever is still owed on every run (a failure, a Worker that died, the manual close, reconcile's
//    own undo). `customer.stripe_deleted` says it is done.
//  - A DELETE takes no idempotency key at Stripe; deleting twice is safe: "No such customer" counts as done.
//  - A record that never learnt its Stripe customer (made, but not written back: ensureStripeCustomer's deadline) is
//    found by its `supabase_customer_id` tag, only after SEARCH_AFTER_SECONDS (Stripe's search is a little behind).
import 'server-only'
import { audit } from '@/server/audit'
import type { Db } from '@/server/db'
import type { StripeClient } from '@/server/stripe/client'
import { sendOptions, type StripeTiming } from '@/server/stripe/deadline'

/** Stripe's "No such customer" (reader-order.ts's isMissing, here so undo-order.ts can import this file without a cycle). */
const isMissing = (err: unknown): boolean => {
  const failure = err as { statusCode?: number; code?: string } | null
  return failure?.statusCode === 404 || failure?.code === 'resource_missing'
}

export const STRIPE_CUSTOMER_TO_DELETE = 'customer.stripe_to_delete'
export const STRIPE_CUSTOMER_DELETED = 'customer.stripe_deleted'
/** At most this many a reconcile run, oldest first: a Stripe that keeps refusing can't take a run from anything else. */
export const MAX_STRIPE_CUSTOMER_DELETES_PER_RUN = 5
/** A record with no Stripe customer named is searched for only this long after its undo (Stripe's search index lags). */
export const SEARCH_AFTER_SECONDS = 120
/** Owed this long at most: after it, a person reads the `customer.stripe_to_delete` rows (none expected). */
export const OWED_DAYS = 30

export interface OwedStripeCustomer {
  customer_id: string
  order_id: string
  stripe_customer_id: string | null
  searchable: boolean
}

/** What is owed and not yet done, oldest first; with $1, only the order's. Fixed text. */
const OWED_SQL = `
SELECT o.entity_id AS customer_id, o.details->>'orderId' AS order_id, o.details->>'stripeCustomerId' AS stripe_customer_id,
       o.at < now() - make_interval(secs => $3) AS searchable
FROM audit_log o
WHERE o.action = '${STRIPE_CUSTOMER_TO_DELETE}' AND o.entity_type = 'customer'
  AND o.at > now() - make_interval(days => $4)
  AND ($1::text IS NULL OR o.details->>'orderId' = $1::text)
  AND NOT EXISTS (SELECT 1 FROM audit_log d WHERE d.action = '${STRIPE_CUSTOMER_DELETED}' AND d.entity_type = 'customer' AND d.entity_id = o.entity_id)
ORDER BY o.at, o.id
LIMIT $2`

export interface DeleteOptions {
  actor: { type: 'customer' | 'staff' | 'system'; id: string | null }
  requestId: string
  /** Only this order's (the press that undid it); none: everything owed (reconcile). */
  orderId?: string
  limit: number
  timing?: StripeTiming
}

export type DeleteOutcome = { customerId: string; outcome: 'deleted' | 'left'; detail?: string }

const explain = (err: unknown): string => (err instanceof Error ? `${err.name}: ${err.message}` : String(err))

/** One owed record: its Stripe customer (or every one tagged with it) deleted, then the row that says so. */
async function deleteOne(db: Db, stripe: StripeClient, owed: OwedStripeCustomer, options: DeleteOptions): Promise<DeleteOutcome> {
  let ids: string[]
  if (owed.stripe_customer_id) ids = [owed.stripe_customer_id]
  else if (!owed.searchable) return { customerId: owed.customer_id, outcome: 'left', detail: 'not searchable yet' }
  else {
    const found = await stripe.customers.search({ query: `metadata['supabase_customer_id']:'${owed.customer_id}'`, limit: 10 }, sendOptions(options.timing))
    ids = found.data.map((customer) => customer.id)
  }
  const gone: string[] = []
  for (const id of ids) {
    try {
      await stripe.customers.del(id, undefined, sendOptions(options.timing))
    } catch (err) {
      if (!isMissing(err)) throw err
    }
    gone.push(id)
  }
  await db.transaction((tx) =>
    audit.recordAll(tx, [
      {
        actorType: options.actor.type,
        actorId: options.actor.id,
        action: STRIPE_CUSTOMER_DELETED,
        entityType: 'customer',
        entityId: owed.customer_id,
        requestId: options.requestId,
        details: { orderId: owed.order_id, stripeCustomerIds: gone, how: owed.stripe_customer_id ? 'recorded' : 'searched' },
      },
    ])
  )
  return { customerId: owed.customer_id, outcome: 'deleted' }
}

/**
 * Deletes the Stripe customers owed (see the top of the file). Never throws: a failure leaves the row owed for the next
 * reconcile run, and the caller's answer (the order's refusal, settle's) is the same either way.
 */
export async function deleteMadeStripeCustomers(db: Db, stripe: StripeClient, options: DeleteOptions): Promise<DeleteOutcome[]> {
  let owed: OwedStripeCustomer[]
  try {
    owed = await db.query<OwedStripeCustomer>(OWED_SQL, [options.orderId ?? null, options.limit, SEARCH_AFTER_SECONDS, OWED_DAYS])
  } catch {
    return []
  }
  const outcomes: DeleteOutcome[] = []
  for (const row of owed) {
    try {
      outcomes.push(await deleteOne(db, stripe, row, options))
    } catch (err) {
      outcomes.push({ customerId: row.customer_id, outcome: 'left', detail: explain(err) })
    }
  }
  return outcomes
}
