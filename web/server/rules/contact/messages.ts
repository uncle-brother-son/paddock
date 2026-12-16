// Brief W102: a message sent with the Contact page's form (POST /api/v1/shop/contact). Saved first, in contact_messages
// (migration 051), with its two emails owed by the same transaction (email/contact-emails.ts): a message the sender is told
// was sent is one the club has, and its emails are tried until they go or staff are told.
//
// Five messages a London day for one email address, the number a guest's waiver email has (customer/resend-limits.ts), so
// the form can't fill somebody's inbox with "We've got your message": anyone can type anyone's address into it. There is
// no wait between one message and the next, as that email has: a second message a minute after the first is a person
// adding what they forgot. Counted in the table itself, whatever capitals the address is typed with, one press at a time
// for one address (the lock below), so presses sent together can't all find room. The route's own limit and Turnstile
// come before any of this.
//
// Kept 12 months, then deleted with their emails' rows by the database's own nightly job (051, purge_contact_messages).
import 'server-only'
import type { ContactMessageInput } from '@/contracts'
import type { Db } from '@/server/db'
import { queueContactEmails } from '@/server/rules/email/contact-emails'
import { websiteRefusal } from '@/server/rules/orders/website-order'

export const CONTACT_MESSAGES_PER_DAY = 5

const LOCK_SQL = 'SELECT pg_advisory_xact_lock(hashtext($1::text))'
const TODAY_SQL = `
SELECT count(*)::int AS today
  FROM contact_messages
 WHERE lower(email) = lower($1::text)
   AND created_at >= (((now() AT TIME ZONE 'Europe/London')::date)::timestamp AT TIME ZONE 'Europe/London')`
const SAVE_SQL = `
INSERT INTO contact_messages (name, email, mobile, subject, order_number, message)
VALUES ($1::text, $2::text, $3::text, $4::text, $5::text, $6::text)
RETURNING id`

/** A field typed on one line, as one line: it goes in an email's subject. */
const oneLine = (typed: string): string => typed.replace(/\s+/g, ' ').trim()
const orNull = (typed: string | undefined): string | null => oneLine(typed ?? '') || null

/** Saves the message and owes its emails. Answers their keys. `clubEmail`: Site Settings' Email, null when there is none. */
export async function saveContactMessage(db: Db, input: ContactMessageInput, options: { clubEmail: string | null }): Promise<{ emails: string[] }> {
  const email = input.email.trim()
  return db.transaction(async (tx) => {
    // The lock is a statement of its own: the count after it sees what the press before this one saved.
    await tx.query(LOCK_SQL, [`contact:${email.toLowerCase()}`])
    const [sent] = await tx.query<{ today: number }>(TODAY_SQL, [email])
    if ((sent?.today ?? 0) >= CONTACT_MESSAGES_PER_DAY) throw websiteRefusal('too_many_tries', { logDetail: 'contact form: this email address has sent its messages for today' })
    const [saved] = await tx.query<{ id: string }>(SAVE_SQL, [oneLine(input.name), email, orNull(input.mobile), input.subject, orNull(input.orderNumber), input.message.trim()])
    if (!saved) throw new Error('The contact form message was not written.')
    return { emails: await queueContactEmails(tx, { id: saved.id, email }, options.clubEmail) }
  })
}
