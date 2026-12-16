import { readFileSync } from 'node:fs'
import path from 'node:path'

// Brief W106: migration 054's file and its Down, for its own test. The saved schema carries 054 before the lead applies it
// on live, as it carried 038 to 053. It adds three tables and changes nothing older, so of the older migrations' tests only 050's
// takes it out first: that one counts the tables.

export const MIGRATION_054 = path.resolve(__dirname, '../../../../supabase/migrations/054_klaviyo.sql')

/** The file as the lead applies it. */
export const SQL_054 = readFileSync(MIGRATION_054, 'utf8')

/** 054's Down, from its footer: each statement, its comment mark taken off. */
export const DOWN_054_STATEMENTS: readonly string[] = (() => {
  const lines = SQL_054.split('\n')
  const from = lines.findIndex((line) => line.startsWith('-- Down ('))
  if (from < 0) throw new Error("Migration 054's Down wasn't found.")
  return lines
    .slice(from + 1)
    .filter((line) => /^-- {3}\S/.test(line))
    .map((line) => line.replace(/^-- {3}/, ''))
})()

/** The Down as one script, as its footer says to run it (in one transaction). */
export const DOWN_054 = DOWN_054_STATEMENTS.join('\n')
