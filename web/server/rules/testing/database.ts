import { readFileSync } from 'node:fs'
import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist'
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto'
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp'
import { PGLiteSocketServer } from '@electric-sql/pglite-socket'
import { createDb, type Db } from '@/server/db/client'
import { createPostgresDriver } from '@/server/db/postgres-driver'

export interface TestDatabase {
  /** The Worker's real Db and driver, connected as a role set up like paddock_worker. */
  db: Db
  /** Straight to PGlite, for what the worker login can't do (dropping a table). */
  pg: PGlite
  /** Where the socket listens, for a second client: one that counts its statements, say. */
  url: string
  stop(): Promise<void>
}

export interface TestDatabaseOptions {
  /**
   * 'rules' (the default) is schema.sql: the tables the read rules use, with no foreign keys or
   * triggers, so fixtures can set ids directly. 'live' is live-schema.sql: every table, foreign
   * key, trigger and function from the live catalog, for anything that writes.
   */
  schema?: 'rules' | 'live'
}

/** What live-schema.sql needs in place first. Shared with real-postgres.ts. */
export const LIVE_EXTENSIONS_SQL = `
  CREATE SCHEMA extensions;
  CREATE EXTENSION "uuid-ossp" SCHEMA extensions;
  CREATE EXTENSION pgcrypto SCHEMA extensions;
  CREATE EXTENSION btree_gist SCHEMA public;
  SET search_path = public, extensions;
`

/** The role the Worker logs in as, set up like paddock_worker on live. */
export const WORKER_ROLE_SQL = `
  CREATE ROLE paddock_worker LOGIN BYPASSRLS NOINHERIT NOSUPERUSER NOCREATEROLE NOCREATEDB;
  GRANT USAGE ON SCHEMA public, extensions TO paddock_worker;
  GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO paddock_worker;
  GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO paddock_worker;
  -- W89b: migration 039 grants the order number's sequence on live; every sequence here.
  GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO paddock_worker;
  -- W89f2: migration 040 leaves the Worker no DELETE on the email outbox (live since the lead's REVOKE, 30 Nov).
  DO $$ BEGIN IF to_regclass('public.email_outbox') IS NOT NULL THEN REVOKE DELETE ON public.email_outbox FROM paddock_worker; END IF; END $$;
  -- W92o: and 047 none on the close account codes.
  DO $$ BEGIN IF to_regclass('public.account_close_codes') IS NOT NULL THEN REVOKE DELETE ON public.account_close_codes FROM paddock_worker; END IF; END $$;
  -- W92p: and 049 no UPDATE on the addresses that asked for no reminders. W92z2: 050 gives the DELETE 049 held back
  -- (ticking Booking reminders back on clears an opt-out), so it stays.
  DO $$ BEGIN IF to_regclass('public.reminder_opt_outs') IS NOT NULL THEN REVOKE UPDATE ON public.reminder_opt_outs FROM paddock_worker; END IF; END $$;
  -- W102: and 051 neither on the contact form's messages.
  DO $$ BEGIN IF to_regclass('public.contact_messages') IS NOT NULL THEN REVOKE UPDATE, DELETE ON public.contact_messages FROM paddock_worker; END IF; END $$;
`

/**
 * A real Postgres (PGlite) with a copy of the live schema, reached over a socket through the real
 * driver, so column types and parameters behave as in production. One session only: anything
 * about locks between connections needs real-postgres.ts.
 */
export async function startTestDatabase({ schema = 'rules' }: TestDatabaseOptions = {}): Promise<TestDatabase> {
  const live = schema === 'live'
  const pg = await PGlite.create({ extensions: live ? { uuid_ossp, btree_gist, pgcrypto } : { uuid_ossp } })
  await pg.exec(
    live
      ? LIVE_EXTENSIONS_SQL
      : `CREATE SCHEMA extensions;
         CREATE EXTENSION "uuid-ossp" SCHEMA extensions;
         SET search_path = public, extensions;`
  )
  await pg.exec(readFileSync(path.join(__dirname, live ? 'live-schema.sql' : 'schema.sql'), 'utf8'))
  await pg.exec(`${WORKER_ROLE_SQL} SET ROLE paddock_worker;`)

  const server = new PGLiteSocketServer({ db: pg, port: 0, host: '127.0.0.1', maxConnections: 20 })
  await server.start()
  const url = `postgres://postgres:postgres@${server.getServerConn()}/postgres`
  const db = createDb(createPostgresDriver(url))

  return {
    db,
    pg,
    url,
    async stop() {
      await db.close()
      await server.stop()
      await pg.close()
    },
  }
}

