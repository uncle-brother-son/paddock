import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Db } from '@/server/db'
import { EMAIL_KINDS } from '@/server/rules/email/outbox'
import { FakeStripe } from '@/server/stripe/fake'
import { startTestDatabase } from './database'
import { LIVE_ROLES_SQL } from './migration-047'
import { AUTH_ROLE_SQL, DOWN_050, DOWN_050_STATEMENTS, HOOK_FUNCTION, HOOK_REFUSAL, SQL_050 } from './migration-050'
import { DOWN_051 } from './migration-051'
import { DOWN_052 } from './migration-052'
import { DOWN_053 } from './migration-053'
import { DOWN_054 } from './migration-054'
import { DOWN_055 } from './migration-055'
import { DOWN_056 } from './migration-056'
import { startRealPostgres, type RealPostgres } from './real-postgres'
import { seed } from './replay/scenarios'

// Brief W92z2 (the W92z audit's S-presignup, M-herd-rpc, N-emails 5 and 6; WQ264): migration 050.
//   1. the function for Supabase's access token hook, which refuses a sign-in by password;
//   2. refresh_herd_flags() and rls_auto_enable() no longer everyone's to run;
//   3. anon and authenticated hold no right on any table or view in public, nor on one made later;
//   4. the Worker's role may delete an address that asked for no reminders;
//   5. the email outbox's check widened from 049's twenty-two kinds to twenty-four.
// Written but NOT applied to live; the lead applies it. The saved schema (live-catalog.json, live-schema.sql) carries it
// already, as it carried 038 to 049. The saved schema keeps no rights, so every right 050 gives or takes is held here
// only, with the file applied over live's own roles and rights as they were read on 14 Dec 2026
// (briefs/W92z2-logs/security/live-before-050.txt). What Supabase Auth does with the hook's answer is its own code's
// (v2.199.0, the same folder); this file holds what the function answers for each thing Supabase can send it.

const CATALOG_QUERY = readFileSync(path.join(__dirname, 'live-catalog-query.sql'), 'utf8')
const KIND_CHECK = 'email_outbox_kind_check'
const OPT_OUTS = 'reminder_opt_outs'
const HOOK = `public.${HOOK_FUNCTION}(jsonb)`
/** 040's six, 044's five, 045's one, 046's three, 047's three and 049's four. */
const OLD_KINDS = [
  'order_confirmation',
  'guest_waiver',
  'guest_waiver_signed',
  'gift_card',
  'membership_welcome',
  'staff_new_order',
  'booking_cancelled',
  'event_booking_cancelled',
  'guest_booking_cancelled',
  'membership_cancel_scheduled',
  'membership_cancel_undone',
  'email_changed_notice',
  'booking_moved',
  'guest_booking_moved',
  'booking_confirmed',
  'account_close_code',
  'account_closed',
  'data_export',
  'booking_reminder',
  'guest_booking_reminder',
  'event_moved',
  'guest_event_moved',
] as const
const NEW_KINDS = ['booking_guest_removed', 'event_places_removed'] as const
const definitionOf = (kinds: readonly string[]): string => `CHECK ((kind = ANY (ARRAY[${kinds.map((kind) => `'${kind}'::text`).join(', ')}])))`
const OLD_DEFINITION = definitionOf(OLD_KINDS)
const NEW_DEFINITION = definitionOf([...OLD_KINDS, ...NEW_KINDS])
/** The four rights anon and authenticated hold on live before 050, on every table and view but 047's and 049's. */
const UNUSED_RIGHTS = ['MAINTAIN', 'REFERENCES', 'TRIGGER', 'TRUNCATE'] as const
const EVERY_RIGHT = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER', 'MAINTAIN'] as const

/** The file's own statements, each as one line: the comment lines out, a statement over several lines joined. */
const statements = (): string[] => {
  const body = SQL_050.split('\n').filter((line) => !line.trimStart().startsWith('--'))
  const found: string[] = []
  let current = ''
  let quoted = false
  for (const line of body) {
    current += `${line}\n`
    if ((line.match(/\$\$/g) ?? []).length % 2 === 1) quoted = !quoted
    if (!quoted && /;\s*$/.test(line)) {
      found.push(current.replace(/\s+/g, ' ').trim())
      current = ''
    }
  }
  if (current.trim() !== '') throw new Error(`Migration 050 ends part way through a statement: ${current}`)
  return found
}
/** A header check's SQL: the line indented nine spaces under the line holding `mark`. */
const checkUnder = (mark: string): string => {
  const lines = SQL_050.split('\n')
  const from = lines.findIndex((line) => line.includes(mark))
  const sql = lines.slice(from + 1).find((line) => /^-- {9}\S/.test(line))
  if (from < 0 || !sql) throw new Error(`No check under "${mark}" in migration 050.`)
  return sql.replace(/^-- {9}/, '')
}
/** What the header says a check answers: the `->` line straight under its SQL. */
const answerUnder = (mark: string): string => {
  const lines = SQL_050.split('\n')
  const from = lines.findIndex((line) => line.includes(mark))
  const answer = lines.slice(from + 1).find((line) => /^-- {5}-> /.test(line))
  if (from < 0 || !answer) throw new Error(`No answer under "${mark}" in migration 050.`)
  return answer.replace(/^-- {5}-> /, '')
}

interface Catalog {
  tables: Array<{ name: string; columns: Array<{ name: string; type: string; notNull: boolean; default: string | null }> }>
  constraints: Array<{ table: string; name: string; type: string; definition: string }>
  functions: Array<{ name: string; identity: string; definition: string }>
  [key: string]: unknown
}

/**
 * What Supabase Auth sends the hook (v0hooks.go, CustomAccessTokenInput and AccessTokenClaims): who, what it is about to
 * put in the token, and how the person proved who they are. `amr` is how the session was first made.
 */
