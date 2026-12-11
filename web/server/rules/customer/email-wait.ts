// Brief W92o2 (WQ254): the seven days after a change of the account's email in which the account can't be closed, and no
// copy of its data can be asked for. The code that closes an account, and the copy, go to the account's address, so
// somebody else at a sign-in left open could change that address to their own and then do either. The old address is told
// of the change as it is made (WQ238), so its owner has the week to tell the club.
//
// Read from the change's own audit row, which every way of changing the email writes in the change's transaction, under
// the customer's lock: Change email, and a sign-in that mends a record left behind its login (L-A16; email-change.ts). A
// change that was refused left the address as it was, so it starts no wait. Counted in London's days: changed on the 10th,
// at whatever time, it waits until the 17th begins there.
import 'server-only'
import type { Queryable } from '@/server/db'
import { LONDON_NOW_SQL } from '@/server/rules/time/london-day-sql'
import { EMAIL_CHANGED_ACTION } from './email-stripe'

/** As the customer is told it (lib/account/words.ts, `emailChanged`). */
export const EMAIL_WAIT_DAYS = 7

const WAIT_SQL = `
SELECT w.until::text AS until
  FROM (SELECT (max(a.at) AT TIME ZONE 'Europe/London')::date + ${EMAIL_WAIT_DAYS} AS until
          FROM audit_log a
         WHERE a.action = '${EMAIL_CHANGED_ACTION}' AND a.entity_type = 'customer' AND a.entity_id = $1::text) w
 WHERE w.until > ${LONDON_NOW_SQL}::date`

/** The first day ("YYYY-MM-DD", London's) the wait is over; null when there is none. */
export async function emailWaitUntil(q: Queryable, customerId: string): Promise<string | null> {
  const [wait] = await q.query<{ until: string }>(WAIT_SQL, [customerId])
  return wait?.until ?? null
}
