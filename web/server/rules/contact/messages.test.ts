import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from '@/app/api/v1/shop/contact/route'
import { CONTACT_LIMITS, contactMessageInputSchema } from '@/contracts'
import { CONTACT_SUBJECTS } from '@/lib/contact/subjects'
import type { Db } from '@/server/db'
import { composeEmail, type ComposedEmail, type EmailConfig } from '@/server/rules/email/compose'
import { drainOutbox, type SendRequest } from '@/server/rules/email/drain'
import { emailNotSentWords, type OutboxFilter, type OutboxRow } from '@/server/rules/email/outbox'
import { startTestDatabase, type TestDatabase } from '@/server/rules/testing/database'
import { startRealPostgres } from '@/server/rules/testing/real-postgres'
import { CLUB_EMAIL_QUERY, readClubEmail } from './club-email'
import { CONTACT_MESSAGES_PER_DAY, saveContactMessage } from './messages'

// Brief W102: Send on the Contact page's form, through POST /api/v1/shop/contact on the live schema (migration 051 in it):
//  - what it takes: each field, the optional ones empty, how long each may be;
//  - what guards it: the caller's limit, then Turnstile for the `contact` widget, before anything is written; then 5
//    messages a London day for one email address;
//  - the message saved and its two emails owed, in one transaction: all three or none;
//  - the two emails: the club's with every field and replies to the sender; the sender's with nothing they typed.
// The 12-month clear-out is migration-051.test.ts's.

vi.setConfig({ testTimeout: 60_000 })

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({ openRequestDb: () => holder.db as Db, closeRequestDb: () => {} }))
const limiter = vi.hoisted(() => ({ counted: [] as string[], full: false }))
vi.mock('@/server/http/rate-limit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/http/rate-limit')>()),
  checkoutAllowed: async (_request: Request, what: string) => {
    limiter.counted.push(what)
    return !limiter.full
  },
}))
const sends = vi.hoisted(() => ({ asked: [] as unknown[] }))
vi.mock('@/server/email/resend', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/email/resend')>()),
  sendOwedEmailsNow: async (_db: Db, filter: OutboxFilter) => (sends.asked.push(filter), null),
}))
const settings = vi.hoisted(() => ({ email: 'info@paddock.test' as string | null }))
vi.mock('./club-email', async (importOriginal) => ({ ...(await importOriginal<typeof import('./club-email')>()), readClubEmail: vi.fn(async () => settings.email) }))

let database: TestDatabase
let db: Db
/** What Cloudflare says of a token: each test's own. */
let siteverify: { success: boolean; action: string; hostname: string }
beforeAll(async () => {
  database = await startTestDatabase({ schema: 'live' })
  db = database.db
  holder.db = db
}, 120_000)
afterAll(() => database.stop())
beforeEach(async () => {
  await database.pg.exec('RESET ROLE; DELETE FROM contact_messages; DELETE FROM email_outbox; DELETE FROM api_idempotency; SET ROLE paddock_worker;')
  limiter.counted.length = 0
  limiter.full = false
  sends.asked.length = 0
  settings.email = 'info@paddock.test'
  siteverify = { success: true, action: 'contact', hostname: 'localhost' }
  vi.stubEnv('TURNSTILE_SECRET_KEY', 'a-secret-for-these-tests-only')
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify(siteverify), { headers: { 'content-type': 'application/json' } }))
  return () => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  }
})

const FULL = {
  name: 'Bob Miller',
  email: 'bob@example.com',
  mobile: '07700 900123',
  subject: 'exclusive-hire',
  orderNumber: 'PWC-1042',
  message: 'Can we hire the sauna on a Friday?\n\nThere are ten of us.',
}
const SHORT = { name: 'Bob', email: 'bob@example.com', subject: 'general', message: 'Hello' }

