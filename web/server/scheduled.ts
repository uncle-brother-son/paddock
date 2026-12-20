// The schedule (W03-plan 2.5, brief W12 item 4): Cloudflare runs the Worker's `scheduled` handler every 5
// minutes (wrangler.jsonc "triggers"), and it runs reconcile inside the Worker, with no HTTP hop and no new
// secret: the database comes from the Hyperdrive binding and Stripe from the Worker's own secret, both read
// from the handler's `env` (OpenNext copies env into process.env only inside its fetch handler, which a
// scheduled run doesn't go through). custom-worker.ts, the Worker's entry point, wraps OpenNext's generated
// fetch handler with this, as OpenNext documents for a custom worker.
import 'server-only'
import { createDb, type Db } from '@/server/db'
import { createPostgresDriver } from '@/server/db/postgres-driver'
import { klaviyoClient, klaviyoKey, type KlaviyoClient } from '@/server/klaviyo/client'
import { emailSettings, resendSender, type EmailEnv } from '@/server/email/resend'
import { pruneClientSecrets } from '@/server/http/idempotency'
import { lapseSweep } from '@/server/rules/bookings/lapse-sweep'
import { finishClosedAccounts } from '@/server/rules/customer/closed-accounts'
import { fillCardExpiries } from '@/server/rules/customers/card-expiry-fill'
import { queueClubEmails } from '@/server/rules/email/club-emails'
import { drainOutbox, type EmailSender } from '@/server/rules/email/drain'
import { queueDueEmails } from '@/server/rules/email/due-emails'
import { queueDueReminders } from '@/server/rules/email/reminders'
import { runKlaviyo } from '@/server/rules/klaviyo/run'
import { reconcile, SCHEDULED_LIMITS, type ReconcileResult } from '@/server/rules/orders/reconcile'
import { createStripeClient, ORDER_STRIPE_LIMITS, type StripeClient } from '@/server/stripe/client'

/**
 * What the scheduled handler reads from the Worker's bindings and secrets. W89f: and the email settings
 * (server/email/resend.ts: RESEND_API_KEY, EMAIL_FROM, EMAIL_REPLY_TO, STAFF_ORDERS_EMAIL, EMAIL_SITE_URL,
 * LINK_SIGNING_SECRET), read from here because a scheduled run has no process.env.
 */
export interface ScheduledEnv extends EmailEnv {
  HYPERDRIVE?: { connectionString: string }
  STRIPE_SECRET_KEY?: string
  /**
   * W42a: the switch secret, for `card_moves` on an order the run finalises (orders/finalise-order.ts). Unset: off.
   * W43: and for `lapse_sweep`, which turns the run's lapse sweep on (rules/bookings/lapse-sweep.ts).
   * W92d: and for `card_expiry_fill`, which turns the run's card-expiry fill on (rules/customers/card-expiry-fill.ts).
   */
  ORDER_SWITCH?: string
  /** W134 (WQ484): the club's Stripe Terminal location, so reconcile can tell the reader to stop asking for a payment it cancels. */
  TERMINAL_LOCATION_ID?: string
  /** W106: Klaviyo's private key (rules/klaviyo/run.ts). Unset: nothing is sent to Klaviyo or read from it. */
  KLAVIYO_PRIVATE_KEY?: string
}

export interface ScheduledController {
  scheduledTime: number
  cron?: string
}

export interface ScheduledContext {
  waitUntil(promise: Promise<unknown>): void
}

