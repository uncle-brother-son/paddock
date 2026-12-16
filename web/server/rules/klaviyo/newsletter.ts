// Brief W106 (part 3): a sign-up with the footer's newsletter field (POST /api/v1/shop/newsletter). Kept first, in
// klaviyo_outbox, then sent at once: the list is double opt-in, so Klaviyo emails them to confirm, and they expect it now.
// Klaviyo not answering refuses nobody: the sign-up stands, and the 5-minute run sends it. An address Klaviyo says it will
// never take is refused as one that isn't an address.
//
// Five sign-ups a London day for one address, as the contact form has: anyone can type anyone's address, and each sends it
// an email. Counted in the table, one press at a time for one address. A made-up address (shared.ts) is answered as any
// other is and never sent.
//
// Signing up is no customer's consent: anyone can type anyone's address. Pressing the link in Klaviyo's email is: the run then
// turns Email news and offers on in the account with that address (W107, people.ts).
import 'server-only'
import { NEWSLETTER_INVALID_EMAIL, NEWSLETTER_NOT_SET_UP, NEWSLETTER_TOO_MANY } from '@/lib/frame/newsletter'
import type { Db } from '@/server/db'
import { klaviyoClient, klaviyoKey } from '@/server/klaviyo/client'
import { websiteRefusal } from '@/server/rules/orders/website-order'
import { sendNext } from './queue'
import { isMadeUp, klaviyoTables, plain } from './shared'

export const SIGN_UPS_PER_DAY = 5
/** How long the page waits on Klaviyo before it is left to the run. */
const ANSWER_WITHIN_MS = 5_000

const LOCK_SQL = 'SELECT pg_advisory_xact_lock(hashtext($1::text))'
const TODAY_SQL = `
SELECT count(*)::int AS today
  FROM klaviyo_outbox
 WHERE kind = 'newsletter' AND emails && ARRAY[$1::text]
   AND created_at >= (((now() AT TIME ZONE 'Europe/London')::date)::timestamp AT TIME ZONE 'Europe/London')`
const KEEP_SQL = "INSERT INTO klaviyo_outbox (key, kind, emails, skipped_reason) VALUES ('newsletter:' || gen_random_uuid(), 'newsletter', ARRAY[$1::text], $2::text) RETURNING id"

/** Puts the address on the club's list, or throws the refusal in the website's words. */
export async function signUpToNewsletter(db: Db, typed: string): Promise<void> {
  const apiKey = klaviyoKey({ KLAVIYO_PRIVATE_KEY: process.env.KLAVIYO_PRIVATE_KEY })
  const missing = !apiKey ? 'KLAVIYO_PRIVATE_KEY' : (await klaviyoTables(db)) ? null : 'migration 054'
  if (!apiKey || missing) {
    console.log(JSON.stringify({ event: 'klaviyo.not_set_up', what: 'newsletter', missing }))
    throw websiteRefusal('switched_off', { message: NEWSLETTER_NOT_SET_UP })
  }
  const email = plain(typed)
  const madeUp = isMadeUp(email)
  const id = await db.transaction(async (tx) => {
    // The lock is a statement of its own: the count after it sees what the press before this one kept.
    await tx.query(LOCK_SQL, [`newsletter:${email}`])
    const [kept] = await tx.query<{ today: number }>(TODAY_SQL, [email])
    if ((kept?.today ?? 0) >= SIGN_UPS_PER_DAY) throw websiteRefusal('too_many_tries', { message: NEWSLETTER_TOO_MANY, logDetail: 'newsletter: this email address has signed up its times for today' })
    const [row] = await tx.query<{ id: string }>(KEEP_SQL, [email, madeUp ? 'made_up_address' : null])
    if (!row) throw new Error('The newsletter sign-up was not written.')
    return row.id
  })
  if (madeUp) return
  const went = await sendNext(db, klaviyoClient({ apiKey, timeoutMs: ANSWER_WITHIN_MS }), id)
  if (went && 'failure' in went) console.log(JSON.stringify({ event: 'klaviyo.newsletter_not_sent', outcome: went.outcome, error: went.failure.error }))
  if (went?.outcome === 'given_up') throw websiteRefusal('details_needed', { message: NEWSLETTER_INVALID_EMAIL, logDetail: 'newsletter: Klaviyo will not take this address' })
}