interface Answer {
  status: number
  body: { ok: boolean; data?: unknown; error?: { code: string; message: string; details?: Record<string, unknown> } }
}
async function send(body: unknown, options: { key?: string; token?: string | null } = {}): Promise<Answer> {
  const token = options.token === undefined ? 'a-token' : options.token
  const response = await POST(
    new Request('https://paddock.test/api/v1/shop/contact', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': options.key ?? crypto.randomUUID(), ...(token === null ? {} : { 'turnstile-token': token }) },
      body: JSON.stringify(body),
    }) as never,
    { params: Promise.resolve({}) } as never
  )
  return { status: response.status, body: (await response.json()) as Answer['body'] }
}

const saved = () => db.query<Record<string, unknown>>('SELECT name, email, mobile, subject, order_number, message FROM contact_messages ORDER BY created_at, name')
const owed = () => db.query<{ key: string; kind: string; recipient: string | null; subject_id: string }>('SELECT key, kind, recipient, subject_id FROM email_outbox ORDER BY kind')
const pressesKept = async () => (await db.query('SELECT key FROM api_idempotency')).length
const onlyId = async () => (await db.query<{ id: string }>('SELECT id FROM contact_messages'))[0]?.id as string

const CONFIG: EmailConfig = { sanity: null, site: 'https://paddock.test', linkSecret: 'w102-the-link-signing-secret-for-these-tests-only', clubAddress: 'hello@paddock.test', staffAddress: 'orders@paddock.test' }
const ROW_SQL = `SELECT id, key, kind, order_id, subject_id, recipient, details, attempts, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at FROM email_outbox WHERE kind = $1`
async function composed(kind: string, config: EmailConfig = CONFIG) {
  const [row] = await db.query<OutboxRow>(ROW_SQL, [kind])
  if (!row) throw new Error(`No ${kind} row`)
  return composeEmail(db, row, config)
}
async function emailOf(kind: string): Promise<ComposedEmail> {
  const made = await composed(kind)
  if (made?.kind !== 'email') throw new Error(`${kind} made no email: ${JSON.stringify(made)}`)
  return made.email
}
const linesOf = (text: string): string[] => text.split('\n').map((line) => line.replaceAll(String.fromCodePoint(0xa0), ' ').trim()).filter((line) => line !== '')

describe('what the form may send', () => {
  const fits = (change: Record<string, unknown>) => contactMessageInputSchema.safeParse({ ...FULL, ...change }).success

  it('each of the seven subjects, and no other', () => {
    expect(CONTACT_SUBJECTS.map((subject) => subject.label)).toEqual(['General enquiry', 'Bookings', 'Memberships & passes', 'Exclusive hire', 'Events', 'Gift cards & shop', 'Other'])
    for (const { id } of CONTACT_SUBJECTS) expect(fits({ subject: id }), id).toBe(true)
    for (const subject of ['', 'Bookings', 'refunds', null, undefined]) expect(fits({ subject }), String(subject)).toBe(false)
  })

  it('a name, an email address and a message, none of them blank; a field it doesn’t know is refused', () => {
    for (const field of ['name', 'message']) for (const value of ['', '   ', '\n', undefined]) expect(fits({ [field]: value }), `${field} ${JSON.stringify(value)}`).toBe(false)
    for (const email of ['', 'bob', 'bob@', '@example.com', 'bob@example', 'bob @example.com', 'a@b.co,c@d.co', 'a,b@example.com', 'Bob <bob@example.com>', undefined]) expect(fits({ email }), String(email)).toBe(false)
    for (const email of ['bob@example.com', ' bob@example.com ', "o'neil+paddock@mail.example.co.uk"]) expect(fits({ email }), email).toBe(true)
    expect(fits({ website: 'https://example.com' })).toBe(false)
  })

  it('the mobile number and the order number left out or empty; an order number of 40 characters and not 41', () => {
    expect(contactMessageInputSchema.safeParse(SHORT).success).toBe(true)
    expect(fits({ mobile: '', orderNumber: '' })).toBe(true)
    expect([fits({ orderNumber: 'x'.repeat(40) }), fits({ orderNumber: 'x'.repeat(41) })]).toEqual([true, false])
    for (const [field, most] of Object.entries(CONTACT_LIMITS)) {
      const value = field === 'email' ? `${'x'.repeat(most - 11)}@example.com` : 'x'.repeat(most + 1)
      expect(value.length).toBe(most + 1)
      expect(fits({ [field]: value }), field).toBe(false)
    }
  })

  it('a message that doesn’t fit is refused with nothing written', async () => {
    const answer = await send({ ...FULL, email: 'bob' })
    expect([answer.status, answer.body.error?.code]).toEqual([400, 'VALIDATION'])
    expect([await saved(), await owed()]).toEqual([[], []])
  })
})