export interface ScheduledDeps {
  openDb(connectionString: string): Db
  stripe(secretKey: string): StripeClient
  /** One JSON line per run to the Worker's logs (Workers Logs are on in wrangler.jsonc). */
  log(entry: Record<string, unknown>): void
  reconcile: typeof reconcile
  /** W43: the lapse sweep, run before reconcile. */
  lapseSweep: typeof lapseSweep
  /** W89f: the email sender for the outbox's run (none: the outbox isn't sent from here). */
  emailSender?: (apiKey: string) => EmailSender
  /** W92d (043, L-A15): the card-expiry fill, run after reconcile (none: not run from here). */
  cardExpiryFill?: typeof fillCardExpiries
  /** W92o (047): what closed accounts still need, run after the fill (none: not run from here). */
  closedAccounts?: typeof finishClosedAccounts
  /** W92p (049, WQ261): the booking reminders due, written just before the outbox is sent (none: not run from here). */
  reminders?: typeof queueDueReminders
  /** W104 (053): the customers' emails owed by a date or by what has happened, written after the reminders (none: not run from here). */
  dueEmails?: typeof queueDueEmails
  /** W104 (053): and the club's own: the next day's summary, what needs a person, new bookings (none: not run from here). */
  clubEmails?: typeof queueClubEmails
  /** W106 (054): Klaviyo's part, last of all (none: not run from here), and the client it is given. */
  klaviyo?: typeof runKlaviyo
  klaviyoClient?: (apiKey: string) => KlaviyoClient
}

/** W89f: how many owed emails one run sends at most, and for how long (the rest are the next run's). */
export const SCHEDULED_EMAIL_LIMIT = 50
export const SCHEDULED_EMAIL_BUDGET_MS = 60_000

export const SCHEDULED_DEPS: ScheduledDeps = {
  openDb: (connectionString) => createDb(createPostgresDriver(connectionString)),
  // The order's limits: 10 s a call, no SDK retries (a scheduled run has no Retool limit, but a hung call
  // would hold up every item after it).
  stripe: (secretKey) => createStripeClient(secretKey, ORDER_STRIPE_LIMITS),
  log: (entry) => console.log(JSON.stringify(entry)),
  reconcile,
  lapseSweep,
  emailSender: (apiKey) => resendSender({ apiKey }),
  cardExpiryFill: fillCardExpiries,
  closedAccounts: finishClosedAccounts,
  reminders: queueDueReminders,
  dueEmails: queueDueEmails,
  clubEmails: queueClubEmails,
  klaviyo: runKlaviyo,
  klaviyoClient: (apiKey) => klaviyoClient({ apiKey }),
}

/**
 * One scheduled run: reconcile as the system, within SCHEDULED_LIMITS, then a log line with the counts.
 * A missing binding or secret is logged and the run does nothing (nothing can be checked without them).
 *
 * W43: before reconcile, the lapse sweep (payment-needed bookings past their deadline are cancelled), when the switch
 * the handler was given names `lapse_sweep`. It is handed the switch from `env`, as reconcile is. It logs a line when
 * it found anything, and a fault in it is logged and never stops reconcile.
 *
 * W92d (043, L-A15): after reconcile, the card-expiry fill (the expiries of cards saved before 043, read from Stripe a
 * few customers at a time), when the switch names `card_expiry_fill`, with reconcile's Stripe client. It logs a line
 * when it read anything, and a fault in it is logged and never stops the run.
 *
 * W92o (047): then the closed accounts: a login that couldn't be removed when its account was closed, the name of each
 * closed account that nothing is owed on either way (customer/closed-accounts.ts), and W92o3, 90 days after the close, the
 * addresses its customer had before (customer/old-addresses.ts). No switch: an account closed while
 * `customer_close` was on is finished after it is off. It logs a line when it did anything or something failed (an account
 * that only waits is no line), and a fault in it is logged and never stops the run.
 *
 * W92p (049, WQ261): last, just before the outbox is sent, the booking reminders due (rules/email/reminders.ts), when the
 * switch names `booking_reminders`, so each goes in the same run that owes it. It logs a line when it wrote any, and a
 * fault in it is logged and never stops the run.
 *
 * W104 (053): then, in the same place, the customers' emails owed by a date or by what has happened
 * (rules/email/due-emails.ts) and the club's own (rules/email/club-emails.ts). No switch: each reads nothing until
 * migration 053 is applied. Each logs a line when it wrote any or any of its reads failed, and never stops the run.
 *
 * W106 (054): and last of all, once the emails have gone, Klaviyo (rules/klaviyo/run.ts). It logs a line when it did anything
 * or anything failed, and one every run while its key or migration 054 is missing. It never stops the run.
 */
