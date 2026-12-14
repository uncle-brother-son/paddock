import { readFileSync } from 'node:fs'
import path from 'node:path'

// Brief W92p (WQ259, WQ261): migration 049's file and its Down, for its own test and for the tests that take an older
// migration out and put it back. 049's four kinds are the last in the outbox's check, so a test that takes out 044, 045,
// 046 or 047 (whose kinds come before them) takes 049 out first and puts it back last. The saved schema carries 049
// before the lead applies it on live, as it carried 038 to 047.

export const MIGRATION_049 = path.resolve(__dirname, '../../../../supabase/migrations/049_booking_reminders.sql')

/** The file as the lead applies it. */
export const SQL_049 = readFileSync(MIGRATION_049, 'utf8')

/** 049's Down, from its footer: each statement, its comment mark taken off. */
export const DOWN_049_STATEMENTS: readonly string[] = (() => {
  const lines = SQL_049.split('\n')
  const from = lines.findIndex((line) => line.startsWith('-- Down ('))
  if (from < 0) throw new Error("Migration 049's Down wasn't found.")
  return lines
    .slice(from + 1)
    .filter((line) => /^-- {3}\S/.test(line))
    .map((line) => line.replace(/^-- {3}/, ''))
})()

/** The Down as one script, as its footer says to run it (in one transaction). */
export const DOWN_049 = DOWN_049_STATEMENTS.join('\n')

/** 049's two statements on the outbox's kinds alone, for a test that only takes the kinds out and puts them back. */
export const KINDS_049: string = (() => {
  const lines = SQL_049.split('\n').filter((line) => line.startsWith('ALTER TABLE public.email_outbox '))
  if (lines.length !== 2) throw new Error("Migration 049's two statements on the outbox's check weren't found.")
  return lines.join('\n')
})()
