// Brief W92j2 (WQ246, the W92j review's S1): a stuck email change, told. A customer's record and sign-in can end up with
// different addresses that the sign-in can't put right, two ways (the same gap):
//   `email_change`: the sign-in has an address another customer's record holds, so the record couldn't take it (Change
//     email's press after its code, or a sign-in's mend: email-change.ts, `customer.email_change_refused`, its `to`);
//   `sign_in` (W85a): a sign-in was turned away because the record with its address is linked to another sign-in (that
//     record's own sign-in moved on and the record didn't follow: sign-in.ts, `customer.sign_in_refused`, its `email`).
// Staff see each such customer under Overview's "Needs attention: sign-ins" (GET /api/v1/staff/customers/stuck-emails,
// `listStuckEmails`), with the address the sign-in has and the one the record has, until the record and the sign-in
// agree again:
//   the record's email changes after the refusal (`customer.email_changed`: it took the address, or another), or a
//     sign-in finds the record holding its address (`customer.email_change_cleared`, `clearStuckEmail`: a person put the
//     sign-in back);
//   `email_change`: the record holds the refused address (put there by hand);
//   `sign_in`: the record no longer holds the turned-away address, or is linked to another sign-in.
// The Worker can't read Supabase's logins, so the list goes by these rows and the records. The customer sees it on
// Personal info from their own details read, from the address their token has (details.ts, `emailChangeStuck`).
// A read, but for `clearStuckEmail` (a sign-in's own row). No money, no Stripe.
import 'server-only'
import type { StuckEmailsOutput } from '@/contracts'
import { audit } from '@/server/audit'
import type { Db, Queryable } from '@/server/db'
import { EMAIL_CHANGE_CLEARED_ACTION, EMAIL_CHANGE_REFUSED_ACTION } from './email-change'
import { EMAIL_CHANGED_ACTION } from './email-stripe'

/** W85a: a sign-in turned away because the record with its address is linked to another sign-in (sign-in.ts). */
export const SIGN_IN_REFUSED_ACTION = 'customer.sign_in_refused'

/**
 * The open lines: each customer's latest row of each refusal, newer than the customer's latest change or clearing, whose
 * cause still holds (above). The address the sign-in has: a refusal's `to`; a turned-away sign-in's `email` (the
 * record's own, as it was matched: a row written before W92j2 has none, and is read as the record's address now). The
 * other customer holding a refused address is the one that holds it now (none: it was freed). `$1`, with `oneCustomer`:
 * that customer's id.
 */
const stuckSql = (oneCustomer: boolean): string => `
WITH refusals AS (
  SELECT DISTINCT ON (a.entity_id, a.action) a.entity_id, a.action, a.at, a.details
    FROM audit_log a
   WHERE a.action IN ('${EMAIL_CHANGE_REFUSED_ACTION}', '${SIGN_IN_REFUSED_ACTION}') AND a.entity_type = 'customer'${oneCustomer ? ' AND a.entity_id = $1::text' : ''}
   ORDER BY a.entity_id, a.action, a.at DESC, a.id
),
settled AS (
  SELECT s.entity_id, max(s.at) AS at
    FROM audit_log s
   WHERE s.action IN ('${EMAIL_CHANGED_ACTION}', '${EMAIL_CHANGE_CLEARED_ACTION}') AND s.entity_type = 'customer'
     AND s.entity_id IN (SELECT entity_id FROM refusals)
   GROUP BY s.entity_id
)
SELECT c.id::text AS customer_id, c.first_name, c.last_name, c.email AS record_email, r.action, r.at AS since,
       CASE WHEN r.action = '${EMAIL_CHANGE_REFUSED_ACTION}' THEN r.details->>'to'
            ELSE COALESCE(r.details->>'email', lower(c.email)) END AS login_email,
       h.id::text AS held_by_id, h.first_name AS held_by_first_name, h.last_name AS held_by_last_name
  FROM refusals r
  JOIN customers c ON c.id::text = r.entity_id
  LEFT JOIN settled s ON s.entity_id = r.entity_id
  LEFT JOIN LATERAL (
    SELECT o.id, o.first_name, o.last_name FROM customers o
     WHERE r.action = '${EMAIL_CHANGE_REFUSED_ACTION}' AND lower(o.email) = lower(r.details->>'to') AND o.id <> c.id
     ORDER BY o.id LIMIT 1
  ) h ON true
 WHERE (s.at IS NULL OR s.at < r.at)
   AND CASE WHEN r.action = '${EMAIL_CHANGE_REFUSED_ACTION}'
            THEN lower(c.email) <> lower(r.details->>'to')
            ELSE lower(c.email) = lower(COALESCE(r.details->>'email', c.email))
                 AND c.auth_user_id::text IS NOT DISTINCT FROM r.details->>'linkedAuthUserId'
       END
 ORDER BY r.at, c.id, r.action`

