import { readFileSync } from 'node:fs'
import path from 'node:path'

// Brief W92j (the W92 account plan 5.2 "W92j"; Q-A6 / WQ238): migration 045's file and its Down, for its own test, for
// the tests that take an older migration out and put it back (migration-040.test.ts: 040 made email_outbox_kind_check
// with six kinds and 044 made it eleven, so each put back alone leaves the check without 045's one; migration-044.test.ts
// takes 045 out first, to hold 044 as it was applied), and for the test of a change of email made before 045 is applied
// (customer/email-change.test.ts). The saved schema carries 045 before the lead applies it on live, as it carried 038 to
// 044.

export const MIGRATION_045 = path.resolve(__dirname, '../../../../supabase/migrations/045_email_outbox_email_changed_notice.sql')

/** The file as the lead applies it. */
export const SQL_045 = readFileSync(MIGRATION_045, 'utf8')

/** 045's Down, from its footer: each statement, its comment mark taken off. */
export const DOWN_045_STATEMENTS: readonly string[] = (() => {
  const lines = SQL_045.split('\n')
  const from = lines.findIndex((line) => line.startsWith('-- Down ('))
  if (from < 0) throw new Error("Migration 045's Down wasn't found.")
  return lines
    .slice(from + 1)
    .filter((line) => /^-- {3}\S/.test(line))
    .map((line) => line.replace(/^-- {3}/, ''))
})()

/** The Down as one script, as its footer says to run it (in one transaction). */
export const DOWN_045 = DOWN_045_STATEMENTS.join('\n')
