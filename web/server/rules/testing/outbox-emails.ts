import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Db } from '@/server/db'
import { composeEmail, type Composed, type ComposedEmail, type EmailConfig } from '@/server/rules/email/compose'
import type { OutboxRow } from '@/server/rules/email/outbox'

/*
 * W104: what the new emails' tests read of the outbox, and make of it: a row as the drain claims it, the email it makes,
 * and the email as a mail client that shows no HTML shows it. Each test file mocks its own database connection.
 */

export const OUTBOX_CONFIG: EmailConfig = { sanity: null, site: 'https://paddock.test', linkSecret: 'w104-the-link-signing-secret-for-these-tests-only', clubAddress: 'hello@paddock.test', staffAddress: 'orders@paddock.test' }

/** 053's own row, with everything from 1 November on told of. */
export const EMAILS_FROM_SQL = "INSERT INTO email_settings (emails_from, new_booking_emails_from) VALUES ('2026-11-01 00:00:00+00', '2026-11-01 00:00:00+00')"

/** As Close my account leaves the record (customers_closed_check): the mark, a made-up address, the old one kept apart. */
export const CLOSE_ACCOUNT_SQL =
  "UPDATE customers SET closed_at = now(), closed_email = email, email = 'closed-' || id || '@closed.invalid', closed_auth_user_id = auth_user_id, auth_user_id = NULL WHERE id = $1"

const ROW = `SELECT id, key, kind, order_id, subject_id, recipient, details, attempts, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at FROM email_outbox`
const NO_BREAK_SPACE = String.fromCodePoint(0xa0)

export const linesOf = (email: ComposedEmail): string[] =>
  email.text
    .split('\n')
    .map((line) => line.replaceAll(NO_BREAK_SPACE, ' ').trim())
    .filter((line) => line !== '')

/** With W104_EMAILS_OUT set, the email as it is sent, for its pictures. */
export function keepEmail(name: string, email: ComposedEmail): void {
  const out = process.env.W104_EMAILS_OUT
  if (!out) return
  mkdirSync(out, { recursive: true })
  writeFileSync(path.join(out, `${name}.html`), email.html)
  writeFileSync(path.join(out, `${name}.txt`), `Subject: ${email.subject}\nTo: ${email.to}\n\n${email.text}`)
}

export interface OutboxReads {
  rows(kind: string): Promise<OutboxRow[]>
  row(key: string): Promise<OutboxRow>
  made(key: string): Promise<Composed>
  emailOf(key: string): Promise<ComposedEmail>
}

export function outboxReads(db: () => Db): OutboxReads {
  const row = async (key: string): Promise<OutboxRow> => {
    const sql = `${ROW} WHERE key = $1`
    const [found] = await db().query<OutboxRow>(sql, [key])
    if (!found) throw new Error(`No outbox row ${key}`)
    return found
  }
  const made = async (key: string): Promise<Composed> => composeEmail(db(), await row(key), OUTBOX_CONFIG)
  return {
    row,
    made,
    rows: (kind) => {
      const sql = `${ROW} WHERE kind = $1 ORDER BY created_at, key`
      return db().query<OutboxRow>(sql, [kind])
    },
    async emailOf(key) {
      const answer = await made(key)
      if (answer.kind !== 'email') throw new Error(`${key} made no email: ${JSON.stringify(answer)}`)
      return answer.email
    },
  }
}