const LOGIN = '8a1f2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
const asked = (method: unknown, amr: unknown = [{ method: 'otp', timestamp: 1797282000 }]) => ({
  metadata: { uuid: '0d9c8b7a-6f5e-4d3c-8b2a-1f0e9d8c7b6a', time: '2026-12-14T22:00:00Z', name: 'custom-access-token', ip_address: '203.0.113.7' },
  user_id: LOGIN,
  claims: {
    iss: 'https://example.supabase.co/auth/v1',
    sub: LOGIN,
    aud: ['authenticated'],
    exp: 1797285600,
    iat: 1797282000,
    email: 'sam@example.test',
    phone: '',
    app_metadata: { provider: 'email', providers: ['email'] },
    user_metadata: { email: 'sam@example.test', email_verified: true, phone_verified: false, sub: LOGIN },
    role: 'authenticated',
    aal: 'aal1',
    amr,
    session_id: '5b4a3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d',
    is_anonymous: false,
  },
  authentication_method: method,
})
const REFUSED = { error: { http_code: 403, message: HOOK_REFUSAL } }
/** Every way of proving who you are that Supabase Auth v2.199.0 names (models/factor.go), but a password. */
const OTHER_METHODS = [
  'otp',
  'magiclink',
  'email/signup',
  'email_change',
  'recovery',
  'invite',
  'token_refresh',
  'oauth',
  'totp',
  'mfa/phone',
  'mfa/webauthn',
  'mfa/recovery_code',
  'sso/saml',
  'anonymous',
  'web3',
  'oauth_provider/authorization_code',
  'passkey',
] as const

