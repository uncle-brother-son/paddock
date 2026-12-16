import { readFileSync } from 'node:fs'
import path from 'node:path'

// Brief W104: migration 053's file and its Down, for its own test and for migration-052.test.ts, migration-051.test.ts and
// migration-050.test.ts, which hold the checks those made: 053's eighteen kinds are the last in the check, so those files
// take 053 out first. The saved schema carries 053 before the lead applies it on live, as it carried 038 to 052.

export const MIGRATION_053 = path.resolve(__dirname, '../../../../supabase/migrations/053_more_emails.sql')

/** The file as the lead applies it. */
export const SQL_053 = readFileSync(MIGRATION_053, 'utf8')

/** 053's Down, from its footer: each statement, its comment mark taken off. */
export const DOWN_053_STATEMENTS: readonly string[] = (() => {
  const lines = SQL_053.split('\n')
  const from = lines.findIndex((line) => line.startsWith('-- Down ('))
  if (from < 0) throw new Error("Migration 053's Down wasn't found.")
  return lines
    .slice(from + 1)
    .filter((line) => /^-- {3}\S/.test(line))
    .map((line) => line.replace(/^-- {3}/, ''))
})()

/** The Down as one script, as its footer says to run it (in one transaction). */
export const DOWN_053 = DOWN_053_STATEMENTS.join('\n')