const STUCK_SQL = stuckSql(false)
const STUCK_ONE_SQL = stuckSql(true)

interface StuckRow {
  customer_id: string
  first_name: string
  last_name: string
  record_email: string
  action: string
  since: unknown
  login_email: string
  held_by_id: string | null
  held_by_first_name: string | null
  held_by_last_name: string | null
}

const iso = (value: unknown): string => (value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString())

/** GET /api/v1/staff/customers/stuck-emails: every open line, longest waiting first. */
export async function listStuckEmails(db: Queryable): Promise<StuckEmailsOutput> {
  const rows = await db.query<StuckRow>(STUCK_SQL)
  return {
    customers: rows.map((row) => ({
      customerId: row.customer_id,
      firstName: row.first_name,
      lastName: row.last_name,
      recordEmail: row.record_email,
      loginEmail: row.login_email,
      kind: row.action === EMAIL_CHANGE_REFUSED_ACTION ? 'email_change' : 'sign_in',
      since: iso(row.since),
      heldBy: row.held_by_id ? { customerId: row.held_by_id, name: `${row.held_by_first_name ?? ''} ${row.held_by_last_name ?? ''}`.trim() } : null,
    })),
  }
}

/** Whether staff are shown a line for this customer. */
export async function stuckEmailOpen(db: Queryable, customerId: string): Promise<boolean> {
  return (await db.query(STUCK_ONE_SQL, [customerId])).length > 0
}

const LOCK_SQL = 'SELECT email, auth_user_id::text AS auth_user_id FROM customers WHERE id = $1::uuid FOR UPDATE'

/**
 * A sign-in whose record holds its address (sign-in.ts, once the mend has run): a line staff are shown for the customer
 * is cleared, with one `customer.email_change_cleared` row (a person put the sign-in back to the record's address). Asked
 * again under the customer's row lock, so two sign-ins at once write it once. Never fails the sign-in: anything that goes
 * wrong leaves the line for the next one.
 */
export async function clearStuckEmail(db: Db, customerId: string, login: { authUserId: string; email: string }, requestId: string): Promise<void> {
  try {
    if (!(await stuckEmailOpen(db, customerId))) return
    await db.transaction(async (tx) => {
      const [row] = await tx.query<{ email: string; auth_user_id: string | null }>(LOCK_SQL, [customerId])
      if (!row || row.auth_user_id !== login.authUserId || row.email.trim().toLowerCase() !== login.email.trim().toLowerCase()) return
      if (!(await stuckEmailOpen(tx, customerId))) return
      await audit.record(tx, {
        actorType: 'customer',
        actorId: customerId,
        action: EMAIL_CHANGE_CLEARED_ACTION,
        entityType: 'customer',
        entityId: customerId,
        requestId,
        details: { channel: 'customer', how: 'sign_in', email: row.email },
      })
    })
  } catch {
    // Left for the next sign-in.
  }
}
