// Brief W92o (the W92 account plan's L-A12; Q-A7): the 6-digit code a customer closes their account with: the Worker's own,
// emailed to the account's address, so a sign-in left open on someone else's phone can't close an account by itself.
//
//  - Ten minutes, five wrong tries, used once, and only the newest one works (migration 047's `account_close_codes`).
//  - Nothing stored can be turned back into the digits: the table holds a keyed hash of them, and the digits come from
//    the Worker's signing secret and the code's id (email/close-emails.ts), so a try at sending the email again sends
//    the same six.
//  - Every guess is one statement on the code's own row, committed before the close starts: guesses sent together take
//    turns on it, and a close that then refuses or fails never gives a wrong guess back. The right code is no try, and
//    stays good until a close has used it (in the close's own transaction).
//  - One a minute and five an hour, counted under the customer's lock, beside the route's own limiter: a code can't be
//    asked for without end, and there are never more than 25 guesses an hour at one in a million.
//  - Never sent while something has to be sorted out first (close-blockers.ts): the customer is told that instead.
import 'server-only'
import type { AccountCloseCodeOutput, CustomerContext } from '@/contracts'
import type { Db, Queryable, Tx } from '@/server/db'
import { linkSigningSecret, signedBytes } from '@/server/http/link-token'
import { closeCodeOf, queueCloseCodeEmail } from '@/server/rules/email/close-emails'
import { londonIsoOfMoment } from './account-bookings'
import { readCloseStanding, refusedByBlockers } from './close-blockers'
import { inCloseTransaction, notLinked } from './close-press'
import { ACCOUNT_CLOSE_WORDS as WORDS, closeRefusal } from './close-words'

export const CODE_MINUTES = 10
/** Migration 047's check holds the same five. */
export const CODE_TRIES = 5
/** Between one code and the next, as the sign-in's own. */
export const CODE_WAIT_SECONDS = 60
export const CODES_AN_HOUR = 5

