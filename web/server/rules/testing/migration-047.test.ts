import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Db, Tx } from '@/server/db'
import { EMAIL_KINDS } from '@/server/rules/email/outbox'
import { FakeStripe } from '@/server/stripe/fake'
import { insert, startTestDatabase } from './database'
import { DOWN_047, DOWN_047_STATEMENTS, LIVE_ROLES_SQL, SQL_047 } from './migration-047'
import { DOWN_049 } from './migration-049'
import { makeRace, Refused } from './race'
import { startRealPostgres, type RealPostgres } from './real-postgres'
import { ID, seed } from './replay/scenarios'

// Brief W92o (backend log 21; WQ242, WQ244; the W92 account plan's L-A8, L-A9 and L-A12): migration 047 is what closing
// an account needs: four columns on customers (when it was closed, the email it held until it is anonymised, the login
// still to remove, when it was anonymised), a table for the 6-digit close codes, the three email kinds, and the one
// function that removes a closed account's Supabase login, which only the Worker's role may call. Written but NOT
// applied to live; the lead applies it before the W92o Worker is pushed. The saved schema (live-catalog.json,
// live-schema.sql) carries it already, as it carried 038 to 046. This file holds the two to each other on real Postgres
// (047's Down run, the catalogue is 046's; 047 applied again is the saved schema) and holds what 047 is. The saved schema
// keeps no rights, so who may call the function and who may read a code is held here only, with the file applied over
// live's own roles and default rights (read from live on 10 Dec 2026). What the Worker does with it all is held where the
// rule is (server/rules/customer/close.test.ts, close-postgres.test.ts and data-export.test.ts).

const CATALOG_QUERY = readFileSync(path.join(__dirname, 'live-catalog-query.sql'), 'utf8')
const COLUMNS = ['closed_at', 'closed_email', 'closed_auth_user_id', 'anonymised_at'] as const
const CODES = 'account_close_codes'
const LOGIN_FUNCTION = 'remove_closed_customer_login'
const CLOSED_CHECK = 'customers_closed_check'
const LOGIN_KEY = 'customers_closed_auth_user_id_fkey'
const LOGIN_INDEX = 'customers_closed_auth_user_id_idx'
const KIND_CHECK = 'email_outbox_kind_check'
/** 040's six, 044's five, 045's one and 046's three. */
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
] as const
const NEW_KINDS = ['account_close_code', 'account_closed', 'data_export'] as const
const definitionOf = (kinds: readonly string[]): string => `CHECK ((kind = ANY (ARRAY[${kinds.map((kind) => `'${kind}'::text`).join(', ')}])))`
const OLD_DEFINITION = definitionOf(OLD_KINDS)
const NEW_DEFINITION = definitionOf([...OLD_KINDS, ...NEW_KINDS])

/** The file's own statements, each as one line: the comment lines out, a `$$` body kept whole. */
const statements = (): string[] => {
  const body = SQL_047.split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n')
  const found: string[] = []
  let current = ''
  let quoted = false
  for (const line of body.split('\n')) {
    current += `${line}\n`
    if ((line.match(/\$\$/g) ?? []).length % 2 === 1) quoted = !quoted
    if (!quoted && /;\s*$/.test(line)) {
      found.push(current.replace(/\s+/g, ' ').trim())
      current = ''
    }
  }
  if (current.trim() !== '') throw new Error(`Migration 047 ends part way through a statement: ${current}`)
  return found
}
/** A header check's SQL: the line indented nine spaces under the line holding `mark`. */
const checkUnder = (mark: string): string => {
  const lines = SQL_047.split('\n')
  const from = lines.findIndex((line) => line.includes(mark))
  const sql = lines.slice(from + 1).find((line) => /^-- {9}\S/.test(line))
  if (from < 0 || !sql) throw new Error(`No check under "${mark}" in migration 047.`)
  return sql.replace(/^-- {9}/, '')
}
/** What the header says a check answers: the `->` line straight under its SQL. */
const answerUnder = (mark: string): string => {
  const lines = SQL_047.split('\n')
  const from = lines.findIndex((line) => line.includes(mark))
  const answer = lines.slice(from + 1).find((line) => /^-- {5}-> /.test(line))
  if (from < 0 || !answer) throw new Error(`No answer under "${mark}" in migration 047.`)
  return answer.replace(/^-- {5}-> /, '')
}

interface Catalog {
  tables: Array<{ name: string; columns: Array<{ name: string; type: string; notNull: boolean; default: string | null }> }>
  constraints: Array<{ table: string; name: string; type: string; definition: string }>
  indexes: Array<{ name: string; definition: string }>
  functions: Array<{ name: string; identity: string; definition: string }>
  [key: string]: unknown
}