describe('a message sent', () => {
  it('is saved as it was typed, with both emails owed, by one transaction; the answer says only that it was sent; the two are sent at once', async () => {
    const answer = await send(FULL)
    expect(answer).toEqual({ status: 200, body: expect.objectContaining({ ok: true, data: { sent: true } }) })
    expect(await saved()).toEqual([{ name: 'Bob Miller', email: 'bob@example.com', mobile: '07700 900123', subject: 'exclusive-hire', order_number: 'PWC-1042', message: FULL.message }])
    const id = await onlyId()
    expect(await owed()).toEqual([
      { key: `contact_message:${id}`, kind: 'contact_message', recipient: 'info@paddock.test', subject_id: id },
      { key: `contact_message_received:${id}`, kind: 'contact_message_received', recipient: 'bob@example.com', subject_id: id },
    ])
    const writers = await db.query<{ txn: string }>('SELECT xmin::text AS txn FROM contact_messages UNION SELECT xmin::text FROM email_outbox')
    expect(writers).toHaveLength(1)
    expect(sends.asked).toEqual([{ keys: [`contact_message:${id}`, `contact_message_received:${id}`] }])
  })

  it('with the optional fields left out or blank, holds nothing for them; spaces round a field and a name typed over lines are tidied', async () => {
    await send({ ...SHORT, mobile: '  ', orderNumber: '' })
    expect(await saved()).toEqual([{ name: 'Bob', email: 'bob@example.com', mobile: null, subject: 'general', order_number: null, message: 'Hello' }])
    await database.pg.exec('RESET ROLE; DELETE FROM contact_messages; SET ROLE paddock_worker;')
    await send({ ...SHORT, name: ' Bob\r\nMiller ', email: ' bob@example.com ', message: '\n Hello \n' })
    expect(await saved()).toEqual([{ name: 'Bob Miller', email: 'bob@example.com', mobile: null, subject: 'general', order_number: null, message: 'Hello' }])
  })

  it('an email that can’t be owed: no message is kept either, and the press isn’t told it was sent', async () => {
    await database.pg.exec(`RESET ROLE;
      CREATE FUNCTION w102_no() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no'; END $$;
      CREATE TRIGGER w102_no BEFORE INSERT ON email_outbox FOR EACH ROW WHEN (NEW.kind = 'contact_message_received') EXECUTE FUNCTION w102_no();
      SET ROLE paddock_worker;`)
    try {
      const answer = await send(FULL)
      expect(answer.body.ok).toBe(false)
      expect([await saved(), await owed(), sends.asked]).toEqual([[], [], []])
    } finally {
      await database.pg.exec('RESET ROLE; DROP TRIGGER w102_no ON email_outbox; DROP FUNCTION w102_no(); SET ROLE paddock_worker;')
    }
  })

  it('the same press sent again (after no answer) is one message, answered the same', async () => {
    const key = crypto.randomUUID()
    const first = await send(FULL, { key })
    const again = await send(FULL, { key })
    expect([first.status, again.status, again.body.data]).toEqual([200, 200, { sent: true }])
    expect([(await saved()).length, (await owed()).length]).toEqual([1, 2])
  })
})

