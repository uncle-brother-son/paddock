// Brief W106 (part 3): what the parts of the Klaviyo run share: whether migration 054 is in, whose addresses are never sent
// to Klaviyo, how long a failed call waits, and what one part answers the run.
//
// Never sent, to the list or with an event:
//  - an address that can't be anybody's: the domains kept for examples and tests, and the closed account's own
//    (`closed-…@closed.invalid`). Klaviyo would email them, and each bounce counts against the club's name as a sender;
//  - events only: the club's own tests. An order by a customer whose address is a member of staff's, whatever its capitals
//    and with any `+tag` left out, staff who have left included. Staff may still want the club's news, so their consent goes
//    as anybody's does.
import 'server-only'
import type { Queryable } from '@/server/db'

/** The same pattern for JavaScript and for Postgres (`~*`). */
export const MADE_UP_ADDRESS = '@(.*[.])?(example[.](com|net|org)|test[.]com|test|example|invalid|localhost|local)$'
const MADE_UP = new RegExp(MADE_UP_ADDRESS, 'i')

/** An address as it is kept and compared here. */
export const plain = (email: string): string => email.trim().toLowerCase()
export const isMadeUp = (email: string): boolean => MADE_UP.test(email.trim())

/** Whether migration 054 is in. Without it nothing is sent to Klaviyo or read from it, and nothing else stops. */
export async function klaviyoTables(db: Queryable): Promise<boolean> {
  const [table] = await db.query<{ there: boolean }>("SELECT to_regclass('public.klaviyo_outbox') IS NOT NULL AS there")
  return table?.there === true
}

/** How long one piece of work is held by the run that has it, before another may take it. */
export const CLAIM = "interval '5 minutes'"

/** The wait after the n-th failed try in a row: 5 minutes, doubled each time, `most` at the longest; or as long as Klaviyo asked. */
export const waitMinutes = (attempts: number, most: number, askedSeconds = 0): number => Math.max(Math.min(5 * 2 ** Math.min(attempts - 1, 20), most), Math.ceil(askedSeconds / 60))

export interface Failure {
  what: 'unsubscribes' | 'confirmed' | 'consent' | 'newsletter' | 'order' | 'remove'
  /** Klaviyo's words with any address taken out (server/klaviyo/client.ts). */
  error: string
}

/** What is left of a run: the calls it may still start, and until when. */
export interface Budget {
  left: number
  deadline: number
}
export const mayGoOn = (budget: Budget): boolean => budget.left > 0 && Date.now() <= budget.deadline
