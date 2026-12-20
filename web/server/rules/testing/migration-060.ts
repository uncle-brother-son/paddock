import { readFileSync } from 'node:fs'
import path from 'node:path'

// Brief W134 item 9: migration 060's file and its Down, for its own test and for the older tests that hold the function it
// replaces (reassign_session_bands). The saved schema carries 060 before the lead applies it on live, as it carried 038 to 059.

/** The file as the lead applies it. */
export const SQL_060 = readFileSync(path.resolve(__dirname, '../../../../supabase/migrations/060_private_sessions_are_rebanded_too.sql'), 'utf8')
const LINES = SQL_060.split('\n')

/** The function 060 leaves, as a statement its owner can run. */
export const REBAND_060 = SQL_060.slice(SQL_060.indexOf('\nCREATE OR REPLACE FUNCTION') + 1, SQL_060.indexOf('\n$function$;') + '\n$function$;'.length)

/** 060's Down as one script, its comment marks taken off. */
export const DOWN_060 = LINES.slice(LINES.findIndex((line) => line.startsWith('-- Down (')) + 1)
  .map((line) => line.replace(/^--( {3})?/, ''))
  .join('\n')

/** The file's queries under a heading, each with the answer it says to expect. */
export const checksIn060 = (heading: string): Array<{ sql: string; expected: string }> => {
  const from = LINES.findIndex((line) => line.startsWith(heading))
  if (from < 0) throw new Error(`Migration 060 has no "${heading}".`)
  const end = LINES.findIndex((line, i) => i > from && (line === '--' || line === ''))
  const part = LINES.slice(from, end)
  return part.flatMap((line, i) => (/^-- {9}SELECT /.test(line) ? [{ sql: line.replace(/^-- {9}/, ''), expected: (part.slice(i + 1).find((one) => /^-- {5}-> /.test(one)) as string).replace(/^-- {5}-> /, '') }] : []))
}
