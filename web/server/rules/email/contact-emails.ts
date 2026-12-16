// Brief W102: the two emails a message sent with the Contact page's form owes, written into the outbox (outbox.ts) in the
// transaction that saves the message (contact/messages.ts), so they are owed exactly when it is kept:
//  - `contact_message`, to the club: the Email in Site Settings as it was then (none there: the row has no address, and
//    compose.ts sends it to the club's reply-to address);
//  - `contact_message_received`, to whoever wrote.
// The rows hold the message's id and nothing of what was typed but the sender's address: compose.ts reads the rest as each
// is sent. Migration 051 lets the table hold the two kinds (with the table the messages are in, so there is never one
// without the other), and its nightly clear-out deletes them with their message.
import 'server-only'
import type { Tx } from '@/server/db'

const QUEUE_SQL = `
INSERT INTO email_outbox (key, kind, subject_id, recipient)
VALUES ('contact_message:' || $1::text, 'contact_message', $1::uuid, $2::text),
       ('contact_message_received:' || $1::text, 'contact_message_received', $1::uuid, $3::text)
RETURNING key`

/** Both rows, due at once. Answers their keys, for the route to send once this has committed. */
export async function queueContactEmails(tx: Tx, message: { id: string; email: string }, clubEmail: string | null): Promise<string[]> {
  return (await tx.query<{ key: string }>(QUEUE_SQL, [message.id, clubEmail, message.email])).map((row) => row.key)
}