describe('what guards it', () => {
  it('Turnstile: no token, one Cloudflare refuses, and one made for Pay: 403, nothing written and the key left unused', async () => {
    const refused: Answer[] = [await send(FULL, { token: null })]
    siteverify = { success: false, action: 'contact', hostname: 'localhost' }
    refused.push(await send(FULL))
    siteverify = { success: true, action: 'pay', hostname: 'localhost' }
    const key = crypto.randomUUID()
    refused.push(await send(FULL, { key }))
    expect(refused.map((answer) => [answer.status, answer.body.error?.code])).toEqual([[403, 'FORBIDDEN'], [403, 'FORBIDDEN'], [403, 'FORBIDDEN']])
    expect([await saved(), await owed(), await pressesKept()]).toEqual([[], [], 0])
    siteverify = { success: true, action: 'contact', hostname: 'localhost' }
    expect((await send(FULL, { key })).status).toBe(200)
  })

  it('the caller’s own limit, counted as `contact`: 429 before Turnstile is asked, nothing written', async () => {
    limiter.full = true
    const answer = await send(FULL, { token: null })
    expect([answer.status, answer.body.error?.code, limiter.counted]).toEqual([429, 'RATE_LIMITED', ['contact']])
    expect([await saved(), await pressesKept()]).toEqual([[], 0])
  })

  it('five messages a London day for one email address, however it is typed; the sixth is refused with nothing written; another address may still write', async () => {
    expect(CONTACT_MESSAGES_PER_DAY).toBe(5)
    for (const email of ['bob@example.com', 'BOB@example.com', 'Bob@Example.com', 'bob@example.com', 'bob@EXAMPLE.com']) expect((await send({ ...SHORT, email })).status).toBe(200)
    const sixth = await send({ ...SHORT, email: 'bOb@example.com' })
    expect([sixth.status, sixth.body.error?.code]).toEqual([429, 'RATE_LIMITED'])
    expect([(await saved()).length, (await owed()).length]).toEqual([5, 10])
    expect((await send({ ...SHORT, email: 'cat@example.com' })).status).toBe(200)
  })

  it('yesterday’s don’t count: the day starts at London’s midnight', async () => {
    const at = async (when: string) => {
      await database.pg.exec('RESET ROLE; DELETE FROM contact_messages; SET ROLE paddock_worker;')
      await db.query(`INSERT INTO contact_messages (name, email, subject, message, created_at) SELECT 'Bob', 'bob@example.com', 'other', 'Hi', (date_trunc('day', now() AT TIME ZONE 'Europe/London') AT TIME ZONE 'Europe/London') + $1::text::interval FROM generate_series(1, 5)`, [when])
      return (await send(SHORT)).status
    }
    expect([await at('-1 second'), await at('0 seconds')]).toEqual([200, 429])
  })

  it('six presses at once for one address: five are saved (on real Postgres, where presses wait for each other)', async () => {
    const pg = await startRealPostgres()
    try {
      const presses = await Promise.allSettled(
        Array.from({ length: 6 }, () => saveContactMessage(pg.connect(), contactMessageInputSchema.parse(SHORT), { clubEmail: null }))
      )
      expect(presses.filter((press) => press.status === 'fulfilled')).toHaveLength(5)
      expect((await pg.admin.unsafe('SELECT count(*)::int AS n FROM contact_messages'))[0]?.['n']).toBe(5)
    } finally {
      await pg.stop()
    }
  }, 120_000)
})