/** What is stored of a code: what the secret signs its id and its digits with, in hex. */
async function hashOf(secret: string, codeId: string, code: string): Promise<string> {
  const signed = await signedBytes(secret, `account_close_code_hash:${codeId}:${code}`)
  return Array.from(signed, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** No signing secret: a setting's fault, never the customer's. Nothing is written, and the log says why. */
function secretOr(): string {
  const secret = linkSigningSecret()
  if (secret) return secret
  throw closeRefusal('CONFLICT', 'try_again', WORDS.tryAgain, { logDetail: 'LINK_SIGNING_SECRET is not set (or is too short): no code can be made or checked.' })
}

/**
 * The codes sent in the last hour, and when the next may be: a minute after the newest, and once there are five, an hour
 * after the oldest of them. `$1`: the customer.
 */
const AGAIN_SQL = "GREATEST(max(k.created_at) + make_interval(secs => $2::int), CASE WHEN count(*) >= $3::int THEN min(k.created_at) + interval '1 hour' END)"
const SENT_SQL = `
SELECT count(*)::int AS sent, ${londonIsoOfMoment(AGAIN_SQL)} AS again_at, COALESCE(${AGAIN_SQL} > now(), false) AS too_soon
  FROM account_close_codes k
 WHERE k.customer_id = $1::uuid AND k.created_at > now() - interval '1 hour'`

const WRITE_SQL = `
INSERT INTO account_close_codes (id, customer_id, code_hash, expires_at)
VALUES ($1::uuid, $2::uuid, $3::text, now() + make_interval(mins => $4::int))
RETURNING ${londonIsoOfMoment('expires_at')} AS expires_at`

const sentSoFar = async (tx: Tx, customerId: string) => {
  const [row] = await tx.query<{ sent: number; again_at: string | null; too_soon: boolean }>(SENT_SQL, [customerId, CODE_WAIT_SECONDS, CODES_AN_HOUR])
  return row ?? { sent: 0, again_at: null, too_soon: false }
}

/** POST /api/v1/customer/close/code. Answers the email's key too, for the route to send once this has committed. */
export async function sendCloseCode(db: Db, press: { customer: CustomerContext }): Promise<{ answer: AccountCloseCodeOutput; emails: string[] }> {
  const { customerId, authUserId } = press.customer
  const secret = secretOr()
  return inCloseTransaction(db, async (tx) => {
    const [row] = await tx.query<{ email: string; auth_user_id: string | null }>('SELECT email, auth_user_id::text AS auth_user_id FROM customers WHERE id = $1::uuid FOR NO KEY UPDATE', [customerId])
    if (!row || row.auth_user_id !== authUserId) throw notLinked()
    const { blockers } = await readCloseStanding(tx, customerId)
    if (blockers.length > 0) throw refusedByBlockers(row.email, blockers)

    const before = await sentSoFar(tx, customerId)
    if (before.too_soon) {
      const words = before.sent >= CODES_AN_HOUR ? WORDS.codesAllSent : WORDS.codeTooSoon
      throw closeRefusal('RATE_LIMITED', 'too_soon', words, before.again_at ? { againAt: before.again_at } : {})
    }
    const codeId = crypto.randomUUID()
    const [written] = await tx.query<{ expires_at: string }>(WRITE_SQL, [codeId, customerId, await hashOf(secret, codeId, await closeCodeOf(secret, codeId)), CODE_MINUTES])
    const after = await sentSoFar(tx, customerId)
    if (!written || !after.again_at) throw new Error(`The close code for customer ${customerId} was not written.`)
    return { answer: { expiresAt: written.expires_at, againAt: after.again_at }, emails: await queueCloseCodeEmail(tx, codeId, row.email) }
  })
}

const wrong = () => closeRefusal('VALIDATION', 'code_wrong', WORDS.codeWrong, { field: 'code' })
const expired = () => closeRefusal('CONFLICT', 'code_expired', WORDS.codeExpired, { field: 'code' })

const NEWEST_SQL = 'SELECT id::text AS id FROM account_close_codes WHERE customer_id = $1::uuid ORDER BY created_at DESC, id DESC LIMIT 1'
const TRY_SQL = `
UPDATE account_close_codes SET tries = tries + CASE WHEN code_hash = $2::text THEN 0 ELSE 1 END
 WHERE id = $1::uuid AND tries < $3::int AND used_at IS NULL AND expires_at > now()
RETURNING (code_hash = $2::text) AS fits, tries`

/**
 * Whether what was typed is the customer's newest code, counting a wrong one. Answers the code's id, for the close to
 * use up. Not six digits is refused as wrong with no try counted (nobody's code was guessed at).
 */
export async function checkCloseCode(db: Queryable, customerId: string, typed: string): Promise<string> {
  const code = typed.replace(/\s/g, '')
  if (!/^\d{6}$/.test(code)) throw wrong()
  const secret = secretOr()
  const [newest] = await db.query<{ id: string }>(NEWEST_SQL, [customerId])
  if (!newest) throw expired()
  const [tried] = await db.query<{ fits: boolean; tries: number }>(TRY_SQL, [newest.id, await hashOf(secret, newest.id, code), CODE_TRIES])
  if (!tried) throw expired()
  // The fifth wrong one is the code's last: the customer is told to ask for another, not to try it again.
  if (!tried.fits) throw tried.tries >= CODE_TRIES ? expired() : wrong()
  return newest.id
}

/** The code used up, in the close's own transaction: one code closes one account, once. */
export async function spendCloseCode(tx: Tx, codeId: string): Promise<void> {
  const [used] = await tx.query<{ id: string }>('UPDATE account_close_codes SET used_at = now() WHERE id = $1::uuid AND used_at IS NULL RETURNING id::text AS id', [codeId])
  if (!used) throw expired()
}
