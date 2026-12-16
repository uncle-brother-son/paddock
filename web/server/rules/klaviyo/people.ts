// Brief W106 (part 3): marketing consent kept the same here and in Klaviyo, both ways.
//
// Ours to theirs. Nothing is written by a press: a tick is made in many places (the checkout, the account's sign-up and
// Preferences, the desk), and all each does is change the customer. The run compares every open customer with
// `klaviyo_people`, what Klaviyo was last told of them, and tells it the difference:
//  - Email news and offers on: onto the list (double opt-in: Klaviyo emails them to confirm). Off: no marketing at all;
//  - the birthday treat on, and a date of birth given: two properties on their profile, `Birthday` ("1990-03-04") and
//    `Birthday treat` (true). Off, or the date taken away: both gone. It never subscribes anybody;
//  - a new email address: the old one unsubscribed with its birthday taken away, then the new one told afresh.
// One customer at a time, held by the run that has them; what went is written down after each call, so a run that stops part
// way leaves only the rest. A failed call is tried again later and never given up: it is somebody's consent.
//
// Theirs to ours. An unsubscribe made in Klaviyo (the link in an email, or an email marked as spam) turns Email news and
// offers off here, with an audit row. Read by the run itself, since Klaviyo's webhooks come only with its Advanced CDP
// plan. `unsubscribes_read_to` moves on only after a whole read, and each read starts a little before it. One made before
// we last told Klaviyo they want news is no answer to that, so a tick made again afterwards stands. A bounce changes
// nothing. The birthday treat is its own consent and stays.
//
// And a sign-up confirmed in Klaviyo (W107; Wayne, 16 Dec 2026) turns Email news and offers on here, with an audit row:
// somebody who typed their address in the footer and pressed the link in Klaviyo's email has said they want news, so their
// account says so too. Signing up alone changes nothing, and neither does being put on the list by staff. It only ever turns
// that one consent on. Each run reads everybody who joined the list in the last 30 days, so one who opens their account after
// confirming is ticked as well, and nothing has to remember how far it read. Reading the same confirmation again never undoes
// a later "no": see SAID_NO_SQL.
import 'server-only'
import type { Db } from '@/server/db'
import { audit } from '@/server/audit'
import type { KlaviyoAnswer, KlaviyoClient, KlaviyoPerson, KlaviyoRefusal } from '@/server/klaviyo/client'
import { CLAIM, isMadeUp, MADE_UP_ADDRESS, mayGoOn, plain, waitMinutes, type Budget, type Failure } from './shared'

/** Where they signed up, as Klaviyo shows it on the profile. */
const SOURCE = 'Website account'
/** The longest wait between tries, in minutes; and after a refusal of this one address, which may never change. */
const LONGEST_WAIT = 6 * 60
const REFUSED_WAIT = 24 * 60
/** How far before the last read each read of the unsubscribes starts. */
const OVERLAP = "interval '10 minutes'"

/** What each open customer wants Klaviyo to know, beside what it was told (`$1`: the made-up addresses). */
const DIFFERENT = `
  WITH wanted AS (
    SELECT c.id, lower(btrim(c.email)) AS email,
           (c.marketing_consent AND real.address) AS news,
           CASE WHEN c.birthday_marketing_consent AND real.address THEN c.date_of_birth END AS birthday
      FROM customers c
      CROSS JOIN LATERAL (SELECT btrim(c.email) LIKE '%_@_%' AND btrim(c.email) !~* $1::text AS address) AS real
     WHERE c.closed_at IS NULL
  )
  SELECT w.id, w.email
    FROM wanted w
    LEFT JOIN klaviyo_people p ON p.customer_id = w.id
   WHERE (CASE WHEN p.customer_id IS NULL THEN w.news OR w.birthday IS NOT NULL
               ELSE p.email <> w.email OR p.subscribed <> w.news OR p.birthday IS DISTINCT FROM w.birthday END)
     AND (p.customer_id IS NULL OR (p.next_attempt_at <= now() AND (p.claimed_until IS NULL OR p.claimed_until <= now())))
   ORDER BY p.next_attempt_at NULLS FIRST, w.id
   LIMIT 1`