describe('the club’s email', () => {
  it('goes to the address in Site Settings with every field, and a reply goes to whoever wrote', async () => {
    await send(FULL)
    const email = await emailOf('contact_message')
    expect(email).toMatchObject({ to: 'info@paddock.test', replyTo: 'bob@example.com', subject: 'Contact form: Exclusive hire from Bob Miller', attachments: [] })
    expect(linesOf(email.text)).toEqual([
      'https://paddock.test',
      'NEW MESSAGE FROM THE WEBSITE',
      'Bob Miller has sent a message with the contact form. Reply to this email to answer them.',
      'Name:',
      'Bob Miller',
      'Email:',
      'bob@example.com',
      'Mobile number:',
      '07700 900123',
      'Subject:',
      'Exclusive hire',
      'Order number:',
      'PWC-1042',
      'Message:',
      'Can we hire the sauna on a Friday?',
      'There are ten of us.',
      '©2026 The Paddock Wellness Club',
    ])
  })

  it('says which optional fields were left out; what was typed is words, never HTML', async () => {
    await send({ ...SHORT, message: '<b>Hi</b> <script>alert(1)</script>' })
    const email = await emailOf('contact_message')
    const lines = linesOf(email.text)
    expect([lines[lines.indexOf('Mobile number:') + 1], lines[lines.indexOf('Order number:') + 1]]).toEqual(['Not given', 'Not given'])
    expect(email.html).not.toMatch(/<b>Hi|<script/)
  })

  it('with no address in Site Settings goes to the club’s reply-to address; with neither it waits to be tried again', async () => {
    settings.email = null
    await send(FULL)
    expect((await owed())[0]).toMatchObject({ kind: 'contact_message', recipient: null })
    expect(await emailOf('contact_message')).toMatchObject({ to: 'hello@paddock.test', replyTo: 'bob@example.com' })
    expect(await composed('contact_message', { ...CONFIG, clubAddress: null })).toMatchObject({ kind: 'fault', retry: true })
  })

  it('is sent with the sender as its reply-to; the sender’s own keeps the club’s', async () => {
    await send(FULL)
    const requests: SendRequest[] = []
    await drainOutbox(db, { send: async (request) => (requests.push(request), { outcome: 'sent', id: 'resend-1' }) }, { ...CONFIG, from: 'The Paddock <hi@paddock.test>' }, { filter: { all: true }, limit: 5 })
    expect(requests.map((request) => [request.to, request.replyTo]).sort()).toEqual([
      ['bob@example.com', 'hello@paddock.test'],
      ['info@paddock.test', 'bob@example.com'],
    ])
  })

  it('given up, staff are told a message hasn’t been seen', () => {
    expect(emailNotSentWords({ kind: 'contact_message', recipient: 'info@paddock.test', attempts: 6, last_error: 'Resend 500' })).toBe(
      "We couldn't send a message from the website’s contact form to info@paddock.test after 6 tries. The last try said: Resend 500. The message is saved, but nobody at the club has seen it: tell a manager, so it can be found and answered."
    )
  })
})

describe('the sender’s email', () => {
  it('says it arrived and which subject they chose, with the help line and no button', async () => {
    await send(FULL)
    const email = await emailOf('contact_message_received')
    expect(email).toMatchObject({ to: 'bob@example.com', subject: 'We’ve got your message', attachments: [] })
    expect(email.replyTo).toBeUndefined()
    expect(linesOf(email.text)).toEqual([
      'https://paddock.test',
      'WE’VE GOT YOUR MESSAGE',
      'Thanks for getting in touch. We’ll reply within two working days.',
      'Subject:',
      'Exclusive hire',
      'If you have any questions, you can contact us by replying to this email.',
      '©2026 The Paddock Wellness Club',
    ])
  })

  it('never holds a thing that was typed: not the message, the name, the number or the order number', async () => {
    await send({ ...FULL, name: 'Zedword Buynow', mobile: '07999 555444', orderNumber: 'VISIT-SPAM', message: 'Cheap pills at https://spam.example/now' })
    const email = await emailOf('contact_message_received')
    const whole = `${email.subject}\n${email.html}\n${email.text}`
    for (const typed of ['Zedword', 'Buynow', '07999', 'VISIT-SPAM', 'Cheap', 'pills', 'spam.example']) expect(whole, typed).not.toContain(typed)
  })
})

describe('the club’s address, from Site Settings', () => {
  it('is the published Email; empty, not an address, or Sanity not answering: none', async () => {
    const { readClubEmail: read } = await vi.importActual<typeof import('./club-email')>('./club-email')
    const asked: string[] = []
    expect(await read(async (query) => (asked.push(query), ' info@paddock.test '))).toBe('info@paddock.test')
    expect(asked).toEqual([CLUB_EMAIL_QUERY])
    for (const answer of [null, undefined, '', 'not an address', 7]) expect(await read(async () => answer)).toBeNull()
    expect(await read(async () => Promise.reject(new Error('down')))).toBeNull()
    expect(vi.isMockFunction(readClubEmail)).toBe(true)
  })
})
