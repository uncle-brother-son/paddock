import { readFileSync } from 'node:fs'
import path from 'node:path'

// Brief W123: migration 058's file and its Down, for its own test and for the older migrations' tests that hold what 058 changes
// (the nightly job). The saved schema carries 058 before the lead applies it on live, as it carried 038 to 056.

export const MIGRATION_058 = path.resolve(__dirname, '../../../../supabase/migrations/058_session_labels.sql')

/** The file as the lead applies it. */
export const SQL_058 = readFileSync(MIGRATION_058, 'utf8')

/** The nightly job 058 leaves (the file's own): the saved schema's. */
export const JOB_058 = SQL_058.slice(SQL_058.indexOf('\nCREATE OR REPLACE FUNCTION') + 1, SQL_058.indexOf('\nend $function$;') + '\nend $function$;'.length)

/** 058's Down as one script, from its footer, as it says to run it (in one transaction): its comment marks taken off. */
export const DOWN_058: string = (() => {
  const lines = SQL_058.split('\n')
  const down = lines.findIndex((line) => line.startsWith('-- Down ('))
  const from = lines.findIndex((line, i) => i > down && line.startsWith('--   '))
  if (down < 0 || from < 0) throw new Error("Migration 058's Down wasn't found.")
  return lines
    .slice(from)
    .map((line) => line.replace(/^--( {3})?/, ''))
    .join('\n')
})()
