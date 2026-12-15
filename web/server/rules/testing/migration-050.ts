import { readFileSync } from 'node:fs'
import path from 'node:path'

// Brief W92z2 (the W92z audit's S-presignup, M-herd-rpc and N-emails 5 and 6; WQ264): migration 050's file and its Down,
// for its own test and for the tests that take an older migration out and put it back. 050's two kinds are the last in
// the outbox's check, so a test that takes out 044, 045, 046, 047 or 049 (whose kinds come before them) takes 050 out
// first and puts it back last. The saved schema carries 050 before the lead applies it on live, as it carried 038 to 049.

export const MIGRATION_050 = path.resolve(__dirname, '../../../../supabase/migrations/050_audit_fixes.sql')

/** The file as the lead applies it. */
export const SQL_050 = readFileSync(MIGRATION_050, 'utf8')

/** 050's Down, from its footer: each statement, its comment mark taken off. */
export const DOWN_050_STATEMENTS: readonly string[] = (() => {
  const lines = SQL_050.split('\n')
  const from = lines.findIndex((line) => line.startsWith('-- Down ('))
  if (from < 0) throw new Error("Migration 050's Down wasn't found.")
  return lines
    .slice(from + 1)
    .filter((line) => /^-- {3}\S/.test(line))
    .map((line) => line.replace(/^-- {3}/, ''))
})()

/**
 * The Down as one script, as its footer says to run it (in one transaction). It takes the two kinds and the Worker's
 * DELETE on the opt-outs away. It leaves the hook's function (dropping that while the dashboard's switch is on would
 * fail every sign-in) and the rights 050 took from anon, authenticated and PUBLIC (nothing used them).
 */
export const DOWN_050 = DOWN_050_STATEMENTS.join('\n')

/** 050's two statements on the outbox's kinds alone, for a test that only takes the kinds out and puts them back. */
export const KINDS_050: string = (() => {
  const lines = SQL_050.split('\n').filter((line) => line.startsWith('ALTER TABLE public.email_outbox '))
  if (lines.length !== 2) throw new Error("Migration 050's two statements on the outbox's check weren't found.")
  return lines.join('\n')
})()

/** The hook's function, as Supabase's dashboard switch names it: schema `public`, this name. */
export const HOOK_FUNCTION = 'custom_access_token_hook'

/** What the hook tells Supabase to answer a sign-in by password with (403). */
export const HOOK_REFUSAL = 'Passwords are not used for The Paddock. Sign in with the code we email you.'

/**
 * Supabase Auth's own role, which live has and a throwaway Postgres doesn't: 050 gives it, and nobody else, the hook's
 * function. Like live's it inherits nothing. Run it after migration-047's LIVE_ROLES_SQL. Safe to run twice.
 */
export const AUTH_ROLE_SQL = `DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_auth_admin') THEN CREATE ROLE supabase_auth_admin NOLOGIN NOINHERIT; END IF;
END $$;`