const CLAIM_SQL = `
INSERT INTO klaviyo_people AS p (customer_id, email, attempts, claimed_until)
VALUES ($1::uuid, $2::text, 1, now() + ${CLAIM})
ON CONFLICT (customer_id) DO UPDATE SET attempts = p.attempts + 1, claimed_until = now() + ${CLAIM}
 WHERE p.next_attempt_at <= now() AND (p.claimed_until IS NULL OR p.claimed_until <= now())
RETURNING p.attempts`
/** Read once they are ours: what they want may have changed since they were found. */
const BOTH_SQL = `
SELECT lower(btrim(c.email)) AS email,
       (c.closed_at IS NULL AND c.marketing_consent AND real.address) AS news,
       CASE WHEN c.closed_at IS NULL AND c.birthday_marketing_consent AND real.address THEN c.date_of_birth::text END AS birthday,
       p.email AS told_email, p.subscribed AS told_news, p.birthday::text AS told_birthday,
       EXISTS (SELECT 1 FROM customers other WHERE lower(btrim(other.email)) = p.email AND other.id <> c.id AND other.closed_at IS NULL AND (other.marketing_consent OR other.birthday_marketing_consent)) AS old_is_anothers
  FROM customers c
  CROSS JOIN LATERAL (SELECT btrim(c.email) LIKE '%_@_%' AND btrim(c.email) !~* $2::text AS address) AS real
  JOIN klaviyo_people p ON p.customer_id = c.id
 WHERE c.id = $1::uuid`
const NEWS_TOLD_SQL = 'UPDATE klaviyo_people SET subscribed = $2::text::boolean, told_at = $3::timestamptz WHERE customer_id = $1::uuid'
const BIRTHDAY_TOLD_SQL = 'UPDATE klaviyo_people SET birthday = $2::date WHERE customer_id = $1::uuid'
const MOVED_SQL = 'UPDATE klaviyo_people SET email = $2::text, old_emails = array_append(array_remove(array_remove(old_emails, email), $2::text), email) WHERE customer_id = $1::uuid'
const DONE_SQL = 'UPDATE klaviyo_people SET attempts = 0, last_error = NULL, next_attempt_at = now(), claimed_until = NULL WHERE customer_id = $1::uuid'
const FAILED_SQL = "UPDATE klaviyo_people SET last_error = $2::text, next_attempt_at = now() + $3::int * interval '1 minute', claimed_until = NULL WHERE customer_id = $1::uuid"

interface Both {
  email: string
  news: boolean
  birthday: string | null
  told_email: string
  told_news: boolean
  told_birthday: string | null
  old_is_anothers: boolean
}

const NO_BIRTHDAY = { unset: ['Birthday', 'Birthday treat'] }

/** Tells Klaviyo what is different about one customer, a call at a time; the first refusal ends it. */
async function tell(db: Db, client: KlaviyoClient, customerId: string, both: Both): Promise<KlaviyoRefusal | null> {
  let { told_news: news, told_birthday: birthday } = both
  const told = async (call: () => Promise<KlaviyoAnswer>, sql: string, values: readonly (string | null)[], at: readonly string[] = []): Promise<KlaviyoRefusal | null> => {
    const answer = await call()
    if (!answer.ok) return answer
    await db.query(sql, [customerId, ...values, ...at])
    return null
  }
  // The moment before the call: an unsubscribe made while it is being answered is later than what we said.
  const now = () => [new Date().toISOString()]

  if (both.told_email !== both.email) {
    const old = both.told_email
    if (news) {
      const refused = await told(async () => (both.old_is_anothers ? { ok: true, data: null } : client.unsubscribe(old)), NEWS_TOLD_SQL, ['false'], now())
      if (refused) return refused
      news = false
    }
    if (birthday !== null) {
      const refused = await told(async () => (both.old_is_anothers ? { ok: true, data: null } : client.setProperties(old, NO_BIRTHDAY)), BIRTHDAY_TOLD_SQL, [null])
      if (refused) return refused
      birthday = null
    }
    await db.query(MOVED_SQL, [customerId, both.email])
  }
  if (news !== both.news) {
    const refused = await told(() => (both.news ? client.subscribe(both.email, SOURCE) : client.unsubscribe(both.email)), NEWS_TOLD_SQL, [String(both.news)], now())
    if (refused) return refused
  }
  if (birthday !== both.birthday) {
    const change = both.birthday === null ? NO_BIRTHDAY : { set: { Birthday: both.birthday, 'Birthday treat': true } }
    return told(() => client.setProperties(both.email, change), BIRTHDAY_TOLD_SQL, [both.birthday])
  }
  return null
}