export async function runScheduledReconcile(env: ScheduledEnv, scheduledTime: number, deps: ScheduledDeps = SCHEDULED_DEPS): Promise<ReconcileResult | null> {
  const requestId = `reconcile-${new Date(scheduledTime).toISOString()}`
  const connectionString = env.HYPERDRIVE?.connectionString
  const secretKey = env.STRIPE_SECRET_KEY
  if (!connectionString || !secretKey) {
    deps.log({ event: 'reconcile.not_run', requestId, missing: [connectionString ? null : 'HYPERDRIVE', secretKey ? null : 'STRIPE_SECRET_KEY'].filter(Boolean) })
    return null
  }
  const db = deps.openDb(connectionString)
  try {
    // W14 (W11-9): stored client secrets past the pending window. Never stops the run.
    try {
      const pruned = await pruneClientSecrets(db)
      if (pruned > 0) deps.log({ event: 'idempotency.secrets_pruned', requestId, pruned })
    } catch (err) {
      deps.log({ event: 'idempotency.secrets_not_pruned', requestId, error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) })
    }
    // W43: the lapse sweep. Off (the kind not named): it reads nothing and logs nothing.
    try {
      const swept = await deps.lapseSweep(db, { requestId: `lapse-sweep-${new Date(scheduledTime).toISOString()}`, orderSwitch: env.ORDER_SWITCH ?? null, maxItems: SCHEDULED_LIMITS.maxItems })
      if (swept.ran && swept.items.length > 0) {
        const { items, lapsed, left, failed, storeCreditRefunded, more } = swept
        deps.log({ event: 'lapse_sweep.run', requestId, lapsed, left, failed, storeCreditRefunded, more, notLapsed: items.filter((item) => item.outcome !== 'lapsed').map((item) => ({ id: item.bookingId, outcome: item.outcome, reason: item.outcome === 'left' ? item.reason : item.error })) })
      }
    } catch (err) {
      deps.log({ event: 'lapse_sweep.failed', requestId, error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) })
    }
    const stripe = deps.stripe(secretKey)
    const result = await deps.reconcile(db, stripe, { actor: { type: 'system', id: null }, requestId, orderSwitch: env.ORDER_SWITCH ?? null, readerLocationId: env.TERMINAL_LOCATION_ID ?? null, readIntervals: true, ...SCHEDULED_LIMITS })
    const { items, ...counts } = result
    // W59 (W35 audit row 33, W32a "Noticed" 3): every item the run handled is named by its outcome, not only those
    // left for a person (a refund that failed later is on the stuck list, and now in the log too); `leftCount` keeps
    // the count that the list of left items used to replace.
    const named = (outcome: string) => items.filter((item) => item.outcome === outcome).map((item) => ({ kind: item.kind, id: item.id, reason: item.reason }))
    const handled = Object.fromEntries([...new Set(items.map((item) => item.outcome))].filter((outcome) => outcome !== 'left').map((outcome) => [outcome, named(outcome)]))
    deps.log({ event: 'reconcile.run', requestId, ...counts, leftCount: counts.left, left: named('left'), handled })
    // W92d: the card-expiry fill. Off (the kind not named): it reads nothing, asks Stripe nothing and logs nothing.
    try {
      const fill = deps.cardExpiryFill ? await deps.cardExpiryFill(db, stripe, { orderSwitch: env.ORDER_SWITCH ?? null }) : null
      if (fill?.ran && fill.items.length > 0) {
        const count = (outcome: string) => fill.items.filter((item) => item.outcome === outcome).length
        deps.log({
          event: 'card_expiry_fill.run',
          requestId,
          filled: count('filled'),
          noExpiry: count('no_expiry'),
          // W92e2: a card picked for its last four alone, which Stripe's card doesn't give.
          noLastFour: count('no_last_four'),
          changed: count('changed'),
          failed: fill.items.flatMap((item) => (item.outcome === 'failed' ? [{ id: item.customerId, error: item.error }] : [])),
          left: fill.left,
        })
      }
    } catch (err) {
      deps.log({ event: 'card_expiry_fill.failed', requestId, error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) })
    }
    try {
      const closed = deps.closedAccounts ? await deps.closedAccounts(db, stripe, { requestId }) : null
      if (closed && closed.logins.length + closed.anonymised.length + closed.addresses.length + closed.failed.length > 0) deps.log({ event: 'closed_accounts.run', requestId, ...closed })
    } catch (err) {
      deps.log({ event: 'closed_accounts.failed', requestId, error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) })
    }
    return result
  } catch (err) {
    deps.log({ event: 'reconcile.failed', requestId, error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) })
    throw err
  } finally {
    // W92p (WQ261): the booking reminders due now, written into the outbox just before it is sent, even when reconcile
    // failed. Off (the kind not named): it reads nothing and logs nothing. A fault is logged and never stops the run.
    try {
      const reminders = deps.reminders ? await deps.reminders(db, { orderSwitch: env.ORDER_SWITCH ?? null }) : null
      if (reminders?.ran && reminders.keys.length > 0) deps.log({ event: 'reminders.queued', requestId, count: reminders.keys.length })
    } catch (err) {
      deps.log({ event: 'reminders.failed', requestId, error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) })
    }
    // W104 (053): what else is owed, each in a try of its own, as the reminders are.
    for (const [name, queue] of [['due_emails', deps.dueEmails], ['club_emails', deps.clubEmails]] as const) {
      try {
        const owed = queue ? await queue(db) : null
        if (owed?.ran && owed.keys.length + owed.failed.length > 0) deps.log({ event: `${name}.queued`, requestId, count: owed.keys.length, failed: owed.failed })
      } catch (err) {
        deps.log({ event: `${name}.failed`, requestId, error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) })
      }
    }
    // W89f (L13): what the outbox owes, after reconcile (whose T2s owe emails too), and even when reconcile failed. Unset
    // key: nothing is sent and nothing logged; the rows wait. A fault is logged and never stops the run.
    try {
      const settings = emailSettings(env)
      if (settings && deps.emailSender) {
        const sent = await drainOutbox(db, deps.emailSender(settings.apiKey), settings.config, { filter: { all: true }, limit: SCHEDULED_EMAIL_LIMIT, deadline: Date.now() + SCHEDULED_EMAIL_BUDGET_MS })
        if (sent.claimed > 0) deps.log({ event: 'email.run', requestId, ...sent })
      }
    } catch (err) {
      deps.log({ event: 'email.failed', requestId, error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) })
    }
    // W106: after everything the club and its customers wait for, since Klaviyo may be slow to answer.
    try {
      const key = klaviyoKey(env)
      const told = deps.klaviyo ? await deps.klaviyo(db, { client: key && deps.klaviyoClient ? deps.klaviyoClient(key) : null, requestId }) : null
      if (told && !told.ran) deps.log({ event: 'klaviyo.not_set_up', what: 'run', requestId, missing: told.missing })
      if (told) {
        const { ran, ...counts } = told
        if (ran && Object.values(counts).some((count) => (typeof count === 'number' ? count : count.length) > 0)) deps.log({ event: 'klaviyo.run', requestId, ...counts })
      }
    } catch (err) {
      deps.log({ event: 'klaviyo.failed', requestId, error: err instanceof Error ? `${err.name}: ${err.message}` : String(err) })
    }
    await db.close()
  }
}

type FetchHandler = (request: Request, env: never, ctx: never) => Promise<Response>

/**
 * The Worker: OpenNext's fetch handler unchanged, and `scheduled` added. The run is handed to
 * `ctx.waitUntil`, so the platform keeps the Worker for it (a Cron Trigger's wall-time limit is 15 minutes;
 * SCHEDULED_LIMITS ends a run in about 3).
 */
export function withScheduled<H extends { fetch: FetchHandler }>(openNext: H, deps: ScheduledDeps = SCHEDULED_DEPS) {
  return {
    fetch: openNext.fetch,
    async scheduled(controller: ScheduledController, env: ScheduledEnv, ctx: ScheduledContext): Promise<void> {
      ctx.waitUntil(runScheduledReconcile(env, controller.scheduledTime, deps))
    },
  }
}
