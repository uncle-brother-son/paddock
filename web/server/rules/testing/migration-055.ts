import { readFileSync } from 'node:fs'
import path from 'node:path'
import { allocationIn } from './migration-042'

// Brief W110: migration 055's file and its Down, for its own test and for the older migrations' tests that hold what 055
// changes (the email kinds' check, the credit job, the one-a-day rule). The saved schema carries 055 before the lead
// applies it on live, as it carried 038 to 054.

export const MIGRATION_055 = path.resolve(__dirname, '../../../../supabase/migrations/055_wix_import.sql')

/** The file as the lead applies it. */
export const SQL_055 = readFileSync(MIGRATION_055, 'utf8')

/** The allocate_membership_credit_periods 055 leaves (the file's own): the saved schema's. */
export const AFTER_055 = allocationIn(SQL_055)

/** 055's Down as one script, from its footer, as it says to run it (in one transaction): its comment marks taken off, function bodies and their blank lines kept. */
export const DOWN_055: string = (() => {
  const lines = SQL_055.split('\n')
  const down = lines.findIndex((line) => line.startsWith('-- Down ('))
  const from = lines.findIndex((line, i) => i > down && line.startsWith('--   '))
  if (down < 0 || from < 0) throw new Error("Migration 055's Down wasn't found.")
  return lines
    .slice(from)
    .map((line) => line.replace(/^--( {3})?/, ''))
    .join('\n')
})()