/**
 * Makes now() in a rule's SQL return a fixed instant, by putting a stand-in ahead of pg_catalog on
 * the search path. PGlite is one session, so this holds for every connection until unfreezeNow.
 * Views and database functions keep the real now(): they were bound when they were created.
 */
export async function freezeNow(pg: PGlite, instant: string): Promise<void> {
  await pg.exec(`
    RESET ROLE;
    CREATE SCHEMA IF NOT EXISTS frozen_clock;
    CREATE OR REPLACE FUNCTION frozen_clock.now() RETURNS timestamptz LANGUAGE sql STABLE AS $$ SELECT '${instant}'::timestamptz $$;
    GRANT USAGE ON SCHEMA frozen_clock TO paddock_worker;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA frozen_clock TO paddock_worker;
    SET search_path = frozen_clock, pg_catalog, public, extensions;
    SET ROLE paddock_worker;
  `)
}

export async function unfreezeNow(pg: PGlite): Promise<void> {
  await pg.exec('RESET ROLE; SET search_path = public, extensions; SET ROLE paddock_worker;')
}

/** Ids in a known order, for tie-break tests: rows go in high id first, so storage order is wrong. */
export const LOW_ID = '00000000-0000-4000-8000-00000000000a'
export const HIGH_ID = 'ffffffff-0000-4000-8000-00000000000b'

/** Inserts one row and returns its id. Test data only: the table and column names are literals. */
export async function insert(db: Db, table: string, row: Record<string, unknown>): Promise<string> {
  const columns = Object.keys(row)
  const placeholders = columns.map((_, i) => `$${i + 1}`)
  const sql = `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders.join(', ')}) RETURNING id`
  const rows = await db.query<{ id: string }>(sql, Object.values(row) as never[])
  return rows[0]?.id as string
}

let counter = 0
const next = () => ++counter

export const fixtures = {
  serviceType: (db: Db, row: Record<string, unknown> = {}) =>
    insert(db, 'service_types', { name: `Sauna ${next()}`, booking_type: 'public', ...row }),

  band: (db: Db, row: Record<string, unknown> = {}) =>
    // The counter spelled in letters: session_bands.code allows only a-z and underscores.
    insert(db, 'session_bands', { code: `band_${String(next()).replace(/\d/g, (digit) => 'abcdefghij'.charAt(Number(digit)))}`, name: 'Core', price: '20.00', ...row }),

  session: (db: Db, row: Record<string, unknown>) =>
    insert(db, 'sessions', { start_time: '2030-06-15 10:00:00+00', end_time: '2030-06-15 11:00:00+00', type: 'public', capacity: 10, ...row }),

  customer: (db: Db, row: Record<string, unknown> = {}) =>
    insert(db, 'customers', { first_name: 'Sam', last_name: 'Test', email: `sam${next()}@example.com`, date_of_birth: '1990-01-01', ...row }),

  plan: (db: Db, row: Record<string, unknown> = {}) =>
    insert(db, 'membership_plans', { name: `Plan ${next()}`, level: 'core', ...row }),

  membership: (db: Db, row: Record<string, unknown>) =>
    insert(db, 'customer_memberships', { start_date: '2026-01-01', subscription_status: 'active', ...row }),

  booking: (db: Db, row: Record<string, unknown>) =>
    insert(db, 'bookings', { price_paid: '0', status: 'confirmed', ...row }),

  passType: (db: Db, row: Record<string, unknown> = {}) =>
    insert(db, 'session_pass_types', { name: `Pass ${next()}`, level: 'all_access', ...row }),

  pass: (db: Db, row: Record<string, unknown>) =>
    insert(db, 'customer_session_passes', { sessions_remaining: 5, expiry_date: '2099-01-01', ...row }),

  event: (db: Db, row: Record<string, unknown> = {}) =>
    insert(db, 'events', {
      name: `Event ${next()}`,
      starts_at: '2099-06-15 18:00:00+00',
      ends_at: '2099-06-15 20:00:00+00',
      refund_cutoff_at: '2099-06-14 18:00:00+00',
      capacity: 10,
      access: 'public',
      active: true,
      price_public: '40.00',
      price_pre_herd: '30.00',
      price_herd: '20.00',
      ...row,
    }),

  promo: (db: Db, row: Record<string, unknown> = {}) =>
    insert(db, 'promo_codes', { code: `CODE-${next()}`, discount_type: 'percentage', discount_value: '10', ...row }),

  redemption: (db: Db, row: Record<string, unknown>) =>
    insert(db, 'promo_code_redemptions', { order_id: crypto.randomUUID(), discount_amount: '1', ...row }),
}