/** Tells Klaviyo of every customer who differs from what it was told. `stopped`: nothing else is worth asking now. */
export async function tellConsents(db: Db, client: KlaviyoClient, budget: Budget): Promise<{ told: number; failed: Failure[]; stopped: boolean }> {
  const failed: Failure[] = []
  let told = 0
  while (mayGoOn(budget)) {
    budget.left -= 1
    const [next] = await db.query<{ id: string; email: string }>(DIFFERENT, [MADE_UP_ADDRESS])
    if (!next) break
    const [claimed] = await db.query<{ attempts: number }>(CLAIM_SQL, [next.id, next.email])
    // Another run's now.
    if (!claimed) continue
    const [both] = await db.query<Both>(BOTH_SQL, [next.id, MADE_UP_ADDRESS])
    if (!both) continue
    const refused = await tell(db, client, next.id, both)
    if (!refused) {
      await db.query(DONE_SQL, [next.id])
      told += 1
      continue
    }
    await db.query(FAILED_SQL, [next.id, refused.error, refused.again ? waitMinutes(claimed.attempts, LONGEST_WAIT, refused.waitSeconds) : REFUSED_WAIT])
    failed.push({ what: 'consent', error: refused.error })
    if (refused.stop) return { told, failed, stopped: true }
  }
  return { told, failed, stopped: false }
}

// --- An unsubscribe made in Klaviyo

const READ_FROM_SQL = `SELECT to_char((unsubscribes_read_to - ${OVERLAP}) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS since, now()::text AS started FROM klaviyo_settings WHERE id = true`
const READ_TO_SQL = 'UPDATE klaviyo_settings SET unsubscribes_read_to = GREATEST(unsubscribes_read_to, $1::timestamptz) WHERE id = true'
const WHO_SQL = 'SELECT customer_id FROM klaviyo_people WHERE email = $1::text AND subscribed AND told_at < $2::timestamptz'
const LOCK_SQL = 'SELECT marketing_consent AS news FROM customers WHERE id = $1::uuid AND closed_at IS NULL FOR UPDATE'
/** Asked again under the customer's lock: another run may have done it, or they may have been told on again. */
const LEFT_SQL = 'UPDATE klaviyo_people SET subscribed = false WHERE customer_id = $1::uuid AND email = $2::text AND subscribed AND told_at < $3::timestamptz RETURNING customer_id'
const NEWS_OFF_SQL = 'UPDATE customers SET marketing_consent = false WHERE id = $1::uuid'

/** The audit row for news turned on or off here by what they did in Klaviyo. */
const saidInKlaviyo = (customerId: string, requestId: string, said: { how: 'unsubscribed'; marketingConsent: false } | { how: 'confirmed'; marketingConsent: true }) => ({
  actorType: 'system' as const,
  actorId: null,
  action: 'customer.marketing_consent',
  entityType: 'customer',
  entityId: customerId,
  requestId,
  details: { channel: 'klaviyo', ...said },
})

async function turnOff(db: Db, left: KlaviyoPerson, requestId: string): Promise<number> {
  const email = plain(left.email)
  let off = 0
  for (const { customer_id: customerId } of await db.query<{ customer_id: string }>(WHO_SQL, [email, left.at])) {
    off += await db.transaction(async (tx) => {
      const [customer] = await tx.query<{ news: boolean }>(LOCK_SQL, [customerId])
      if (!customer) return 0
      const [person] = await tx.query(LEFT_SQL, [customerId, email, left.at])
      if (!person || !customer.news) return 0
      await tx.query(NEWS_OFF_SQL, [customerId])
      await audit.record(tx, saidInKlaviyo(customerId, requestId, { how: 'unsubscribed', marketingConsent: false }))
      return 1
    })
  }
  return off
}

