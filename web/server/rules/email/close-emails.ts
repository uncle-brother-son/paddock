// Brief W92o (L-A9, L-A12; Q-A9; WQ244): the three emails of Close my account and Download my data, each written into the
// outbox (outbox.ts) in its press's own transaction, so it exists exactly when the press did. Migration 047 lets the
// table hold the kinds.
//   account_close_code   the six digits, to the account's address. The digits are stored nowhere: the Worker's signing
//                        secret makes them from the code's id (`closeCodeOf`), so every try makes the same email;
//   account_closed       "your account is closed", to the address the account had. The row keeps that address, and what the
//                        close did to their memberships and passes: once the close commits the record has neither;
//   data_export          the copy of everything the club holds about them (customer/data-export.ts), made when it is sent:
//                        the row keeps only who asked and the address, never the data.
// compose.ts makes the three. Kept out of outbox.ts, as the others are: this file imports nothing that can reach back.
import 'server-only'
import type { AccountCloseQuote } from '@/contracts'
import type { Tx } from '@/server/db'
import { signedBytes } from '@/server/http/link-token'
import { EMAIL_GIVEN } from './sql'

/** One email a code; one a closed account; one a press that asked for the data. */
export const closeCodeKey = (codeId: string): string => `account_close_code:${codeId}`
export const accountClosedKey = (customerId: string): string => `account_closed:${customerId}`
export const dataExportKey = (customerId: string, pressKey: string): string => `data_export:${customerId}:${pressKey}`

/**
 * The six digits of a code: the first eight bytes the secret signs its id with, as a number, its last six digits (each
 * of the million as likely as another, to within one in ten million million).
 */
export async function closeCodeOf(secret: string, codeId: string): Promise<string> {
  const signed = await signedBytes(secret, `account_close_code:${codeId}`)
  return (new DataView(signed.buffer).getBigUint64(0) % BigInt(1_000_000)).toString().padStart(6, '0')
}

/** What the close did, for its email (the quote the customer confirmed): kept on the row in `details.closed`. */
export type AccountClosedFacts = Pick<AccountCloseQuote, 'memberships' | 'passes' | 'detailsKeptUntil'>

/** `$1` the key, `$2` the subject, `$3` the address, `$4` `details`. */
const queueSql = (kind: 'account_close_code' | 'account_closed' | 'data_export'): string => `
INSERT INTO email_outbox (key, kind, subject_id, recipient, details)
SELECT $1::text, '${kind}', $2::uuid, btrim($3::text), $4::jsonb
 WHERE ${EMAIL_GIVEN('$3::text')}
ON CONFLICT (key) DO NOTHING
RETURNING key`
const CODE_SQL = queueSql('account_close_code')
const CLOSED_SQL = queueSql('account_closed')
const EXPORT_SQL = queueSql('data_export')

const keysOf = (rows: ReadonlyArray<{ key: string }>): string[] => rows.map((row) => row.key)

/** The code's email, due at once. Answers its key (none: the account has no address). */
export const queueCloseCodeEmail = async (tx: Tx, codeId: string, email: string): Promise<string[]> =>
  keysOf(await tx.query<{ key: string }>(CODE_SQL, [closeCodeKey(codeId), codeId, email, {}]))

/** "Your account is closed", to the address the account had, due at once. */
export const queueAccountClosedEmail = async (tx: Tx, customerId: string, email: string, closed: AccountClosedFacts): Promise<string[]> =>
  keysOf(await tx.query<{ key: string }>(CLOSED_SQL, [accountClosedKey(customerId), customerId, email, { closed }]))

/** The copy of their data, due at once. */
export const queueDataExportEmail = async (tx: Tx, customerId: string, email: string, pressKey: string): Promise<string[]> =>
  keysOf(await tx.query<{ key: string }>(EXPORT_SQL, [dataExportKey(customerId, pressKey), customerId, email, {}]))
