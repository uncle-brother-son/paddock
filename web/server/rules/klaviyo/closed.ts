// Brief W106 (part 3): a closed account taken out of Klaviyo. The close itself only writes down what is owed
// (`removeFromKlaviyo`, in the close's own transaction): every address Klaviyo may know the customer by, since the record
// has none of them afterwards. The run then does it in two goes (queue.ts calls `takeOut`):
//  1. each address Klaviyo knows is unsubscribed and suppressed, so nothing more is sent to it from that moment;
//  2. a quarter of an hour later, it is asked to delete the profile and all it holds. Not at once: Klaviyo does the first
//     two in its own time, and either of them done after the deletion would make the profile again.
// An address that an open account with a consent has now (they closed one and opened another) is left as it is. Never given
// up, and the addresses are cleared once it is done.
import 'server-only'
import type { Db, Tx } from '@/server/db'
import type { KlaviyoClient, KlaviyoRefusal } from '@/server/klaviyo/client'
import { isMadeUp, klaviyoTables, plain } from './shared'

const FORGET_SQL = 'DELETE FROM klaviyo_people WHERE customer_id = $1::uuid RETURNING email, old_emails'
/** A footer sign-up of theirs still waiting to go would put them back; and no address of theirs is kept for the day's count. */
const SIGN_UPS_SQL = `
UPDATE klaviyo_outbox
   SET emails = '{}', skipped_reason = CASE WHEN num_nonnulls(sent_at, skipped_reason, given_up_at) = 0 THEN 'account_closed' ELSE skipped_reason END
 WHERE kind = 'newsletter' AND emails && $1::text[]`
const OWE_SQL = "INSERT INTO klaviyo_outbox (key, kind, emails) VALUES ('remove:' || $1::text, 'remove', $2::text[]) ON CONFLICT (key) DO NOTHING"

/** In the close's transaction, after the record is closed. `email`: the address it had. Without migration 054, nothing. */
export async function removeFromKlaviyo(tx: Tx, customerId: string, email: string): Promise<void> {
  if (!(await klaviyoTables(tx))) return
  const [person] = await tx.query<{ email: string; old_emails: string[] }>(FORGET_SQL, [customerId])
  const emails = [...new Set([email, ...(person ? [person.email, ...person.old_emails] : [])].map(plain))].filter((one) => one.includes('@') && !isMadeUp(one))
  if (emails.length === 0) return
  await tx.query(SIGN_UPS_SQL, [emails])
  await tx.query(OWE_SQL, [customerId, emails])
}

const ANOTHERS_SQL = 'SELECT lower(btrim(email)) AS email FROM customers WHERE lower(btrim(email)) = ANY ($1::text[]) AND closed_at IS NULL AND (marketing_consent OR birthday_marketing_consent)'

/** One go. Answers the addresses still to delete (none: done), or Klaviyo's refusal, after which the whole go is made again. */
export async function takeOut(db: Db, client: KlaviyoClient, row: { emails: string[]; step: string | null }): Promise<{ toDelete: string[] } | KlaviyoRefusal> {
  const anothers = new Set((await db.query<{ email: string }>(ANOTHERS_SQL, [row.emails])).map((one) => one.email))
  const theirs = row.emails.filter((email) => !anothers.has(email))
  if (row.step === 'delete') {
    for (const email of theirs) {
      const asked = await client.requestDeletion(email)
      if (!asked.ok) return asked
    }
    return { toDelete: [] }
  }
  const toDelete: string[] = []
  for (const email of theirs) {
    // Suppressing an address Klaviyo has never heard of would make it a profile.
    const known = await client.known(email)
    if (!known.ok) return known
    if (!known.data) continue
    for (const call of [client.unsubscribe, client.suppress]) {
      const answer = await call(email)
      if (!answer.ok) return answer
    }
    toDelete.push(email)
  }
  return { toDelete }
}
