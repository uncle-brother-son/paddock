// Brief W92j (Q-A6 / WQ238): the Stripe customer's email, kept in step with the record's after a change of email
// (customer/email-change.ts), by the pattern of orders/made-customer-stripe.ts:
//  - the change's own audit row (`customer.email_changed`, written in the change's transaction, with the change's id)
//    is the record written first: what is owed is read from it, never from the request;
//  - outside any transaction, the press that made the change sends the update straight after it commits, under a key
//    from the customer's id and the change's; reconcile's scheduled run sends whatever is still owed (Stripe gave no
//    clear answer, the Worker died, a sign-in's mend, which sends nothing itself). `customer.stripe_email_updated` says
//    it is settled: done, or refused by Stripe for good (no such customer, an address Stripe won't take), which is
//    recorded with Stripe's words and never sent again;
//  - what is owed is only ever the address the record holds NOW: a change the record has since moved on from is never
//    sent, so a late send can't put an older address back over a newer one. The Stripe customer is the record's own, as
//    it names it now;
//  - a later send is a request of its own (the change's key and the sender's request id), as a membership step's is
//    (memberships/left.ts, stepKey): Stripe keeps a 500 against a key and answers every repeat of that key with it, so
//    the first key alone could never settle. Sending the same address twice changes nothing.
// No money moves here. Stripe's own emails to customers are off (W42), so the address matters for a person reading
// Stripe's dashboard and for anything Stripe is later asked to send.
//
// Kept apart from email-change.ts so reconcile.ts can import this file without reaching the customer's own rules.
import 'server-only'
import { audit } from '@/server/audit'
import type { Db } from '@/server/db'
import { stripeIdempotencyKey } from '@/server/http/idempotency'
import type { StripeClient } from '@/server/stripe/client'
import { NoTimeLeft, sendOptions, type StripeTiming } from '@/server/stripe/deadline'
import { readStripeFailure } from '@/server/stripe/outcome'

/** A customer's email changed: written by email-change.ts in the change's transaction. Its details name the change's id and the new address. */
export const EMAIL_CHANGED_ACTION = 'customer.email_changed'
/** The change's Stripe update is settled: `outcome` `updated`, or `refused` with Stripe's words in `detail`. */
export const STRIPE_EMAIL_UPDATED_ACTION = 'customer.stripe_email_updated'
/** At most this many a reconcile run, oldest first: a Stripe that keeps failing can't take a run from anything else. */
export const MAX_STRIPE_EMAILS_PER_RUN = 5
/** Owed this long at most: after it, a person reads the `customer.email_changed` rows with no settled row (none expected). */
export const STRIPE_EMAIL_OWED_DAYS = 30

interface OwedStripeEmail {
  customer_id: string
  change_id: string
  stripe_customer_id: string
  email: string
}

/**
 * What is owed and not yet settled, oldest first; with $1, only that customer's. A change is owed while the record
 * still holds the address it wrote (in any case) and names a Stripe customer, and no settled row names the change.
 * Fixed text.
 */
const OWED_SQL = `
SELECT o.entity_id AS customer_id, o.details->>'changeId' AS change_id, c.stripe_customer_id, c.email
FROM audit_log o
JOIN customers c ON c.id::text = o.entity_id
WHERE o.action = '${EMAIL_CHANGED_ACTION}' AND o.entity_type = 'customer'
  AND o.at > now() - make_interval(days => $3)
  AND ($1::text IS NULL OR o.entity_id = $1::text)
  AND o.details->>'changeId' IS NOT NULL
  AND COALESCE(btrim(c.stripe_customer_id), '') <> ''
  AND lower(btrim(c.email)) = lower(btrim(o.details->>'to'))
  AND NOT EXISTS (SELECT 1 FROM audit_log d WHERE d.action = '${STRIPE_EMAIL_UPDATED_ACTION}' AND d.entity_type = 'customer' AND d.entity_id = o.entity_id
                     AND d.details->>'changeId' = o.details->>'changeId')
ORDER BY o.at, o.id
LIMIT $2`

