import { readFileSync } from 'node:fs'
import path from 'node:path'

// Brief W149: migration 061's file and its Down, for its own test and for the older migrations' tests that hold what 061 changes
// (the email kinds' check). The saved schema carries 061 before the lead applies it on live, as it carried 038 to 060.

export const MIGRATION_061 = path.resolve(__dirname, '../../../../supabase/migrations/061_membership_credits_adjusted_email.sql')

/** The file as the lead applies it. */
export const SQL_061 = readFileSync(MIGRATION_061, 'utf8')

/** 061's Down as one script, from its footer, as it says to run it (in one transaction). */
export const DOWN_061: string = (() => {
  const lines = SQL_061.split('\n')
  const down = lines.findIndex((line) => line.startsWith('-- Down ('))
  const statements = lines.slice(down + 1).filter((line) => line.startsWith('--   '))
  if (down < 0 || statements.length === 0) throw new Error("Migration 061's Down wasn't found.")
  return statements.map((line) => line.replace(/^-- {3}/, '')).join('\n')
})()
