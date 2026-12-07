import { readFileSync } from 'node:fs'
import path from 'node:path'

// Brief W92f (the W92 account plan 5.2 "W92f"): migration 044's file and its Down, for its own test and for the test
// that takes an older migration out and puts it back (migration-040.test.ts: 040 made email_outbox_kind_check with six
// kinds, so 040 put back alone leaves the check without 044's five, three from W92f and two from W92g; 044 is put back
// after it). The saved schema carries 044 before the lead applies it on live, as it carried 038 to 043.

export const MIGRATION_044 = path.resolve(__dirname, '../../../../supabase/migrations/044_email_outbox_cancel_kinds.sql')

/** The file as the lead applies it. */
export const SQL_044 = readFileSync(MIGRATION_044, 'utf8')

/** 044's Down, from its footer: each statement, its comment mark taken off. */
export const DOWN_044_STATEMENTS: readonly string[] = (() => {
  const lines = SQL_044.split('\n')
  const from = lines.findIndex((line) => line.startsWith('-- Down ('))
  if (from < 0) throw new Error("Migration 044's Down wasn't found.")
  return lines
    .slice(from + 1)
    .filter((line) => /^-- {3}\S/.test(line))
    .map((line) => line.replace(/^-- {3}/, ''))
})()

/** The Down as one script, as its footer says to run it (in one transaction). */
export const DOWN_044 = DOWN_044_STATEMENTS.join('\n')
