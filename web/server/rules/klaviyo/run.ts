// Brief W106 (part 3): the 5-minute run's part for Klaviyo (server/scheduled.ts), last of all and in a try of its own, so
// Klaviyo being away never holds up an order, a refund or an email. First what asks Klaviyo nothing: old sign-ups' addresses
// cleared, and the orders to tell it of written down (orders.ts). Then, in order:
//  1. who unsubscribed in Klaviyo, so nobody is told on again who has just left (people.ts);
//  2. every customer whose consent, birthday or address isn't what Klaviyo was told (people.ts);
//  3. everything the outbox owes (queue.ts);
//  4. who confirmed a sign-up in Klaviyo (people.ts, W107). After those, so that Klaviyo has been told of every "no" said here
//     first, and so that a read it won't answer holds up nothing;
//  5. each account opened since, whose address it is asked about once (people.ts, W108), with what is left of the run.
// No key (KLAVIYO_PRIVATE_KEY), or migration 054 not in: nothing is asked, sent or written, and it answers which is missing.
// An answer that nothing else would get past either (no answer, too many calls, the key refused) ends the run there.
import 'server-only'
import type { Db } from '@/server/db'
import type { KlaviyoClient } from '@/server/klaviyo/client'
import { queueOrders } from './orders'
import { askAboutNew, readConfirmed, readUnsubscribes, tellConsents } from './people'
import { clearSignUps, sendOwed } from './queue'
import { klaviyoTables, type Budget, type Failure } from './shared'

/** How many customers and owed rows one run takes at most, and for how long it starts new ones; the rest are the next run's. */
export const KLAVIYO_RUN_LIMIT = 50
export const KLAVIYO_RUN_BUDGET_MS = 60_000

export type KlaviyoRun =
  | { ran: false; missing: string }
  | {
      ran: true
      /** Customers whose news was turned off here by an unsubscribe in Klaviyo. */
      left: number
      /** Customers Klaviyo was told about. */
      told: number
      /** Orders found to tell it of. */
      queued: number
      sent: number
      skipped: number
      givenUp: number
      /** Customers whose news was turned on here by a sign-up they confirmed in Klaviyo (W107). */
      confirmed: number
      /** New accounts, and changed addresses, Klaviyo was asked about (W108). */
      asked: number
      failed: Failure[]
    }

export async function runKlaviyo(db: Db, { client, requestId, deadline = Date.now() + KLAVIYO_RUN_BUDGET_MS }: { client: KlaviyoClient | null; requestId: string; deadline?: number }): Promise<KlaviyoRun> {
  if (!client) return { ran: false, missing: 'KLAVIYO_PRIVATE_KEY' }
  if (!(await klaviyoTables(db))) return { ran: false, missing: 'migration 054' }
  const done = { ran: true as const, left: 0, told: 0, queued: 0, sent: 0, skipped: 0, givenUp: 0, confirmed: 0, asked: 0, failed: [] as Failure[] }
  await clearSignUps(db)
  done.queued = await queueOrders(db)
  const budget: Budget = { left: KLAVIYO_RUN_LIMIT, deadline }
  if (Date.now() > deadline) return done

  const unsubscribes = await readUnsubscribes(db, client, requestId)
  done.left = unsubscribes.left
  done.failed.push(...unsubscribes.failed)
  if (unsubscribes.stopped) return done

  const consents = await tellConsents(db, client, budget, requestId)
  Object.assign(done, { told: consents.told, asked: consents.asked, confirmed: consents.confirmed })
  done.failed.push(...consents.failed)
  if (consents.stopped) return done

  const owed = await sendOwed(db, client, budget)
  Object.assign(done, { sent: owed.sent, skipped: owed.skipped, givenUp: owed.givenUp })
  done.failed.push(...owed.failed)
  if (Date.now() > deadline) return done

  const confirmed = await readConfirmed(db, client, requestId)
  done.confirmed += confirmed.confirmed
  done.failed.push(...confirmed.failed)
  if (confirmed.stopped) return done

  const opened = await askAboutNew(db, client, budget, requestId)
  done.asked += opened.asked
  done.confirmed += opened.confirmed
  done.failed.push(...opened.failed)
  return done
}