describe('migration 047 (brief W92o): an account its customer closes', () => {
  let pg: RealPostgres
  let db: Db
  const catalog = async (): Promise<Catalog> => {
    const raw = (await pg.admin.unsafe(CATALOG_QUERY))[0]?.['catalog'] as Catalog | string
    return typeof raw === 'string' ? (JSON.parse(raw) as Catalog) : raw
  }
  const customersOf = (from: Catalog) => from.tables.find((one) => one.name === 'customers')?.columns ?? []
  const carries = (from: Catalog): boolean => customersOf(from).some((one) => one.name === 'anonymised_at')
  /** A catalogue as 046 left it: 047's columns, table, checks, keys, indexes and function out, and the old kinds. */
  const without047 = (from: Catalog): Catalog => ({
    ...from,
    tables: from.tables
      .filter((table) => table.name !== CODES)
      .map((table) => (table.name === 'customers' ? { ...table, columns: table.columns.filter((one) => !(COLUMNS as readonly string[]).includes(one.name)) } : table)),
    constraints: from.constraints
      .filter((one) => one.table !== CODES && one.name !== CLOSED_CHECK && one.name !== LOGIN_KEY)
      .map((one) => (one.name === KIND_CHECK ? { ...one, definition: OLD_DEFINITION } : one)),
    indexes: from.indexes.filter((one) => !one.name.startsWith(CODES) && one.name !== LOGIN_INDEX),
    functions: from.functions.filter((one) => one.name !== LOGIN_FUNCTION),
  })
  /** The file as the lead applies it: one transaction. */
  const apply = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(SQL_047)))
  /** The Down as its footer says to run it: as one transaction. */
  const runDown = async (): Promise<void> => void (await pg.admin.begin((tx) => tx.unsafe(DOWN_047)))
  const first = async (sql: string): Promise<unknown[]> => Object.values((await pg.admin.unsafe(sql))[0] ?? {})
  const text = async (sql: string): Promise<string> => (await first(sql)).map((value) => (value === null ? 'null' : typeof value === 'object' ? JSON.stringify(value) : String(value))).join(', ')

  const newLogin = async (): Promise<string> => {
    const login = crypto.randomUUID()
    await pg.admin.unsafe(`INSERT INTO auth.users (id) VALUES ('${login}')`)
    return login
  }
  const loginIsThere = async (login: string): Promise<boolean> => (await pg.admin.unsafe(`SELECT 1 FROM auth.users WHERE id = '${login}'`)).length === 1
  /** A customer with a booking, linked to `login` when one is given. */
  const customer = async (login: string | null): Promise<string> => {
    const id = await insert(db, 'customers', { first_name: 'Lin', last_name: 'Ked', email: `${crypto.randomUUID()}@example.test`, auth_user_id: login })
    await insert(db, 'bookings', { session_id: ID.session, customer_id: id, status: 'completed', price_paid: '20.00' })
    return id
  }
  /** The account closed as the Worker's close writes it: unlinked, its email freed and kept aside, its login to remove. */
  const close = (id: string, runner: Pick<Db, 'query'> = db) =>
    runner.query(
      `UPDATE customers SET closed_at = now(), closed_email = email, closed_auth_user_id = auth_user_id, auth_user_id = NULL, email = 'closed-' || id || '@closed.invalid' WHERE id = $1::uuid`,
      [id]
    )
  const held = async (id: string) =>
    (
      await db.query<Record<string, unknown>>(
        `SELECT closed_at IS NOT NULL AS closed, closed_email, closed_auth_user_id, anonymised_at IS NOT NULL AS anonymised, auth_user_id,
                (SELECT count(*)::int FROM bookings b WHERE b.customer_id = c.id) AS bookings
           FROM customers c WHERE id = $1::uuid`,
        [id]
      )
    )[0]
  /** The function, called as the Worker calls it. */
  const removeLogin = async (login: string | null, runner: Pick<Db, 'query'> = db): Promise<string | undefined> =>
    (await runner.query<{ answer: string }>('SELECT public.remove_closed_customer_login($1::uuid) AS answer', [login]))[0]?.answer

  beforeAll(async () => {
    pg = await startRealPostgres()
    db = pg.connect()
    await seed(db, new FakeStripe())
    // Live's roles, and its default rights for what postgres makes in public (pg_default_acl, read on 10 Dec 2026): a
    // new function is the Worker's and (Postgres' own default) everyone's; a new table is the Worker's and service_role's,
    // with TRUNCATE, REFERENCES and TRIGGER for anon and authenticated. 047's own REVOKEs must hold against them.
    await pg.admin.unsafe(`${LIVE_ROLES_SQL}
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO paddock_worker;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO paddock_worker;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role;
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT TRUNCATE, REFERENCES, TRIGGER ON TABLES TO anon, authenticated;
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;`)
    // W92p: the saved schema carries 049 too, which adds four kinds after 047's and a table (migration-049.test.ts holds
    // that). Taken out first, so this file holds 047 as it was applied: the eighteen kinds.
    await pg.admin.begin((tx) => tx.unsafe(DOWN_049))
    // How the saved schema was given 047 (as W92d did for 043): with W92O_CATALOG_OUT set, the file is applied to this
    // throwaway Postgres if the saved schema doesn't have it, and the catalogue is written to that path for
    // `npm run schema:test -- --from <path>`. Never run against live.
    if (process.env.W92O_CATALOG_OUT) {
      if (!carries(await catalog())) await apply()
      writeFileSync(process.env.W92O_CATALOG_OUT, JSON.stringify([{ catalog: await catalog() }]))
    }
  }, 120_000)
  afterAll(() => pg.stop())

  /** 047 in, put there by the file itself (so its rights are the file's, not the test set-up's), no email, no closed account. */
  beforeEach(async () => {
    await pg.admin.unsafe('DELETE FROM public.email_outbox')
    if (carries(await catalog())) {
      await pg.admin.unsafe("UPDATE public.customers SET closed_at = NULL, closed_email = NULL, closed_auth_user_id = NULL, anonymised_at = NULL WHERE closed_at IS NOT NULL")
      await runDown()
    }
    await apply()
  })

  it('the file says it is not applied by W92o and must be applied as one transaction, and is: a lock time limit, the four columns with their check, key and index, the code table, the one function and its rights, the three kinds; no row written; its Down only after the Worker is back on one from before W92o, as one transaction, refusing while an account is closed or an email of the three is there', () => {
    expect(SQL_047).toContain("-- NOT APPLIED by W92o. The lead applies it, with Wayne's yes, BEFORE the W92o Worker is pushed")
    expect(SQL_047).toContain('-- APPLY IT AS ONE TRANSACTION')
    expect(statements().map((one) => (one.startsWith('COMMENT ') ? (one.split(' IS ')[0] as string) : one.split(' ').slice(0, 6).join(' ')))).toEqual([
      "SET LOCAL lock_timeout = '5s';",
      'ALTER TABLE public.customers ADD COLUMN closed_at',
      'ALTER TABLE public.customers ADD COLUMN closed_email',
      'ALTER TABLE public.customers ADD COLUMN closed_auth_user_id',
      'ALTER TABLE public.customers ADD COLUMN anonymised_at',
      'ALTER TABLE public.customers ADD CONSTRAINT customers_closed_check',
      'ALTER TABLE public.customers ADD CONSTRAINT customers_closed_auth_user_id_fkey',
      'CREATE INDEX customers_closed_auth_user_id_idx ON public.customers (closed_auth_user_id)',
      'COMMENT ON COLUMN public.customers.closed_at',
      'COMMENT ON COLUMN public.customers.closed_email',
      'COMMENT ON COLUMN public.customers.closed_auth_user_id',
      'COMMENT ON COLUMN public.customers.anonymised_at',
      'CREATE TABLE public.account_close_codes ( id uuid',
      'CREATE INDEX account_close_codes_customer_id_idx ON public.account_close_codes (customer_id,',
      'ALTER TABLE public.account_close_codes ENABLE ROW LEVEL',
      'COMMENT ON TABLE public.account_close_codes',
      'REVOKE ALL ON public.account_close_codes FROM anon,',
      'GRANT SELECT, INSERT, UPDATE ON public.account_close_codes',
      'REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON',
      'CREATE FUNCTION public.remove_closed_customer_login(p_login uuid) RETURNS text',
      'COMMENT ON FUNCTION public.remove_closed_customer_login(uuid)',
      'REVOKE ALL ON FUNCTION public.remove_closed_customer_login(uuid) FROM',
      'GRANT EXECUTE ON FUNCTION public.remove_closed_customer_login(uuid) TO',
      'ALTER TABLE public.email_outbox DROP CONSTRAINT email_outbox_kind_check;',
      'ALTER TABLE public.email_outbox ADD CONSTRAINT email_outbox_kind_check',
    ])
    expect(statements()).toContain(`REVOKE ALL ON FUNCTION public.${LOGIN_FUNCTION}(uuid) FROM PUBLIC, anon, authenticated, service_role;`)
    expect(statements()).toContain(`GRANT EXECUTE ON FUNCTION public.${LOGIN_FUNCTION}(uuid) TO paddock_worker;`)
    // The only statement that removes anything is the function's own, of a login; no customer is ever deleted.
    expect(SQL_047.split('\n').filter((line) => !line.trimStart().startsWith('--')).join('\n').match(/\b(DELETE FROM|TRUNCATE TABLE|INSERT INTO|UPDATE public)\b[^;]*/g)).toEqual(['DELETE FROM auth.users AS login WHERE login.id = p_login'])
    expect(SQL_047).toContain('-- Down (only after the Worker is back on one from before W92o')
    expect(SQL_047).toContain('RUN IT AS ONE TRANSACTION')
    expect(DOWN_047_STATEMENTS).toEqual([
      'LOCK TABLE public.customers, public.email_outbox IN SHARE ROW EXCLUSIVE MODE;',
      "DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.customers WHERE closed_at IS NOT NULL) THEN RAISE EXCEPTION 'An account is closed: these columns are the only record of it'; END IF; END $$;",
      "DO $$ BEGIN IF EXISTS (SELECT 1 FROM public.email_outbox WHERE kind IN ('account_close_code', 'account_closed', 'data_export')) THEN RAISE EXCEPTION 'A close account or data email is in the outbox: the old check would refuse it'; END IF; END $$;",
      'DROP FUNCTION public.remove_closed_customer_login(uuid);',
      'DROP TABLE public.account_close_codes;',
      'ALTER TABLE public.customers DROP CONSTRAINT customers_closed_check;',
      'ALTER TABLE public.customers DROP COLUMN anonymised_at;',
      'ALTER TABLE public.customers DROP COLUMN closed_auth_user_id;',
      'ALTER TABLE public.customers DROP COLUMN closed_email;',
      'ALTER TABLE public.customers DROP COLUMN closed_at;',
      'ALTER TABLE public.email_outbox DROP CONSTRAINT email_outbox_kind_check;',
      `ALTER TABLE public.email_outbox ADD CONSTRAINT email_outbox_kind_check CHECK (kind = ANY (ARRAY[${OLD_KINDS.map((kind) => `'${kind}'::text`).join(', ')}]));`,
    ])
  })

  it("the saved schema carries 047 (its four columns last on customers), and its kinds are the Worker's own (outbox.ts EMAIL_KINDS, in its order); with its Down run the catalogue is 046's, to the last character; applied again it is the saved schema", async () => {
    // W92p: the Worker's list has 049's four after these; the first eighteen are 047's.
    expect(EMAIL_KINDS.slice(0, 18)).toEqual([...OLD_KINDS, ...NEW_KINDS])
    const fresh = await startRealPostgres()
    try {
      // W92p: and the saved schema 049's table and kinds, taken out of the copy compared with as they are here.
      await fresh.admin.begin((tx) => tx.unsafe(DOWN_049))
      const raw = (await fresh.admin.unsafe(CATALOG_QUERY))[0]?.['catalog'] as Catalog | string
      const saved = typeof raw === 'string' ? (JSON.parse(raw) as Catalog) : raw
      expect(customersOf(saved).slice(-4).map(({ name, type, notNull, default: given }) => ({ name, type, notNull, default: given }))).toEqual([
        { name: 'closed_at', type: 'timestamp with time zone', notNull: false, default: null },
        { name: 'closed_email', type: 'text', notNull: false, default: null },
        { name: 'closed_auth_user_id', type: 'uuid', notNull: false, default: null },
        { name: 'anonymised_at', type: 'timestamp with time zone', notNull: false, default: null },
      ])
      expect(saved.tables.find((one) => one.name === CODES)?.columns.map((column) => [column.name, column.type, column.notNull])).toEqual([
        ['id', 'uuid', true],
        ['customer_id', 'uuid', true],
        ['code_hash', 'text', true],
        ['expires_at', 'timestamp with time zone', true],
        ['tries', 'integer', true],
        ['used_at', 'timestamp with time zone', false],
        ['created_at', 'timestamp with time zone', true],
      ])
      expect(saved.constraints.find((one) => one.name === KIND_CHECK)?.definition).toBe(NEW_DEFINITION)
      expect(await catalog()).toEqual(saved)
      await runDown()
      expect(await catalog()).toEqual(without047(saved))
      await apply()
      expect(await catalog()).toEqual(saved)
    } finally {
      await fresh.stop()
    }
  }, 120_000)

  it('applied over the customers and emails there are it writes no row: every customer reads open, every email stays as it is', async () => {
    await runDown()
    await customer(await newLogin())
    for (const kind of OLD_KINDS) await db.query("INSERT INTO email_outbox (key, kind, recipient) VALUES ($1, $1, 'bob@example.test')", [kind])
    const rows = async () => [
      Array.from(await pg.admin.unsafe('SELECT id, email, auth_user_id, updated_at, xmin::text AS written_by FROM public.customers ORDER BY id')),
      Array.from(await pg.admin.unsafe('SELECT id, key, kind, attempts, xmin::text AS written_by FROM public.email_outbox ORDER BY key')),
    ]
    const before = await rows()
    expect(before.map((list) => list.length > 0)).toEqual([true, true])
    await apply()
    expect(await rows()).toEqual(before)
    expect(await db.query('SELECT DISTINCT closed_at, closed_email, closed_auth_user_id, anonymised_at FROM customers')).toEqual([{ closed_at: null, closed_email: null, closed_auth_user_id: null, anonymised_at: null }])
  })

  it('the check: an open account holds none of the three, a closed one is never linked to a login, an anonymised one keeps no email', async () => {
    const login = await newLogin()
    const other = await newLogin()
    const id = await customer(login)
    const set = (what: string) => pg.admin.unsafe(`UPDATE public.customers SET ${what} WHERE id = '${id}'`)
    for (const what of ["closed_email = 'lin@example.test'", `closed_auth_user_id = '${other}'`, 'anonymised_at = now()']) {
      await expect(set(what), what).rejects.toThrow(new RegExp(CLOSED_CHECK))
    }
    await expect(set('closed_at = now()'), 'closed and still linked').rejects.toThrow(new RegExp(CLOSED_CHECK))
    await close(id)
    expect(await held(id)).toMatchObject({ closed: true, closed_auth_user_id: login, auth_user_id: null, anonymised: false, bookings: 1 })
    await expect(set(`auth_user_id = '${other}'`), 'linked again').rejects.toThrow(new RegExp(CLOSED_CHECK))
    await expect(set('anonymised_at = now()'), 'anonymised with its email').rejects.toThrow(new RegExp(CLOSED_CHECK))
    await set('anonymised_at = now(), closed_email = NULL')
    expect(await held(id)).toMatchObject({ closed: true, closed_email: null, anonymised: true, bookings: 1 })
    // Put back by hand (the runbook's way): every one of the four emptied together.
    await set(`closed_at = NULL, closed_email = NULL, closed_auth_user_id = NULL, anonymised_at = NULL, auth_user_id = '${other}'`)
    expect(await held(id)).toMatchObject({ closed: false, auth_user_id: other })
  })

  it("a closed account's login is removed, with what Supabase keeps under it; the customer's row and bookings stay, and the login still to remove empties itself; a second call removes nothing and doesn't fail", async () => {
    // Stand-ins for two of the tables live keeps under a login, with live's own keys (read on 10 Dec 2026).
    await pg.admin.unsafe(`CREATE TABLE IF NOT EXISTS auth.identities (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS auth.sessions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE);
      CREATE TABLE IF NOT EXISTS auth.refresh_tokens (id bigserial PRIMARY KEY, session_id uuid REFERENCES auth.sessions(id) ON DELETE CASCADE);`)
    const under = async (login: string) =>
      (await first(`SELECT (SELECT count(*)::int FROM auth.identities WHERE user_id = '${login}') AS i, (SELECT count(*)::int FROM auth.sessions WHERE user_id = '${login}') AS s, (SELECT count(*)::int FROM auth.refresh_tokens) AS t`)) as number[]
    const login = await newLogin()
    const id = await customer(login)
    await pg.admin.unsafe(`INSERT INTO auth.identities (user_id) VALUES ('${login}'); WITH s AS (INSERT INTO auth.sessions (user_id) VALUES ('${login}') RETURNING id) INSERT INTO auth.refresh_tokens (session_id) SELECT id FROM s;`)
    expect(await under(login)).toEqual([1, 1, 1])
    await close(id)
    const before = (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM customers'))[0]?.n

    expect(await removeLogin(login)).toBe('removed')
    expect(await loginIsThere(login)).toBe(false)
    expect(await under(login)).toEqual([0, 0, 0])
    expect(await held(id)).toMatchObject({ closed: true, closed_auth_user_id: null, auth_user_id: null, bookings: 1 })
    expect((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM customers'))[0]?.n).toBe(before)

    expect(await removeLogin(login)).toBe('gone')
    expect(await removeLogin(crypto.randomUUID())).toBe('gone')
    expect(await removeLogin(null)).toBe('gone')
    expect(await held(id)).toMatchObject({ closed: true, closed_auth_user_id: null, bookings: 1 })
  })

  it("a login that isn't a closed account's is never removed: an open customer's own, one no customer has, and one its owner has signed in with again since closing", async () => {
    const open = await newLogin()
    const openCustomer = await customer(open)
    expect(await removeLogin(open)).toBe('in_use')
    const nobodys = await newLogin()
    expect(await removeLogin(nobodys)).toBe('not_closed')
    // Closed, then signed in again before the login was removed: the new account has it.
    const again = await newLogin()
    const closed = await customer(again)
    await close(closed)
    const fresh = await customer(again)
    expect(await removeLogin(again)).toBe('in_use')
    for (const login of [open, nobodys, again]) expect(await loginIsThere(login)).toBe(true)
    expect(await held(openCustomer)).toMatchObject({ closed: false, auth_user_id: open })
    expect(await held(fresh)).toMatchObject({ closed: false, auth_user_id: again })
    // The new account closed as well: nobody has the login now, so it goes, and both rows let go of it.
    await close(fresh)
    expect(await removeLogin(again)).toBe('removed')
    expect(await held(closed)).toMatchObject({ closed: true, closed_auth_user_id: null })
    expect(await held(fresh)).toMatchObject({ closed: true, closed_auth_user_id: null })
  })

  it("a login removed any other way (Supabase's own page) empties the login still to remove, and leaves the closed account as it was", async () => {
    const login = await newLogin()
    const id = await customer(login)
    await close(id)
    await pg.admin.unsafe(`DELETE FROM auth.users WHERE id = '${login}'`)
    expect(await held(id)).toMatchObject({ closed: true, closed_auth_user_id: null, bookings: 1 })
    expect(await removeLogin(login)).toBe('gone')
  })

  it("only the Worker's role may call the function: anon, authenticated, service_role and any other role are refused, and the Worker can't reach Supabase's logins any other way", async () => {
    const login = await newLogin()
    await close(await customer(login))
    await pg.admin.unsafe("DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'someone_else') THEN CREATE ROLE someone_else NOLOGIN; GRANT USAGE ON SCHEMA public TO someone_else; END IF; END $$;")
    for (const role of ['anon', 'authenticated', 'service_role', 'someone_else']) {
      await expect(pg.admin.begin(async (tx) => {
        await tx.unsafe(`SET LOCAL ROLE ${role}`)
        await tx.unsafe(`SELECT public.${LOGIN_FUNCTION}('${login}')`)
      }), role).rejects.toThrow(new RegExp(`permission denied for function ${LOGIN_FUNCTION}`))
    }
    await expect(db.query('DELETE FROM auth.users')).rejects.toThrow(/permission denied/)
    await expect(db.query('SELECT id FROM auth.users')).rejects.toThrow(/permission denied/)
    expect(await loginIsThere(login)).toBe(true)
    expect(await removeLogin(login)).toBe('removed')
  })

  it("the function needs nothing live's postgres doesn't have: owned by a role that is no superuser, with live's rights on Supabase's logins and their row level security on, it removes the login all the same", async () => {
    const login = await newLogin()
    const id = await customer(login)
    await close(id)
    // Live's postgres: no superuser, BYPASSRLS, SELECT, UPDATE and DELETE on auth.users, the owner of customers.
    await pg.admin.unsafe(`CREATE ROLE live_postgres NOLOGIN NOSUPERUSER BYPASSRLS;
      GRANT USAGE ON SCHEMA auth, public TO live_postgres;
      GRANT CREATE ON SCHEMA public TO live_postgres;
      GRANT SELECT, UPDATE, DELETE ON auth.users TO live_postgres;
      GRANT SELECT ON public.customers TO live_postgres;
      ALTER TABLE auth.users ENABLE ROW LEVEL SECURITY;
      ALTER FUNCTION public.${LOGIN_FUNCTION}(uuid) OWNER TO live_postgres;`)
    try {
      expect(await first(`SELECT pg_get_userbyid(proowner) AS owner FROM pg_proc WHERE oid = 'public.${LOGIN_FUNCTION}(uuid)'::regprocedure`)).toEqual(['live_postgres'])
      expect(await removeLogin(login)).toBe('removed')
      expect(await held(id)).toMatchObject({ closed: true, closed_auth_user_id: null, bookings: 1 })
    } finally {
      await pg.admin.unsafe(`ALTER FUNCTION public.${LOGIN_FUNCTION}(uuid) OWNER TO postgres;
        ALTER TABLE auth.users DISABLE ROW LEVEL SECURITY;
        DROP OWNED BY live_postgres;
        DROP ROLE live_postgres;`)
    }
  })

  it('a sign-in and the removal take turns on the login: a sign-in that links it first keeps it; one that comes second finds it gone and links nothing', async () => {
    const second = pg.connect()
    const race = makeRace(pg, db, second)
    const link = async (tx: Tx, id: string, login: string) => {
      try {
        return (await tx.query<{ id: string }>('UPDATE customers SET auth_user_id = $2::uuid WHERE id = $1::uuid RETURNING id', [id, login]))[0]?.id
      } catch (err) {
        throw new Refused(String(err))
      }
    }

    const kept = await newLogin()
    await close(await customer(kept))
    const back = await customer(null)
    const signInFirst = await race<string | undefined>((tx, who) => (who === 'first' ? link(tx, back, kept) : removeLogin(kept, tx)), 'commit')
    expect(signInFirst.second).toEqual({ won: 'in_use' })
    expect(await loginIsThere(kept)).toBe(true)
    expect(await held(back)).toMatchObject({ auth_user_id: kept })

    const gone = await newLogin()
    await close(await customer(gone))
    const late = await customer(null)
    const signInSecond = await race<string | undefined>((tx, who) => (who === 'first' ? removeLogin(gone, tx) : link(tx, late, gone)), 'commit')
    expect(signInSecond.first).toEqual({ won: 'removed' })
    expect(signInSecond.second).toMatchObject({ refused: { reason: expect.stringMatching(/customers_auth_user_id_fkey/) } })
    expect(await loginIsThere(gone)).toBe(false)
    expect(await held(late)).toMatchObject({ auth_user_id: null, closed: false })
  })

  it("the code table: the Worker reads, adds and changes a code and never deletes one; nobody else reads or changes it; at most 5 tries; a code ends after it starts; a customer's codes are theirs", async () => {
    const id = await customer(null)
    const ADD = "INSERT INTO account_close_codes (customer_id, code_hash, expires_at) VALUES ($1::uuid, 'hash', now() + interval '10 minutes') RETURNING id, tries, used_at"
    const [code] = await db.query<{ id: string; tries: number; used_at: unknown }>(ADD, [id])
    expect(code).toMatchObject({ tries: 0, used_at: null })
    const tried = (tries: number) => db.query('UPDATE account_close_codes SET tries = $2::int, used_at = now() WHERE id = $1::uuid', [code?.id, tries])
    await tried(5)
    for (const tries of [6, -1]) await expect(tried(tries), String(tries)).rejects.toThrow(/account_close_codes_tries_check/)
    await expect(db.query('UPDATE account_close_codes SET expires_at = created_at')).rejects.toThrow(/account_close_codes_expires_after_start_check/)
    await expect(db.query(ADD, [crypto.randomUUID()])).rejects.toThrow(/account_close_codes_customer_id_fkey/)
    await expect(db.query('DELETE FROM account_close_codes')).rejects.toThrow(/permission denied/)
    await expect(db.query('TRUNCATE account_close_codes')).rejects.toThrow(/permission denied|must be owner/)
    for (const role of ['anon', 'authenticated', 'service_role']) {
      for (const right of ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) {
        expect(await first(`SELECT has_table_privilege('${role}', 'public.${CODES}', '${right}') AS may`), `${role} ${right}`).toEqual([false])
      }
    }
    expect(await first(`SELECT relrowsecurity FROM pg_class WHERE oid = 'public.${CODES}'::regclass`)).toEqual([true])
  })

  it("the Worker's own role writes a row of each of the eighteen kinds and of no other kind; without 047 the three are refused", async () => {
    const write = (kind: string) => db.query("INSERT INTO email_outbox (key, kind, recipient) VALUES ($1, $2, 'bob@example.test')", [`${kind}:${crypto.randomUUID()}`, kind])
    for (const kind of [...OLD_KINDS, ...NEW_KINDS]) await write(kind)
    for (const other of ['newsletter', 'account_code', 'account_anonymised']) await expect(write(other)).rejects.toThrow(new RegExp(KIND_CHECK))
    await pg.admin.unsafe('DELETE FROM public.email_outbox')
    await runDown()
    for (const kind of NEW_KINDS) await expect(write(kind)).rejects.toThrow(new RegExp(KIND_CHECK))
    await write('booking_confirmed')
  })

  it("the header's own SQL answers as it says: before it is applied, after it, and the three standing counts", async () => {
    await runDown()
    for (const mark of ["nothing of 047's is there yet", 'the check allows the fifteen kinds, and no row holds any other', 'whoever applies this may remove a login']) {
      expect(await text(checkUnder(mark)), mark).toBe(answerUnder(mark))
    }
    await apply()
    const after = [
      'no account is closed: no row was written',
      'the check on a closed account',
      'both keys to Supabase',
      'the function runs as postgres, with no search path',
      'who may call the function',
      'the function finds no such login',
      'the code table is there, empty',
      'the check allows the eighteen kinds',
    ]
    for (const mark of after) expect(await text(checkUnder(mark)), mark).toBe(answerUnder(mark))

    const closed = 'standing, once `customer_close` is on: closed accounts whose login'
    const names = 'standing, once `customer_close` is on: closed accounts that still hold a name'
    const emails = "standing, once `customer_close` is on: the three kinds' emails"
    expect(await text(checkUnder(closed))).toBe(answerUnder(closed))
    expect(await text(checkUnder(names))).toBe(answerUnder(names))
    expect(await text(checkUnder(emails))).toBe(answerUnder(emails))
    const login = await newLogin()
    const id = await customer(login)
    await close(id)
    await db.query("UPDATE customers SET closed_at = now() - interval '2 hours' WHERE id = $1::uuid", [id])
    expect(await text(checkUnder(closed))).toBe('1')
    expect(await text(checkUnder(names)), 'closed today').toBe('0')
    // W92o2: no membership is left to wait for once an account is closed (WQ253). W92o3: at most the week staff are shown that
    // the closing email couldn't be sent, so after eight days something is wrong.
    await db.query("UPDATE customers SET closed_at = now() - interval '7 days 12 hours' WHERE id = $1::uuid", [id])
    expect(await text(checkUnder(names)), 'closed a week ago, its email never sent').toBe('0')
    await db.query("UPDATE customers SET closed_at = now() - interval '9 days' WHERE id = $1::uuid", [id])
    expect(await text(checkUnder(names)), 'closed nine days ago').toBe('1')
    await db.query('UPDATE customers SET closed_email = NULL, anonymised_at = now() WHERE id = $1::uuid', [id])
    expect(await text(checkUnder(names)), 'its name taken away').toBe('0')
    for (const kind of NEW_KINDS) await db.query("INSERT INTO email_outbox (key, kind, given_up_at) VALUES ($1, $2, NULL), ($3, $2, now())", [`${kind}:owed`, kind, `${kind}:given-up`])
    expect(await text(checkUnder(emails))).toBe('3, 3')
  })

  it('the Down, run as one transaction, refuses with nothing changed while an account is closed, or while an email of any of the three is there, owed or ended; with none it takes all of 047 away', async () => {
    const withIt = await catalog()
    const id = await customer(await newLogin())
    await close(id)
    await expect(runDown()).rejects.toThrow(/An account is closed/)
    expect(await catalog()).toEqual(withIt)
    await db.query('UPDATE customers SET closed_email = NULL, closed_auth_user_id = NULL, anonymised_at = now() WHERE id = $1::uuid', [id])
    await expect(runDown(), 'anonymised').rejects.toThrow(/An account is closed/)
    await db.query('UPDATE customers SET closed_at = NULL, anonymised_at = NULL WHERE id = $1::uuid', [id])
    for (const kind of NEW_KINDS) {
      await db.query('INSERT INTO email_outbox (key, kind, sent_at) VALUES ($1, $1, now())', [kind])
      await expect(runDown(), kind).rejects.toThrow(/A close account or data email is in the outbox/)
      expect(await catalog()).toEqual(withIt)
      await pg.admin.unsafe(`DELETE FROM public.email_outbox WHERE key = '${kind}'`)
    }
    await runDown()
    expect(await catalog()).toEqual(without047(withIt))
  })

  it("the test databases' Worker role matches live on the code table, set up afresh: no DELETE (database.ts, WORKER_ROLE_SQL)", async () => {
    const lite = await startTestDatabase({ schema: 'live' })
    try {
      expect(await lite.db.query("SELECT has_table_privilege('paddock_worker', 'public.account_close_codes', 'DELETE') AS d, has_table_privilege('paddock_worker', 'public.account_close_codes', 'UPDATE') AS u")).toEqual([{ d: false, u: true }])
    } finally {
      await lite.stop()
    }
  }, 120_000)
})