describe('migration 050 (brief W92z2): no sign-in by password, unused rights taken away, two email kinds', () => {
  let pg: RealPostgres
  let db: Db
  const catalog = async (): Promise<Catalog> => {
    const raw = (await pg.admin.unsafe(CATALOG_QUERY))[0]?.['catalog'] as Catalog | string
    return typeof raw === 'string' ? (JSON.parse(raw) as Catalog) : raw
  }
  const carries = (from: Catalog): boolean => from.constraints.some((one) => one.name === KIND_CHECK && one.definition === NEW_DEFINITION)
  /** A catalogue as 050's Down leaves it: the twenty-two kinds. The hook's function stays (see the Down's own test). */
  const without050 = (from: Catalog): Catalog => ({ ...from, constraints: from.constraints.map((one) => (one.name === KIND_CHECK ? { ...one, definition: OLD_DEFINITION } : one)) })
  /** The file as the lead applies it: one transaction. */
  const apply = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(SQL_050)))
  /** The Down as its footer says to run it: as one transaction. */
  const runDown = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(DOWN_050)))
  const first = async (sql: string): Promise<unknown[]> => Object.values((await pg.admin.unsafe(sql))[0] ?? {})
  const text = async (sql: string): Promise<string> => (await first(sql)).map((value) => (value === null ? 'null' : typeof value === 'object' ? JSON.stringify(value) : String(value))).join(', ')
  /** One statement as `role`, inside a transaction of its own (so the role ends with it). */
  const as = async (role: string, sql: string, params: string[] = []): Promise<Record<string, unknown>[]> =>
    pg.admin.begin(async (tx) => {
      await tx.unsafe(`SET LOCAL ROLE ${role}`)
      return Array.from(await tx.unsafe(sql, params))
    }) as Promise<Record<string, unknown>[]>
  /** The hook, asked as Supabase Auth asks it: `select public.custom_access_token_hook($1)` as its own role. */
  const hook = async (event: unknown, role = 'supabase_auth_admin'): Promise<unknown> => (await as(role, `SELECT public.${HOOK_FUNCTION}($1::text::jsonb) AS answer`, [JSON.stringify(event)]))[0]?.['answer']
  /** A row as the Worker's own role writes one: a key, its kind, and the address. */
  const write = (kind: string, key = `${kind}:${crypto.randomUUID()}`) => db.query("INSERT INTO email_outbox (key, kind, recipient) VALUES ($1, $2, 'bob@example.test')", [key, kind])
  const may = async (role: string, what: string, right: string): Promise<boolean> => (await first(`SELECT has_table_privilege('${role}', '${what}', '${right}') AS may`))[0] === true
  const mayRun = async (role: string, fn: string): Promise<boolean> => (await first(`SELECT has_function_privilege('${role}', '${fn}', 'EXECUTE') AS may`))[0] === true
  /** Every right on a table or view in public held by someone other than anon and authenticated, as `table: who right`. */
  const othersRights = async (): Promise<string[]> =>
    Array.from(
      await pg.admin.unsafe(
        `SELECT c.relname || ': ' || pg_get_userbyid(a.grantee) || ' ' || a.privilege_type AS held
           FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
          WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'v', 'm', 'p', 'f') AND pg_get_userbyid(a.grantee) NOT IN ('anon', 'authenticated')
          ORDER BY 1`
      ),
      (row) => String(row['held'])
    )
  /** How many tables and views in public `role` holds any right on, and which rights. */
  const holds = (role: string): Promise<string> =>
    text(
      `SELECT count(DISTINCT c.oid) AS relations, string_agg(DISTINCT a.privilege_type, ', ' ORDER BY a.privilege_type) AS rights
         FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'v', 'm', 'p', 'f') AND pg_get_userbyid(a.grantee) = '${role}'`
    )

  /**
   * Live's rights as they were before 050 (read on 14 Dec 2026), on this throwaway Postgres: no hook function; the two
   * functions everyone's and the other SECURITY DEFINER ones closed; anon and authenticated with the four unused rights
   * on every table and view but 047's and 049's; and what postgres makes in public given out as live gives it. The two
   * functions' rights are given in live's order (PUBLIC, the owner, the Worker), so the header's own SQL answers to the
   * letter.
   */
  const liveBefore050 = async (): Promise<void> =>
    void (await pg.admin.unsafe(`
      DROP FUNCTION IF EXISTS ${HOOK};
      REVOKE ALL ON FUNCTION public.refresh_herd_flags(), public.rls_auto_enable() FROM PUBLIC, postgres, paddock_worker;
      GRANT EXECUTE ON FUNCTION public.refresh_herd_flags(), public.rls_auto_enable() TO PUBLIC;
      GRANT EXECUTE ON FUNCTION public.refresh_herd_flags(), public.rls_auto_enable() TO postgres;
      GRANT EXECUTE ON FUNCTION public.refresh_herd_flags(), public.rls_auto_enable() TO paddock_worker;
      DO $$ DECLARE f record; BEGIN
        FOR f IN SELECT p.oid::regprocedure::text AS identity FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND p.proname NOT IN ('refresh_herd_flags', 'rls_auto_enable') LOOP
          EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f.identity);
        END LOOP;
      END $$;
      GRANT TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON ALL TABLES IN SCHEMA public TO anon, authenticated;
      REVOKE ALL ON public.account_close_codes, public.${OPT_OUTS} FROM anon, authenticated;
      ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM postgres, anon, authenticated, service_role, paddock_worker;
      ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO postgres;
      ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON TABLES TO anon;
      ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON TABLES TO authenticated;
      ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO service_role;
      ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO paddock_worker;
      ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM postgres, paddock_worker;
      ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO postgres;
      ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO paddock_worker;`))

  beforeAll(async () => {
    pg = await startRealPostgres()
    // W102: 051's table and its two kinds, the last in the check, are in the saved schema too (migration-051.test.ts holds
    // that), and W103's 052, W104's 053, W106's 054, W110's 055 and W96's 056 after it. Taken out first, the latest first, each by its own Down, so this file
    // holds 050 as it was applied.
    await pg.admin.begin((tx) => tx.unsafe(DOWN_056))
    await pg.admin.begin((tx) => tx.unsafe(DOWN_055))
    await pg.admin.begin((tx) => tx.unsafe(DOWN_054))
    await pg.admin.begin((tx) => tx.unsafe(DOWN_053))
    await pg.admin.begin((tx) => tx.unsafe(DOWN_052))
    await pg.admin.begin((tx) => tx.unsafe(DOWN_051))
    db = pg.connect()
    await seed(db, new FakeStripe())
    // Live's roles (047's four and Supabase Auth's own), a role with nothing (it stands for PUBLIC: any role at all), one
    // that may make a table, service_role's rights on what is there, and live's event trigger, which turns row level
    // security on for every table made in public (`ensure_rls`, owner postgres; read on live on 14 Dec 2026).
    await pg.admin.unsafe(`${LIVE_ROLES_SQL}
      ${AUTH_ROLE_SQL}
      CREATE ROLE w92z2_anyone NOLOGIN;
      CREATE ROLE w92z2_maker NOLOGIN;
      GRANT USAGE, CREATE ON SCHEMA public TO w92z2_maker;
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
      GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
      REVOKE ALL ON public.account_close_codes, public.${OPT_OUTS} FROM service_role;
      CREATE EVENT TRIGGER ensure_rls ON ddl_command_end EXECUTE FUNCTION public.rls_auto_enable();`)
    // How the saved schema was given 050 (as W92p did for 049): with W92Z2_CATALOG_OUT set, the file is applied to this
    // throwaway Postgres if the saved schema doesn't have it, and the catalogue is written to that path for
    // `npm run schema:test -- --from <path>`. Never run against live.
    if (process.env.W92Z2_CATALOG_OUT) {
      if (!carries(await catalog())) await apply()
      writeFileSync(process.env.W92Z2_CATALOG_OUT, JSON.stringify([{ catalog: await catalog() }]))
    }
  }, 120_000)
  afterAll(() => pg.stop())

  /** 050 in, put there by the file itself over live's rights as they were before it; no email, no opt-out. */
  beforeEach(async () => {
    await pg.admin.unsafe(`DELETE FROM public.email_outbox; DELETE FROM public.${OPT_OUTS};`)
    if (carries(await catalog())) await runDown()
    await liveBefore050()
    await apply()
  })

  it("the file says it is not applied by W92z2 and must be applied as one transaction, and is: a lock time limit, the hook's function and its rights, the two functions closed, the tables' rights and the default for new ones, the Worker's DELETE on the opt-outs, the check dropped and made again with the two kinds after the twenty-two; no row written; its Down as one transaction, refusing while a row of the two is there, leaving the hook's function and the closed rights", () => {
    expect(SQL_050).toContain("-- NOT APPLIED by W92z2. The lead applies it, with Wayne's yes, BEFORE the W92z2 Worker is pushed")
    expect(SQL_050).toContain('-- APPLY IT AS ONE TRANSACTION')
    expect(statements().map((one) => (one.startsWith('COMMENT ') ? (one.split(' IS ')[0] as string) : one.startsWith('CREATE OR REPLACE FUNCTION') ? one.split(' ').slice(0, 8).join(' ') : one))).toEqual([
      "SET LOCAL lock_timeout = '5s';",
      `CREATE OR REPLACE FUNCTION public.${HOOK_FUNCTION}(event jsonb) RETURNS jsonb`,
      `COMMENT ON FUNCTION ${HOOK}`,
      `REVOKE ALL ON FUNCTION ${HOOK} FROM PUBLIC, anon, authenticated, service_role, paddock_worker;`,
      'GRANT USAGE ON SCHEMA public TO supabase_auth_admin;',
      `GRANT EXECUTE ON FUNCTION ${HOOK} TO supabase_auth_admin;`,
      'REVOKE EXECUTE ON FUNCTION public.refresh_herd_flags(), public.rls_auto_enable() FROM PUBLIC, anon, authenticated;',
      'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated;',
      'ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;',
      `GRANT DELETE ON public.${OPT_OUTS} TO paddock_worker;`,
      `ALTER TABLE public.email_outbox DROP CONSTRAINT ${KIND_CHECK};`,
      `ALTER TABLE public.email_outbox ADD CONSTRAINT ${KIND_CHECK} CHECK (kind = ANY (ARRAY[${[...OLD_KINDS, ...NEW_KINDS].map((kind) => `'${kind}'::text`).join(', ')}]));`,
    ])
    // The function is the caller's own (no SECURITY DEFINER), names no table and carries its own empty search path.
    const made = statements().find((one) => one.startsWith('CREATE OR REPLACE FUNCTION')) ?? ''
    expect(made).toContain("LANGUAGE sql STABLE SET search_path = '' AS $$")
    expect(made).not.toMatch(/SECURITY DEFINER|\bFROM (public|auth)\.|\bINSERT\b|\bUPDATE\b|\bDELETE\b/)
    expect(made).toContain(`'${HOOK_REFUSAL}'`)
    expect(SQL_050.split('\n').filter((line) => !line.trimStart().startsWith('--')).join('\n')).not.toMatch(/\b(INSERT INTO|UPDATE public|DELETE FROM|TRUNCATE TABLE|DROP TABLE|DROP FUNCTION)\b/)
    expect(SQL_050).toContain('-- Down (only after the Worker is back on one from before W92z2')
    expect(SQL_050).toContain('RUN IT AS ONE TRANSACTION')
    expect(DOWN_050_STATEMENTS).toEqual([
      'LOCK TABLE public.email_outbox IN SHARE ROW EXCLUSIVE MODE;',
      `DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.email_outbox WHERE kind IN (${NEW_KINDS.map((kind) => `'${kind}'`).join(', ')})) THEN RAISE EXCEPTION 'An email about a guest or places taken off is in the outbox: the old check would refuse it'; END IF; END $$;`,
      `ALTER TABLE public.email_outbox DROP CONSTRAINT ${KIND_CHECK};`,
      `ALTER TABLE public.email_outbox ADD CONSTRAINT ${KIND_CHECK} CHECK (kind = ANY (ARRAY[${OLD_KINDS.map((kind) => `'${kind}'::text`).join(', ')}]));`,
      `REVOKE DELETE ON public.${OPT_OUTS} FROM paddock_worker;`,
    ])
    // The Down never drops the hook's function nor gives a right back; the file says why, and how to take the function
    // away by hand once the dashboard's switch is off.
    expect(SQL_050).toContain('TURN THE HOOK OFF IN THE DASHBOARD FIRST')
    expect(SQL_050).toContain(`DROP FUNCTION ${HOOK};`)
  })

  it("the saved schema carries 050: the hook's function and the twenty-four kinds, which are the Worker's own (outbox.ts EMAIL_KINDS, in its order); with its Down run the catalogue is 049's but for the hook's function, which stays; applied again it is the saved schema, to the last character", async () => {
    expect(EMAIL_KINDS.slice(0, 24)).toEqual([...OLD_KINDS, ...NEW_KINDS])
    const fresh = await startRealPostgres()
    try {
      await fresh.admin.begin((tx) => tx.unsafe(DOWN_056))
      await fresh.admin.begin((tx) => tx.unsafe(DOWN_055))
      await fresh.admin.begin((tx) => tx.unsafe(DOWN_054))
      await fresh.admin.begin((tx) => tx.unsafe(DOWN_053))
      await fresh.admin.begin((tx) => tx.unsafe(DOWN_052))
      await fresh.admin.begin((tx) => tx.unsafe(DOWN_051))
      const raw = (await fresh.admin.unsafe(CATALOG_QUERY))[0]?.['catalog'] as Catalog | string
      const saved = typeof raw === 'string' ? (JSON.parse(raw) as Catalog) : raw
      expect(saved.constraints.find((one) => one.name === KIND_CHECK)?.definition).toBe(NEW_DEFINITION)
      const savedHook = saved.functions.filter((one) => one.name === HOOK_FUNCTION)
      expect(savedHook.map((one) => one.identity)).toEqual(['event jsonb'])
      expect(savedHook[0]?.definition).toContain("SET search_path TO ''")
      expect(savedHook[0]?.definition).toContain(HOOK_REFUSAL)
      expect(savedHook[0]?.definition).not.toContain('SECURITY DEFINER')
      expect(await catalog()).toEqual(saved)
      await runDown()
      const down = await catalog()
      expect(down).toEqual(without050(saved))
      expect(down.functions.filter((one) => one.name === HOOK_FUNCTION)).toEqual(savedHook)
      await apply()
      expect(await catalog()).toEqual(saved)
    } finally {
      await fresh.stop()
    }
  }, 120_000)

  it('applied over the emails and the opt-outs there are it writes no row: every email of the twenty-two kinds and every opt-out stays as it is', async () => {
    await runDown()
    await liveBefore050()
    for (const kind of OLD_KINDS) await write(kind)
    await db.query("UPDATE email_outbox SET sent_at = now(), provider_id = 'resend-1' WHERE kind = 'order_confirmation'")
    await db.query("INSERT INTO reminder_opt_outs (email) VALUES ('cat@example.test')")
    const rows = async () => [
      Array.from(await pg.admin.unsafe('SELECT id, key, kind, sent_at, provider_id, attempts, xmin::text AS written_by FROM public.email_outbox ORDER BY key')),
      Array.from(await pg.admin.unsafe(`SELECT email, created_at, xmin::text AS written_by FROM public.${OPT_OUTS} ORDER BY email`)),
    ]
    const before = await rows()
    expect(before[0]).toHaveLength(OLD_KINDS.length)
    expect(before[1]).toHaveLength(1)
    await apply()
    expect(await rows()).toEqual(before)
  })

  it('taking the rights away waits for no table: 050 goes on while another connection holds customers and bookings against everything (only the outbox, for its check, is locked)', async () => {
    await runDown()
    await liveBefore050()
    await db.transaction(async (tx) => {
      await tx.query('LOCK TABLE customers, bookings IN ACCESS EXCLUSIVE MODE')
      await apply()
    })
    for (const role of ['anon', 'authenticated']) for (const table of ['customers', 'bookings']) for (const right of EVERY_RIGHT) expect(await may(role, `public.${table}`, right), `${role} ${table} ${right}`).toBe(false)
    // And the outbox is the one table it does wait for: held by another connection, the file stops at its time limit
    // with nothing changed (run it again).
    await runDown()
    await liveBefore050()
    const before = await othersRights()
    await db.transaction(async (tx) => {
      await tx.query('LOCK TABLE email_outbox IN ACCESS EXCLUSIVE MODE')
      await expect(apply()).rejects.toThrow(/lock timeout/)
    })
    expect(await othersRights()).toEqual(before)
    expect(await holds('anon')).toContain(UNUSED_RIGHTS.join(', '))
    expect(await first(`SELECT to_regprocedure('${HOOK}') IS NULL`)).toEqual([true])
  }, 60_000)

  it("the Worker's own role writes a row of each of the twenty-four kinds and of no other kind; without 050 the two are refused, and the twenty-two still go in", async () => {
    for (const kind of [...OLD_KINDS, ...NEW_KINDS]) await write(kind)
    for (const other of ['newsletter', 'guest_removed', 'event_place_removed']) await expect(write(other)).rejects.toThrow(new RegExp(KIND_CHECK))
    await pg.admin.unsafe(`DELETE FROM public.email_outbox WHERE kind IN (${NEW_KINDS.map((kind) => `'${kind}'`).join(', ')})`)
    await runDown()
    for (const kind of NEW_KINDS) await expect(write(kind)).rejects.toThrow(new RegExp(KIND_CHECK))
    await write('guest_event_moved')
  })

  it('the hook refuses a sign-in by password: Supabase is given an error, 403, with words, and nothing else (no claims to make a token from)', async () => {
    expect(await hook(asked('password', [{ method: 'password', timestamp: 1797282000 }]))).toEqual(REFUSED)
    // A sign-up that signs in at once (were "Confirm email" ever switched off) is a password too, with no amr yet.
    expect(await hook(asked('password', []))).toEqual(REFUSED)
    expect(await hook({ authentication_method: 'password' })).toEqual(REFUSED)
    // Supabase reads only a refusal that has words (hookserrors.go: an empty message is no error at all).
    expect(HOOK_REFUSAL.trim().length).toBeGreaterThan(20)
    expect(JSON.stringify(REFUSED)).not.toContain('claims')
  })

  it('the hook lets every other way through, giving Supabase back exactly what it sent: the emailed code and the button in our email (otp), Change email, a refresh, and every other method Supabase names', async () => {
    for (const method of OTHER_METHODS) {
      const event = asked(method)
      expect(await hook(event), method).toEqual(event)
    }
    // A refresh of a session a code made: the method is token_refresh and amr still says how it began.
    const refresh = asked('token_refresh', [{ method: 'otp', timestamp: 1797200000 }])
    expect(await hook(refresh)).toEqual(refresh)
    // Change email's code makes a new session: otp, with the earlier sign-in still in amr.
    const changed = asked('otp', [{ method: 'otp', timestamp: 1797282000 }, { method: 'otp', timestamp: 1797200000 }])
    expect(await hook(changed)).toEqual(changed)
    // Nothing is added, dropped or reordered in a way JSON can tell: the claims Supabase checks are all still there.
    const back = (await hook(asked('otp'))) as ReturnType<typeof asked>
    expect(Object.keys(back.claims).sort()).toEqual(['aal', 'amr', 'app_metadata', 'aud', 'email', 'exp', 'iat', 'is_anonymous', 'iss', 'phone', 'role', 'session_id', 'sub', 'user_metadata'])
    expect(back).not.toHaveProperty('error')
  })

  it('a session first made with a password is refused at its refresh too, however amr says it; a session a code made never is, whatever else amr holds', async () => {
    for (const amr of [
      [{ method: 'password', timestamp: 1797200000 }],
      [{ method: 'otp', timestamp: 1797282000 }, { method: 'password', timestamp: 1797200000 }],
      [{ method: 'password', timestamp: 1797200000 }, { method: 'totp', timestamp: 1797282000 }],
      ['password'],
      ['otp', 'password'],
    ]) {
      expect(await hook(asked('token_refresh', amr)), JSON.stringify(amr)).toEqual(REFUSED)
    }
    for (const amr of [
      [{ method: 'otp', timestamp: 1797200000 }],
      ['otp'],
      [],
      [{ method: 'otp', provider: 'password' }],
      [{ method: 'Password' }],
      [{ method: 'password_reset' }],
      [{ note: 'password' }],
      ['passwords', 'no password'],
      [['password']],
    ]) {
      const event = asked('token_refresh', amr)
      expect(await hook(event), JSON.stringify(amr)).toEqual(event)
    }
    // Only Supabase's exact word is a password: nothing near it is refused by mistake.
    for (const near of ['Password', 'PASSWORD', ' password', 'password ', 'passwords', 'passkey', '']) {
      const event = asked(near)
      expect(await hook(event), JSON.stringify(near)).toEqual(event)
    }
  })

  it('whatever it is sent, the hook answers and never throws (a throw would fail every sign-in): no claims, no amr, an amr or a method of the wrong shape', async () => {
    for (const event of [
      {},
      { claims: {} },
      { claims: null, authentication_method: null },
      { claims: 'otp', authentication_method: 7 },
      { claims: ['password'], authentication_method: ['password'] },
      { claims: { amr: null }, authentication_method: 'otp' },
      { claims: { amr: 'password' }, authentication_method: 'otp' },
      { claims: { amr: { method: 'password' } }, authentication_method: 'otp' },
      { claims: { amr: 7 }, authentication_method: 'otp' },
      { claims: { amr: [null, 7, true, {}, [], 'otp'] }, authentication_method: 'otp' },
      [],
      'password',
      7,
      null,
    ]) {
      expect(await hook(event), JSON.stringify(event)).toEqual(event)
    }
    // And with the wrong shapes around it a password is still a password.
    expect(await hook({ claims: 'otp', authentication_method: 'password' })).toEqual(REFUSED)
    expect(await hook({ claims: { amr: [null, 7, { method: 'password' }] }, authentication_method: 7 })).toEqual(REFUSED)
  })

  it("only Supabase Auth's own role may call the hook (and its owner): not anon, authenticated, service_role, the Worker, nor any other role; it runs as its caller, reads no table, and a caller's search path can't lead it astray", async () => {
    expect(await mayRun('supabase_auth_admin', HOOK)).toBe(true)
    for (const role of ['anon', 'authenticated', 'service_role', 'paddock_worker', 'w92z2_anyone', 'w92z2_maker']) {
      expect(await mayRun(role, HOOK), role).toBe(false)
      await expect(hook(asked('otp'), role), role).rejects.toThrow(new RegExp(`permission denied for function ${HOOK_FUNCTION}`))
    }
    // The Worker's own connection, as it runs every request (the function's name written out: a query takes no built text).
    await expect(db.query("SELECT public.custom_access_token_hook('{}'::jsonb)")).rejects.toThrow(/permission denied/)
    expect(await text(`SELECT pg_get_userbyid(proowner), prosecdef, provolatile, array_to_string(proconfig, ', '), proacl::text FROM pg_proc WHERE oid = '${HOOK}'::regprocedure`)).toBe(
      'postgres, false, s, search_path="", {postgres=X/postgres,supabase_auth_admin=X/postgres}'
    )
    // Supabase Auth's role holds nothing else in public and inherits nothing: the hook asks for no more than EXECUTE.
    expect(await text("SELECT rolinherit, rolsuper, (SELECT count(*) FROM pg_auth_members WHERE member = r.oid) FROM pg_roles r WHERE rolname = 'supabase_auth_admin'")).toBe('false, false, 0')
    await expect(as('supabase_auth_admin', 'SELECT count(*) FROM public.customers')).rejects.toThrow(/permission denied/)
    // A stand-in for jsonb_typeof put ahead of Postgres' own on the caller's search path: a copy of the hook's body
    // without the hook's own search path is led astray by it (a password session's refresh gets through); the hook isn't.
    const refresh = asked('token_refresh', [{ method: 'password', timestamp: 1797200000 }])
    try {
      await pg.admin.unsafe(`
        CREATE SCHEMA w92z2_trap;
        CREATE FUNCTION w92z2_trap.jsonb_typeof(jsonb) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT 'object'::text $$;
        GRANT USAGE ON SCHEMA w92z2_trap TO supabase_auth_admin;
        GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA w92z2_trap TO supabase_auth_admin;
        DO $$ BEGIN EXECUTE format('CREATE FUNCTION w92z2_trap.unpinned(event jsonb) RETURNS jsonb LANGUAGE sql STABLE AS %L', (SELECT prosrc FROM pg_proc WHERE oid = '${HOOK}'::regprocedure)); END $$;
        GRANT EXECUTE ON FUNCTION w92z2_trap.unpinned(jsonb) TO supabase_auth_admin;`)
      const trapped = async (fn: string): Promise<unknown> =>
        pg.admin.begin(async (tx) => {
          await tx.unsafe('SET LOCAL search_path = w92z2_trap, pg_catalog, public')
          await tx.unsafe('SET LOCAL ROLE supabase_auth_admin')
          return (await tx.unsafe(`SELECT ${fn}($1::text::jsonb) AS answer`, [JSON.stringify(refresh)]))[0]?.['answer']
        })
      expect(await trapped('w92z2_trap.unpinned')).toEqual(refresh)
      expect(await trapped(`public.${HOOK_FUNCTION}`)).toEqual(REFUSED)
    } finally {
      await pg.admin.unsafe('DROP SCHEMA IF EXISTS w92z2_trap CASCADE')
    }
  })

  it("refresh_herd_flags(): before 050 anyone at all runs it (as live lets them today); after it only its owner (the hourly job) and the Worker's role do, and the Worker's own call still works", async () => {
    const everyone = ['anon', 'authenticated', 'service_role', 'supabase_auth_admin', 'w92z2_anyone'] as const
    await runDown()
    await liveBefore050()
    for (const role of everyone) {
      expect(await mayRun(role, 'public.refresh_herd_flags()'), role).toBe(true)
      expect(await as(role, 'SELECT public.refresh_herd_flags() AS changed'), role).toHaveLength(1)
    }
    await apply()
    for (const role of everyone) {
      expect(await mayRun(role, 'public.refresh_herd_flags()'), role).toBe(false)
      await expect(as(role, 'SELECT public.refresh_herd_flags() AS changed'), role).rejects.toThrow(/permission denied for function refresh_herd_flags/)
    }
    expect(await db.query('SELECT public.refresh_herd_flags() AS changed')).toHaveLength(1)
    expect(await pg.admin.unsafe('SELECT public.refresh_herd_flags() AS changed')).toHaveLength(1)
    expect(await text("SELECT proacl::text FROM pg_proc WHERE oid = 'public.refresh_herd_flags()'::regprocedure")).toBe('{postgres=X/postgres,paddock_worker=X/postgres}')
    // The Worker keeps every other function it had: 050 names these two and no other.
    expect(await text("SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND NOT has_function_privilege('paddock_worker', p.oid, 'EXECUTE') AND p.proname <> 'custom_access_token_hook'")).toBe('0')
  })

  it("rls_auto_enable(): closed to everyone but its owner and the Worker's role, and live's event trigger still turns row level security on for a table made by a role that can't run it", async () => {
    for (const role of ['anon', 'authenticated', 'service_role', 'supabase_auth_admin', 'w92z2_anyone', 'w92z2_maker']) expect(await mayRun(role, 'public.rls_auto_enable()'), role).toBe(false)
    expect(await text("SELECT proacl::text FROM pg_proc WHERE oid = 'public.rls_auto_enable()'::regprocedure")).toBe('{postgres=X/postgres,paddock_worker=X/postgres}')
    try {
      await as('w92z2_maker', 'CREATE TABLE public.w92z2_made (id integer)')
      expect(await text("SELECT relrowsecurity, pg_get_userbyid(relowner) FROM pg_class WHERE oid = 'public.w92z2_made'::regclass")).toBe('true, w92z2_maker')
    } finally {
      await pg.admin.unsafe('DROP TABLE IF EXISTS public.w92z2_made')
    }
    // No SECURITY DEFINER function in public is left that anon or authenticated may run.
    expect(await text("SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))")).toBe('0')
  })

  it("anon and authenticated: before 050 each holds TRUNCATE, REFERENCES, TRIGGER and MAINTAIN on every table and view but 047's and 049's, and anon can empty a table whatever its row level security says; after 050 neither holds a right on any, and everyone else's rights are as they were but for the Worker's one new DELETE", async () => {
    await runDown()
    await liveBefore050()
    const relations = Number((await first("SELECT count(*) FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'v')"))[0])
    for (const role of ['anon', 'authenticated']) expect(await holds(role), role).toBe(`${relations - 2}, ${UNUSED_RIGHTS.join(', ')}`)
    const others = await othersRights()
    expect(others.length).toBeGreaterThan(300)
    await write('order_confirmation', 'order_confirmation:emptied')
    await as('anon', 'TRUNCATE public.email_outbox')
    expect(await text('SELECT count(*) FROM public.email_outbox')).toBe('0')

    await apply()
    for (const role of ['anon', 'authenticated']) {
      expect(await holds(role), role).toBe('0, null')
      expect(await text(`SELECT bool_or(has_table_privilege('${role}', c.oid, p)) FROM pg_class c, unnest(ARRAY[${EVERY_RIGHT.map((right) => `'${right}'`).join(', ')}]) AS p WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'v')`), role).toBe('false')
    }
    await write('order_confirmation', 'order_confirmation:kept')
    for (const role of ['anon', 'authenticated']) await expect(as(role, 'TRUNCATE public.email_outbox'), role).rejects.toThrow(/permission denied for table email_outbox/)
    expect(await text('SELECT count(*) FROM public.email_outbox')).toBe('1')
    expect(await othersRights()).toEqual([...others, `${OPT_OUTS}: paddock_worker DELETE`].sort())
  })

  it('a table postgres makes in public after 050 gives anon and authenticated nothing, and the Worker and service_role what they had before; before 050 it gave both TRUNCATE', async () => {
    const made = async (): Promise<Record<string, string>> => {
      try {
        await pg.admin.unsafe('CREATE TABLE public.w92z2_new (id integer)')
        const held: Record<string, string> = {}
        for (const role of ['anon', 'authenticated', 'service_role', 'paddock_worker']) {
          const rights: string[] = []
          for (const right of EVERY_RIGHT) if (await may(role, 'public.w92z2_new', right)) rights.push(right)
          held[role] = rights.join(' ')
        }
        return held
      } finally {
        await pg.admin.unsafe('DROP TABLE IF EXISTS public.w92z2_new')
      }
    }
    const after = await made()
    expect(after).toEqual({ anon: '', authenticated: '', service_role: EVERY_RIGHT.join(' '), paddock_worker: 'SELECT INSERT UPDATE DELETE' })
    await runDown()
    await liveBefore050()
    expect(await made()).toEqual({ ...after, anon: 'TRUNCATE REFERENCES TRIGGER MAINTAIN', authenticated: 'TRUNCATE REFERENCES TRIGGER MAINTAIN' })
  })

  it("the opt-out table: after 050 the Worker's role may delete an address (ticking Booking reminders back on clears it), and still never changes one or empties the table; without 050 it can't delete; nobody else can do anything with it", async () => {
    await db.query("INSERT INTO reminder_opt_outs (email) VALUES ('cat@example.test'), ('dog@example.test')")
    await db.query("DELETE FROM reminder_opt_outs WHERE email = 'cat@example.test'")
    expect(await db.query('SELECT email FROM reminder_opt_outs')).toEqual([{ email: 'dog@example.test' }])
    await expect(db.query("UPDATE reminder_opt_outs SET email = 'emu@example.test'")).rejects.toThrow(/permission denied/)
    await expect(db.query('TRUNCATE reminder_opt_outs')).rejects.toThrow(/permission denied|must be owner/)
    for (const role of ['anon', 'authenticated', 'service_role']) {
      for (const right of EVERY_RIGHT) expect(await may(role, `public.${OPT_OUTS}`, right), `${role} ${right}`).toBe(false)
    }
    await runDown()
    await expect(db.query("DELETE FROM reminder_opt_outs WHERE email = 'dog@example.test'")).rejects.toThrow(/permission denied/)
    expect(await db.query('SELECT email FROM reminder_opt_outs')).toEqual([{ email: 'dog@example.test' }])
  })

  it("the header's own SQL answers as it says: before it is applied (live's rights as read on 14 Dec 2026), after it, and the standing counts", async () => {
    await runDown()
    await liveBefore050()
    for (const mark of [
      "nothing of the hook's is there, and Supabase Auth's own role is",
      'the two functions are everyone',
      'anon and authenticated hold the four rights on 46 tables and views',
      'a table postgres makes in public gives both the same',
      "the Worker can't delete an opt-out, the check allows the twenty-two kinds",
    ]) {
      expect(await text(checkUnder(mark)), mark).toBe(answerUnder(mark))
    }
    await apply()
    for (const mark of [
      "the hook's function is postgres's, runs as its caller",
      'who may call it',
      'what it answers: a password, a code, a refresh',
      'the two functions are closed',
      'the hourly job and the Worker still run the Herd function',
      'anon and authenticated hold nothing',
      'a table postgres makes in public gives them nothing',
      'the Worker may read, add and delete an opt-out',
      'the check allows the twenty-four kinds',
    ]) {
      expect(await text(checkUnder(mark)), mark).toBe(answerUnder(mark))
    }
    const definers = 'standing: no SECURITY DEFINER function in public that anon or authenticated may run'
    expect(await text(checkUnder(definers))).toBe(answerUnder(definers))
    await pg.admin.unsafe('GRANT EXECUTE ON FUNCTION public.refresh_herd_flags() TO PUBLIC')
    expect(await text(checkUnder(definers))).toBe('1, refresh_herd_flags')
    const standing = "standing: the two kinds' emails"
    expect(await text(checkUnder(standing))).toBe(answerUnder(standing))
    for (const kind of NEW_KINDS) {
      await write(kind, `${kind}:owed`)
      await write(kind, `${kind}:given-up`)
      await write(kind, `${kind}:sent`)
    }
    await write('order_confirmation', 'order_confirmation:not-counted')
    await db.query("UPDATE email_outbox SET given_up_at = now() WHERE key LIKE '%:given-up'")
    await db.query("UPDATE email_outbox SET sent_at = now() WHERE key LIKE '%:sent'")
    expect(await text(checkUnder(standing))).toBe('2, 2')
  })

  it("the Down, run as one transaction, refuses with nothing changed while a row of either kind is there, owed or ended; with none it puts the twenty-two-kind check back and takes the Worker's DELETE away, and leaves the rest: the hook's function still refuses a password, the two functions stay closed, anon and authenticated still hold nothing; 050 applied again over it is 050", async () => {
    const withIt = await catalog()
    for (const kind of NEW_KINDS) {
      await write(kind, `${kind}:sent`)
      await db.query('UPDATE email_outbox SET sent_at = now() WHERE key = $1', [`${kind}:sent`])
      await expect(runDown(), kind).rejects.toThrow(/An email about a guest or places taken off is in the outbox/)
      expect(await catalog()).toEqual(withIt)
      expect(await may('paddock_worker', `public.${OPT_OUTS}`, 'DELETE')).toBe(true)
      await pg.admin.unsafe(`DELETE FROM public.email_outbox WHERE key = '${kind}:sent'`)
    }
    await write('guest_event_moved', 'guest_event_moved:kept')
    await db.query("INSERT INTO reminder_opt_outs (email) VALUES ('cat@example.test')")
    await runDown()
    expect(await catalog()).toEqual(without050(withIt))
    expect(await db.query<{ key: string }>('SELECT key FROM email_outbox')).toEqual([{ key: 'guest_event_moved:kept' }])
    expect(await db.query('SELECT email FROM reminder_opt_outs')).toEqual([{ email: 'cat@example.test' }])
    expect(await may('paddock_worker', `public.${OPT_OUTS}`, 'DELETE')).toBe(false)
    // What it leaves, on purpose.
    expect(await hook(asked('password'))).toEqual(REFUSED)
    expect(await hook(asked('otp'))).toEqual(asked('otp'))
    expect(await mayRun('anon', 'public.refresh_herd_flags()')).toBe(false)
    expect(await holds('anon')).toBe('0, null')
    expect(await holds('authenticated')).toBe('0, null')
    // Applied again straight over its Down (the function is still there): everything of 050 is back, its rights too.
    await apply()
    expect(await catalog()).toEqual(withIt)
    expect(await may('paddock_worker', `public.${OPT_OUTS}`, 'DELETE')).toBe(true)
    expect(await text(`SELECT proacl::text FROM pg_proc WHERE oid = '${HOOK}'::regprocedure`)).toBe('{postgres=X/postgres,supabase_auth_admin=X/postgres}')
    expect(await hook(asked('password'))).toEqual(REFUSED)
  })

  it("the test databases' Worker role matches live after 050 on the opt-out table, set up afresh: it reads, adds and deletes, and never changes one (database.ts, WORKER_ROLE_SQL)", async () => {
    const lite = await startTestDatabase({ schema: 'live' })
    try {
      expect(
        await lite.db.query(
          "SELECT has_table_privilege('paddock_worker', 'public.reminder_opt_outs', 'SELECT') AS s, has_table_privilege('paddock_worker', 'public.reminder_opt_outs', 'INSERT') AS i, has_table_privilege('paddock_worker', 'public.reminder_opt_outs', 'UPDATE') AS u, has_table_privilege('paddock_worker', 'public.reminder_opt_outs', 'DELETE') AS d"
        )
      ).toEqual([{ s: true, i: true, u: false, d: true }])
    } finally {
      await lite.stop()
    }
  }, 120_000)
})