/** Reads who unsubscribed in Klaviyo since the last read, and turns their news off here. */
export async function readUnsubscribes(db: Db, client: KlaviyoClient, requestId: string): Promise<{ left: number; failed: Failure[]; stopped: boolean }> {
  const [from] = await db.query<{ since: string; started: string }>(READ_FROM_SQL)
  if (!from) return { left: 0, failed: [{ what: 'unsubscribes', error: 'klaviyo_settings has no row' }], stopped: false }
  const answer = await client.unsubscribesSince(from.since)
  if (!answer.ok) return { left: 0, failed: [{ what: 'unsubscribes', error: answer.error }], stopped: answer.stop }
  let left = 0
  for (const one of answer.data) left += await turnOff(db, one, requestId)
  await db.query(READ_TO_SQL, [from.started])
  return { left, failed: [], stopped: false }
}

// --- A sign-up confirmed in Klaviyo (W107)

/** How far back each read of who joined the list goes. */
const CONFIRMED_WITHIN_DAYS = 30
const TO_TICK_SQL = 'SELECT id, lower(btrim(email)) AS email FROM customers WHERE lower(btrim(email)) = ANY ($1::text[]) AND closed_at IS NULL AND marketing_consent IS NOT TRUE ORDER BY id'
const STILL_TO_TICK_SQL = 'SELECT id FROM customers WHERE id = $1::uuid AND lower(btrim(email)) = $2::text AND closed_at IS NULL AND marketing_consent IS NOT TRUE FOR UPDATE'
/**
 * Asked under the customer's lock: whether their news being off is an answer given since they confirmed. It is when
 *  - Klaviyo was last told they want news, so it was turned off here since, and Klaviyo is still to hear of it;
 *  - Klaviyo was told of them after they confirmed, and told no;
 *  - a "no" of theirs is on record since they confirmed.
 * A change of address Klaviyo is still to be told of waits for that too, or the old address would never be taken off.
 */
const SAID_NO_SQL = `
SELECT EXISTS (SELECT 1 FROM klaviyo_people p WHERE p.customer_id = $1::uuid AND (p.subscribed OR p.told_at >= $3::timestamptz OR p.email <> $2::text))
    OR EXISTS (SELECT 1 FROM audit_log a WHERE a.action = 'customer.marketing_consent' AND a.entity_type = 'customer' AND a.entity_id = $1::uuid::text
                  AND a.details ->> 'marketingConsent' = 'false' AND a.at >= $3::timestamptz) AS since`
const NEWS_ON_SQL = 'UPDATE customers SET marketing_consent = true WHERE id = $1::uuid'
/** Klaviyo knows already, so the run doesn't tell it (it would ask them to confirm again), and an unsubscribe from now on counts. */
const KNOWS_SQL = `
INSERT INTO klaviyo_people (customer_id, email, subscribed, told_at) VALUES ($1::uuid, $2::text, true, $3::timestamptz)
ON CONFLICT (customer_id) DO UPDATE SET subscribed = true, told_at = EXCLUDED.told_at`

/** Reads who confirmed a sign-up in Klaviyo in the last 30 days, and turns their news on here, where they have an open account and haven't said no since. */
export async function readConfirmed(db: Db, client: KlaviyoClient, requestId: string): Promise<{ confirmed: number; failed: Failure[] }> {
  const since = new Date(Date.now() - CONFIRMED_WITHIN_DAYS * 24 * 60 * 60_000).toISOString().replace(/\.\d+Z$/, 'Z')
  const answer = await client.confirmedSince(since)
  if (!answer.ok) return { confirmed: 0, failed: [{ what: 'confirmed', error: answer.error }] }
  const when = new Map(answer.data.filter((one) => !isMadeUp(one.email)).map((one) => [plain(one.email), one.at]))
  if (when.size === 0) return { confirmed: 0, failed: [] }
  let confirmed = 0
  for (const { id, email } of await db.query<{ id: string; email: string }>(TO_TICK_SQL, [[...when.keys()]])) {
    const at = when.get(email)
    if (at === undefined) continue
    confirmed += await db.transaction(async (tx) => {
      if (!(await tx.query(STILL_TO_TICK_SQL, [id, email]))[0]) return 0
      const [no] = await tx.query<{ since: boolean }>(SAID_NO_SQL, [id, email, at])
      if (no?.since !== false) return 0
      await tx.query(NEWS_ON_SQL, [id])
      await tx.query(KNOWS_SQL, [id, email, at])
      await audit.record(tx, saidInKlaviyo(id, requestId, { how: 'confirmed', marketingConsent: true }))
      return 1
    })
  }
  return { confirmed, failed: [] }
}
