import { readFileSync } from 'node:fs'
import path from 'node:path'

// Brief W92c2 (WQ201): migration 042's allocate_membership_credit_periods, for the tests that hold the saved schema's
// copy of that function (migration-029.test.ts, migration-042.test.ts). The saved schema carries 042 before the lead
// applies it on live, as it carried 038 to 041.

export const MIGRATION_042 = path.resolve(__dirname, '../../../../supabase/migrations/042_addon_credits_each_credit_period.sql')

/** A file's allocate_membership_credit_periods as pg_get_functiondef answers it: from CREATE to its end, no semicolon. */
export function allocationIn(sql: string): string {
  const lines = sql.split('\n')
  const from = lines.findIndex((line) => line.startsWith('CREATE OR REPLACE FUNCTION public.allocate_membership_credit_periods()'))
  const to = lines.findIndex((line, index) => index > from && line === '$function$;')
  if (from < 0 || to < 0) throw new Error('No allocate_membership_credit_periods in the file.')
  return `${lines
    .slice(from, to + 1)
    .join('\n')
    .replace(/;$/, '')}\n`
}

/** The function 042 leaves (the file's own). */
export const AFTER_042 = allocationIn(readFileSync(MIGRATION_042, 'utf8'))
