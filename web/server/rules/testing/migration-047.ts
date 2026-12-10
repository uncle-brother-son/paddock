import { readFileSync } from 'node:fs'
import path from 'node:path'

// Brief W92o (backend log 21; WQ242, WQ244; the W92 account plan's L-A8 and L-A12): migration 047's file and its Down,
// for its own test and for the tests that take an older migration out and put it back. 047's four columns are the last on
// customers and its three kinds the last in the outbox's check, so a test that takes out 023, 039 or 043 (whose columns
// come before them), or 044, 045 or 046 (whose kinds do), takes 047 out first and puts it back last. The saved schema
// carries 047 before the lead applies it on live, as it carried 038 to 046.

export const MIGRATION_047 = path.resolve(__dirname, '../../../../supabase/migrations/047_close_account.sql')

/** The file as the lead applies it. */
export const SQL_047 = readFileSync(MIGRATION_047, 'utf8')

/** 047's Down, from its footer: each statement, its comment mark taken off. */
export const DOWN_047_STATEMENTS: readonly string[] = (() => {
  const lines = SQL_047.split('\n')
  const from = lines.findIndex((line) => line.startsWith('-- Down ('))
  if (from < 0) throw new Error("Migration 047's Down wasn't found.")
  return lines
    .slice(from + 1)
    .filter((line) => /^-- {3}\S/.test(line))
    .map((line) => line.replace(/^-- {3}/, ''))
})()

/** The Down as one script, as its footer says to run it (in one transaction). */
export const DOWN_047 = DOWN_047_STATEMENTS.join('\n')

/**
 * The roles live has and a throwaway Postgres doesn't: 047 names three of them (it takes the login function and the code
 * table away from each), so they must be there before it is applied. `supabase_admin` is live's superuser, for the
 * header's check of who may call the function. Safe to run twice.
 */
export const LIVE_ROLES_SQL = `DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_admin') THEN CREATE ROLE supabase_admin NOLOGIN SUPERUSER; END IF;
END $$;`

/** 047's two statements on the outbox's kinds alone, for a test that only takes the kinds out and puts them back. */
export const KINDS_047: string = (() => {
  const lines = SQL_047.split('\n').filter((line) => line.startsWith('ALTER TABLE public.email_outbox '))
  if (lines.length !== 2) throw new Error("Migration 047's two statements on the outbox's check weren't found.")
  return lines.join('\n')
})()
