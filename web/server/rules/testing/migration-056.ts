import { readFileSync } from 'node:fs'
import path from 'node:path'
import { allocationIn } from './migration-042'

// Brief W96: migration 056's file and its Down, for its own test and for the older migrations' tests that hold what 056
// changes (the email kinds' check, the credit job). The saved schema carries 056 before the lead applies it on live, as it
// carried 038 to 055.

export const MIGRATION_056 = path.resolve(__dirname, '../../../../supabase/migrations/056_membership_plan_changes.sql')

/** The file as the lead applies it. */
export const SQL_056 = readFileSync(MIGRATION_056, 'utf8')

/** The allocate_membership_credit_periods 056 leaves (the file's own): the saved schema's. */
export const AFTER_056 = allocationIn(SQL_056)

/** 056's Down as one script, from its footer, as it says to run it (in one transaction): its comment marks taken off, the function's body and its blank lines kept. */
export const DOWN_056: string = (() => {
  const lines = SQL_056.split('\n')
  const down = lines.findIndex((line) => line.startsWith('-- Down ('))
  const from = lines.findIndex((line, i) => i > down && line.startsWith('--   '))
  if (down < 0 || from < 0) throw new Error("Migration 056's Down wasn't found.")
  return lines
    .slice(from)
    .map((line) => line.replace(/^--( {3})?/, ''))
    .join('\n')
})()
