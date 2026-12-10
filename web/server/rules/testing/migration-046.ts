import { readFileSync } from 'node:fs'
import path from 'node:path'

// Brief W92lmn (WQ247; the W92 account plan's W92m and W92n): migration 046's file and its Down, for its own test, for
// the tests that take an older migration out and put it back (migration-040.test.ts and customer/email-change.test.ts put
// 046 back after the ones they put back; migration-044.test.ts and migration-045.test.ts take 046 out first, to hold each
// as it was applied), and for the tests of a booking moved or paid for before 046 is applied
// (customer/booking-changes-move.test.ts). The saved schema carries 046 before the lead applies it on live, as it carried
// 038 to 045.

export const MIGRATION_046 = path.resolve(__dirname, '../../../../supabase/migrations/046_email_outbox_booking_change_kinds.sql')

/** The file as the lead applies it. */
export const SQL_046 = readFileSync(MIGRATION_046, 'utf8')

/** 046's Down, from its footer: each statement, its comment mark taken off. */
export const DOWN_046_STATEMENTS: readonly string[] = (() => {
  const lines = SQL_046.split('\n')
  const from = lines.findIndex((line) => line.startsWith('-- Down ('))
  if (from < 0) throw new Error("Migration 046's Down wasn't found.")
  return lines
    .slice(from + 1)
    .filter((line) => /^-- {3}\S/.test(line))
    .map((line) => line.replace(/^-- {3}/, ''))
})()

/** The Down as one script, as its footer says to run it (in one transaction). */
export const DOWN_046 = DOWN_046_STATEMENTS.join('\n')
