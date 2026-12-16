import { readFileSync } from 'node:fs'
import path from 'node:path'

// Brief W103: migration 052's file and its Down, for its own test and for migration-051.test.ts and migration-050.test.ts,
// which hold the checks 051 and 050 made: 052's three kinds are the last in the check, so those files take 052 out first.
// The saved schema carries 052 before the lead applies it on live, as it carried 038 to 051.

export const MIGRATION_052 = path.resolve(__dirname, '../../../../supabase/migrations/052_payment_emails.sql')

/** The file as the lead applies it. */
export const SQL_052 = readFileSync(MIGRATION_052, 'utf8')

/** 052's Down, from its footer: each statement, its comment mark taken off. */
export const DOWN_052_STATEMENTS: readonly string[] = (() => {
  const lines = SQL_052.split('\n')
  const from = lines.findIndex((line) => line.startsWith('-- Down ('))
  if (from < 0) throw new Error("Migration 052's Down wasn't found.")
  return lines
    .slice(from + 1)
    .filter((line) => /^-- {3}\S/.test(line))
    .map((line) => line.replace(/^-- {3}/, ''))
})()

/** The Down as one script, as its footer says to run it (in one transaction). */
export const DOWN_052 = DOWN_052_STATEMENTS.join('\n')
