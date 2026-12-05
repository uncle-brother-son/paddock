import { readFileSync } from 'node:fs'
import path from 'node:path'

// Brief W92d (L-A15, backend log 28): migration 043's file and its Down, for its own test and for the tests that take
// an older migration out and put it back (migration-023.test.ts, migration-039.test.ts). 043's three columns come after
// 039's customers.sms_consent_at, so 039 put back alone would put its column after them: 043 is taken out first and put
// back last. The saved schema carries 043 before the lead applies it on live, as it carried 038 to 042.

export const MIGRATION_043 = path.resolve(__dirname, '../../../../supabase/migrations/043_saved_card_expiry_booking_reminders.sql')

/** The file as the lead applies it. */
export const SQL_043 = readFileSync(MIGRATION_043, 'utf8')

/** 043's Down, from its footer: each statement, its comment mark taken off. */
export const DOWN_043_STATEMENTS: readonly string[] = (() => {
  const lines = SQL_043.split('\n')
  const from = lines.findIndex((line) => line.startsWith('-- Down ('))
  if (from < 0) throw new Error("Migration 043's Down wasn't found.")
  return lines
    .slice(from + 1)
    .filter((line) => /^-- {3}\S/.test(line))
    .map((line) => line.replace(/^-- {3}/, ''))
})()

/** The Down as one script, as its footer says to run it (in one transaction). */
export const DOWN_043 = DOWN_043_STATEMENTS.join('\n')
