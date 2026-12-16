import { readFileSync } from 'node:fs'
import path from 'node:path'

// Brief W102: migration 051's file and its Down, for its own test and for migration-050.test.ts, which holds the check 050
// made: 051's two kinds are the last in it, so that file takes 051 out first. The saved schema carries 051 before the
// lead applies it on live, as it carried 038 to 050.

export const MIGRATION_051 = path.resolve(__dirname, '../../../../supabase/migrations/051_contact_messages.sql')

/** The file as the lead applies it. */
export const SQL_051 = readFileSync(MIGRATION_051, 'utf8')

/** 051's Down, from its footer: each statement, its comment mark taken off. */
export const DOWN_051_STATEMENTS: readonly string[] = (() => {
  const lines = SQL_051.split('\n')
  const from = lines.findIndex((line) => line.startsWith('-- Down ('))
  if (from < 0) throw new Error("Migration 051's Down wasn't found.")
  return lines
    .slice(from + 1)
    .filter((line) => /^-- {3}\S/.test(line))
    .map((line) => line.replace(/^-- {3}/, ''))
})()

/** The Down as one script, as its footer says to run it (in one transaction). */
export const DOWN_051 = DOWN_051_STATEMENTS.join('\n')

/**
 * The part of pg_cron the file uses, which live has and a throwaway Postgres doesn't: the jobs' table, and schedule and
 * unschedule (a job of the same name is changed, as pg_cron's is), with live's other nightly clear-out already there.
 */
export const CRON_SQL = `
  CREATE SCHEMA cron;
  CREATE TABLE cron.job (jobid bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, schedule text, command text, username text DEFAULT CURRENT_USER, active boolean DEFAULT true, jobname text UNIQUE);
  CREATE FUNCTION cron.schedule(job_name text, schedule text, command text) RETURNS bigint LANGUAGE sql AS
    'INSERT INTO cron.job (jobname, schedule, command) VALUES ($1, $2, $3) ON CONFLICT (jobname) DO UPDATE SET schedule = EXCLUDED.schedule, command = EXCLUDED.command RETURNING jobid';
  CREATE FUNCTION cron.unschedule(job_id bigint) RETURNS boolean LANGUAGE sql AS 'DELETE FROM cron.job WHERE jobid = $1 RETURNING true';
  SELECT cron.schedule('purge-api-idempotency', '25 3 * * *', 'select public.purge_api_idempotency();');`