export interface SendEmailsOptions {
  actor: { type: 'customer' | 'staff' | 'system'; id: string | null }
  requestId: string
  /** Only this customer's (the press that changed it); none: everything owed (reconcile). */
  customerId?: string
  /** The change this press made itself: its send is the change's first, under the change's own key. */
  madeNow?: string
  limit: number
  timing?: StripeTiming
}

export type SendEmailOutcome = { customerId: string; changeId: string; outcome: 'updated' | 'refused' | 'left'; detail?: string }

const explain = (err: unknown): string => (err instanceof Error ? `${err.name}: ${err.message}` : String(err))

/**
 * The key a send carries: from the customer's id and the change's, both written before the call. `attempt` (the
 * sender's request id) makes a later send a request of its own (see the top of the file).
 */
export function stripeEmailKey(customerId: string, changeId: string, attempt?: string): string {
  const key = stripeIdempotencyKey(customerId, `email.${changeId}`)
  return attempt ? `${key}:${attempt}` : key
}

/** One owed change: the Stripe customer given the record's address, then the row that says how it ended. */
async function sendOne(db: Db, stripe: StripeClient, owed: OwedStripeEmail, options: SendEmailsOptions): Promise<SendEmailOutcome> {
  const about = { customerId: owed.customer_id, changeId: owed.change_id }
  const key = stripeEmailKey(owed.customer_id, owed.change_id, owed.change_id === options.madeNow ? undefined : options.requestId)
  let refused: string | null = null
  try {
    await stripe.customers.update(owed.stripe_customer_id, { email: owed.email.trim() }, sendOptions(options.timing, { idempotencyKey: key }))
  } catch (err) {
    // Not sent (no time left), or no clear answer: still owed, and the next run sends it again.
    if (err instanceof NoTimeLeft) return { ...about, outcome: 'left', detail: err.message }
    const failure = readStripeFailure(err)
    if (failure.outcome !== 'definite') return { ...about, outcome: 'left', detail: explain(err) }
    refused = failure.message
  }
  await db.transaction((tx) =>
    audit.record(tx, {
      actorType: options.actor.type,
      actorId: options.actor.id,
      action: STRIPE_EMAIL_UPDATED_ACTION,
      entityType: 'customer',
      entityId: owed.customer_id,
      requestId: options.requestId,
      details: { changeId: owed.change_id, stripeCustomerId: owed.stripe_customer_id, outcome: refused === null ? 'updated' : 'refused', ...(refused === null ? {} : { detail: refused }) },
    })
  )
  return refused === null ? { ...about, outcome: 'updated' } : { ...about, outcome: 'refused', detail: refused }
}

/**
 * Gives Stripe the addresses owed (see the top of the file). Never throws: a failure leaves the change owed for the
 * next reconcile run, and the caller's answer (the change is made) is the same either way. `stripe` may be a maker,
 * called only when something is owed (the press, which would otherwise make a client for nothing).
 */
export async function sendOwedStripeEmails(db: Db, stripe: StripeClient | (() => StripeClient), options: SendEmailsOptions): Promise<SendEmailOutcome[]> {
  let owed: OwedStripeEmail[]
  let client: StripeClient
  try {
    owed = await db.query<OwedStripeEmail>(OWED_SQL, [options.customerId ?? null, options.limit, STRIPE_EMAIL_OWED_DAYS])
    if (owed.length === 0) return []
    client = typeof stripe === 'function' ? stripe() : stripe
  } catch {
    return []
  }
  const outcomes: SendEmailOutcome[] = []
  for (const row of owed) {
    try {
      outcomes.push(await sendOne(db, client, row, options))
    } catch (err) {
      outcomes.push({ customerId: row.customer_id, changeId: row.change_id, outcome: 'left', detail: explain(err) })
    }
  }
  return outcomes
}
