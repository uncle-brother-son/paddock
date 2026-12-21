import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { POST as creditsRoute } from '@/app/api/v1/staff/memberships/[membershipId]/credits/route'
import type { Db } from '@/server/db'
import { SHARED_WORDS } from '@/lib/email/parts'
import type { ComposedEmail } from '@/server/rules/email/compose'
import { claimOwedEmail, EMAIL_KIND_WORDS, EMAIL_KINDS } from '@/server/rules/email/outbox'
import { LOGINS_SQL, seedToMove } from '@/server/rules/testing/customer-changes'
import { DOWN_061 } from '@/server/rules/testing/migration-061'
import { CLOSE_ACCOUNT_SQL, EMAILS_FROM_SQL, keepEmail, linesOf, outboxReads } from '@/server/rules/testing/outbox-emails'
import { ID } from '@/server/rules/testing/replay/scenarios'
import { replay, REPLAY_USER, startReplay, type ReplayEnvironment } from '@/server/rules/testing/sweep/run'
import { workerSide } from '@/server/rules/testing/sweep/worker'

// Brief W149 (WQ557): the email that tells a member staff have added or removed credits, pressed through the route the staff
// app calls. Mo (mo@example.com) is on "Yearling - All-Access": 4 sessions this month (10 November to 9 December) and none
// used, 2 add-on credits, in the Herd, paying each month. The clock starts at 10 Nov 2026 09:00 (London is on GMT).

vi.setConfig({ testTimeout: 60_000 })

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({ openRequestDb: () => holder.db as Db, closeRequestDb: () => {} }))
/** What the route asks to have sent, and (when a test turns it on) the drain itself with a sender that keeps the email. */
const sends = vi.hoisted(() => ({ asked: [] as unknown[], on: false, sent: [] as Array<{ key: string; to: string; subject: string }> }))
vi.mock('@/server/email/resend', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/server/email/resend')>()
  const sendOwedEmailsNow: typeof real.sendOwedEmailsNow = async (from, filter) => {
    sends.asked.push(filter)
    if (!sends.on) return null
    const sender = { send: async (request: { key: string; to: string; subject: string }) => (sends.sent.push({ key: request.key, to: request.to, subject: request.subject }), { outcome: 'sent' as const, id: 'email_1' }) }
    return real.sendOwedEmailsNow(from, filter, { env: { RESEND_API_KEY: 're_test', LINK_SIGNING_SECRET: 'w149-the-link-signing-secret-for-these-tests-only' }, sender })
  }
  return { ...real, sendOwedEmailsNow }
})

const KIND = 'membership_credits_adjusted'
const STAFF_KEY = 'test-staff-api-key'
const REASON = 'Zanzibar: the private note staff typed'

let environment: ReplayEnvironment
let db: Db
beforeAll(async () => {
  process.env.STAFF_API_KEY = STAFF_KEY
  environment = await startReplay()
  db = environment.database.db
  holder.db = db
  await environment.database.pg.exec(LOGINS_SQL)
})
afterAll(() => environment.stop())
afterEach(() => {
  sends.asked = []
  sends.sent = []
  sends.on = false
})

const { rows, made, emailOf } = outboxReads(() => db)
// eslint-disable-next-line no-restricted-syntax -- test data only: every `sql` is a literal written in this file; the id goes in as a parameter
const set = (sql: string) => db.query(`UPDATE customer_memberships SET ${sql} WHERE id = $1`, [ID.membership])
// eslint-disable-next-line no-restricted-syntax -- test data only: as above
const plan = (sql: string) => db.query(`UPDATE membership_plans SET ${sql} WHERE id = $1`, [ID.plan])
const unlimited = async () => {
  await plan('is_unlimited = true, sessions_included = 0')
  await db.query('UPDATE membership_credit_periods SET is_unlimited = true, credits_allocated = 0 WHERE id = $1', [ID.creditPeriod])
}

const run = (name: string, steps: () => Promise<void>) =>
  replay(
    environment,
    {
      name: `w149-${name}`,
      async seed(seedDb, stripe) {
        await seedToMove(seedDb, stripe)
        await seedDb.query(EMAILS_FROM_SQL)
        await seedDb.query("UPDATE membership_plans SET name = 'Yearling - All-Access', addons_included = 2 WHERE id = $1", [ID.plan])
        await seedDb.query("UPDATE customer_memberships SET next_renewal_date = '2026-12-10', is_herd = true, addon_credits_remaining = 2, bonus_addon_credits = 0 WHERE id = $1", [ID.membership])
      },
      run: steps,
    },
    workerSide()
  )

async function press(body: Record<string, unknown>, key: string = crypto.randomUUID()): Promise<{ status: number; body: { ok: boolean; data?: Record<string, unknown> } }> {
  vi.setSystemTime(Date.now() + 1000)
  const response = await creditsRoute(
    new Request(`https://worker.test/api/v1/staff/memberships/${ID.membership}/credits`, {
      method: 'POST',
      headers: { authorization: `Bearer ${STAFF_KEY}`, 'x-staff-email': REPLAY_USER.email, 'idempotency-key': key, 'content-type': 'application/json' },
      body: JSON.stringify({ reason: REASON, ...body }),
    }),
    { params: Promise.resolve({ membershipId: ID.membership }) }
  )
  return { status: response.status, body: (await response.json()) as { ok: boolean; data?: Record<string, unknown> } }
}
/** What each adjustment's audit row says of its email, oldest first. */
const saidOfEmail = async () => (await db.query<{ email: string }>("SELECT details->>'email' AS email FROM audit_log WHERE action = 'membership.credits_adjusted' ORDER BY at, ctid")).map((row) => row.email)
const adjustments = async () => (await db.query<{ id: string }>('SELECT id::text AS id FROM membership_credit_adjustments ORDER BY created_at, id')).map((row) => row.id)
/** The adjustment pressed, and the email it owes, made. */
async function told(creditType: 'session' | 'addon', amount: number): Promise<ComposedEmail> {
  const answer = await press({ creditType, amount })
  expect(answer.body, `${creditType} ${amount}`).toMatchObject({ ok: true })
  const row = (await rows(KIND)).at(-1)
  if (!row) throw new Error('No email was written.')
  return emailOf(row.key)
}
/** What it says from its heading to its footer: a paragraph a line; a button is its words, then its address. */
function bodyOf(email: ComposedEmail): string[] {
  const lines = linesOf(email)
  const from = lines.findIndex((line) => line.toLowerCase() === 'your credits have been updated')
  const to = lines.indexOf(SHARED_WORDS.copyright)
  if (from < 0 || to < 0) throw new Error(`No heading or no footer:\n${lines.join('\n')}`)
  return lines.slice(from + 1, to)
}
const BUTTON = ['View your membership https://paddock.test/account/membership', 'If you have any questions, you can contact us by replying to this email.']
const RENEW = ['When they renew:', 'Your monthly credits renew on 10 December 2026.']

describe('who is owed one', () => {
  it('the tick on: one row, keyed by the adjustment, to the member, with what changed and nothing staff typed; the audit row says so', async () => {
    await run('ticked', async () => {
      const answer = await press({ creditType: 'session', amount: 1, emailCustomer: true })
      expect(answer.status).toBe(200)
      // The screen's answer is what it was.
      expect(Object.keys(answer.body.data ?? {})).toEqual(['period'])
      const [adjustment] = await adjustments()
      const owed = await rows(KIND)
      expect(owed).toHaveLength(1)
      expect(owed[0]).toMatchObject({ key: `${KIND}:${adjustment}`, subject_id: ID.membership, recipient: 'mo@example.com', details: { creditsAdjusted: { creditType: 'session', amount: 1 } } })
      expect(Object.keys(owed[0]?.details ?? {})).toEqual(['creditsAdjusted'])
      expect(JSON.stringify(owed)).not.toMatch(/Zanzibar|Jo|staff/i)
      expect(await saidOfEmail()).toEqual(['queued'])
    })
  })

  it('left out (the staff app published before this): the tick is on', async () => {
    await run('left-out', async () => {
      await press({ creditType: 'addon', amount: 2 })
      expect(await rows(KIND)).toHaveLength(1)
      expect(await saidOfEmail()).toEqual(['queued'])
    })
  })

  it('the tick off: nothing is written, the credits move all the same, and the audit row says it was not asked for', async () => {
    await run('unticked', async () => {
      expect((await press({ creditType: 'session', amount: 1, emailCustomer: false })).body.data).toMatchObject({ period: { credits_allocated: 5 } })
      expect(await rows(KIND)).toEqual([])
      expect(await saidOfEmail()).toEqual(['not_asked'])
    })
  })

  it('anything but true or false is refused, and nothing moves', async () => {
    await run('not-a-tick', async () => {
      expect((await press({ creditType: 'session', amount: 1, emailCustomer: 'no' })).body).toMatchObject({ ok: false, error: { code: 'VALIDATION', field: 'emailCustomer' } })
      expect(await adjustments()).toEqual([])
    })
  })

  it('once for each adjustment: the same press sent again owes no second one, a new press owes its own; a refused press owes none', async () => {
    await run('once', async () => {
      const key = crypto.randomUUID()
      await press({ creditType: 'session', amount: 1 }, key)
      await press({ creditType: 'session', amount: 1 }, key)
      expect(await rows(KIND)).toHaveLength(1)
      await press({ creditType: 'session', amount: 1 })
      expect((await rows(KIND)).map((row) => row.key).sort()).toEqual((await adjustments()).map((id) => `${KIND}:${id}`).sort())
      expect(await adjustments()).toHaveLength(2)
      expect((await press({ creditType: 'session', amount: -50 })).status).toBe(409)
      expect(await rows(KIND)).toHaveLength(2)
    })
  })

  it('a closed account, no address, and a membership that has ended: the credits move, no email is written, and the audit row says why', async () => {
    for (const [why, arrange] of [
      ['account_closed', () => db.query(CLOSE_ACCOUNT_SQL, [ID.member])],
      ['no_address', () => db.query("UPDATE customers SET email = ' ' WHERE id = $1", [ID.member])],
      ['membership_ended', () => set("subscription_status = 'cancelled'")],
      ['membership_ended', () => set("cancel_effective_date = '2026-11-09'")],
    ] as const) {
      await run(why, async () => {
        await arrange()
        expect((await press({ creditType: 'addon', amount: 1 })).body.data, why).toEqual({ addon_credits_remaining: 2, bonus_addon_credits: 1 })
        expect(await rows(KIND), why).toEqual([])
        expect(await saidOfEmail(), why).toEqual([why])
      })
    }
  })

  it('a membership in its last days is still told', async () => {
    await run('last-day', async () => {
      await set("cancel_effective_date = '2026-11-10'")
      await press({ creditType: 'session', amount: 1 })
      expect(await saidOfEmail()).toEqual(['queued'])
    })
  })

  it('a membership from Wix has it held until those emails are on, as every email about one is', async () => {
    await run('wix', async () => {
      await set("wix_order_id = 'wix-mo'")
      await press({ creditType: 'addon', amount: 1 })
      const key = (await rows(KIND))[0]?.key as string
      const claimed = async () => (await claimOwedEmail(db, { keys: [key] } as Parameters<typeof claimOwedEmail>[1])) !== null
      expect(await claimed()).toBe(false)
      await db.query('UPDATE email_settings SET wix_emails = true')
      expect(await claimed()).toBe(true)
    })
  })

  it('before migration 061 the credits still move: no email, and the audit row says the table can’t hold one yet', async () => {
    await run('before-061', async () => {
      const pg = environment.database.pg
      const [check] = await db.query<{ is: string }>("SELECT pg_get_constraintdef(oid) AS is FROM pg_constraint WHERE conname = 'email_outbox_kind_check'")
      await pg.exec(`RESET ROLE; BEGIN; ${DOWN_061} COMMIT; SET ROLE paddock_worker;`)
      try {
        expect((await press({ creditType: 'session', amount: 1 })).status).toBe(200)
        expect(await saidOfEmail()).toEqual(['kind_not_live'])
        expect(await db.query('SELECT 1 FROM email_outbox')).toEqual([])
      } finally {
        await pg.exec(`RESET ROLE; ALTER TABLE public.email_outbox DROP CONSTRAINT email_outbox_kind_check; ALTER TABLE public.email_outbox ADD CONSTRAINT email_outbox_kind_check ${check?.is}; SET ROLE paddock_worker;`)
      }
    })
  })

  it('it is one of the outbox’s kinds, with words for the staff app’s list', () => {
    expect(EMAIL_KINDS.at(-1)).toBe(KIND)
    expect(EMAIL_KIND_WORDS[KIND]).toBe('the customer’s credits updated email')
  })
})

describe('sent straight after the press', () => {
  it('goes once, under the adjustment’s key, and the row is marked sent; with the tick off nothing goes', async () => {
    await run('sent', async () => {
      sends.on = true
      await press({ creditType: 'session', amount: 1 })
      await press({ creditType: 'session', amount: 1, emailCustomer: false })
      const [adjustment] = await adjustments()
      expect(sends.asked).toEqual([{ keys: [`${KIND}:${adjustment}`] }])
      expect(sends.sent).toEqual([{ key: `${KIND}:${adjustment}`, to: 'mo@example.com', subject: 'Your Paddock credits have been updated' }])
      expect(await db.query('SELECT (sent_at IS NOT NULL) AS sent FROM email_outbox')).toEqual([{ sent: true }])
    })
  })
})

describe('what it says', () => {
  it('session credits added and removed: what changed, what they have now, and when it renews', async () => {
    await run('sessions', async () => {
      const added = await told('session', 1)
      keepEmail('session-added', added)
      expect([added.subject, added.to]).toEqual(['Your Paddock credits have been updated', 'mo@example.com'])
      expect(bodyOf(added)).toEqual(['Hi Mo, we’ve added 1 session credit to your Yearling - All-Access membership.', 'What you have now:', '5 sessions left', '2 add-on credits left', ...RENEW, ...BUTTON])
      expect(bodyOf(await told('session', 3))[0]).toBe('Hi Mo, we’ve added 3 session credits to your Yearling - All-Access membership.')
      expect(bodyOf(await told('session', -1)).slice(0, 3)).toEqual(['Hi Mo, we’ve removed 1 session credit from your Yearling - All-Access membership.', 'What you have now:', '7 sessions left'])
      expect(bodyOf(await told('session', -6)).slice(0, 3)).toEqual(['Hi Mo, we’ve removed 6 session credits from your Yearling - All-Access membership.', 'What you have now:', '1 session left'])
      expect(bodyOf(await told('session', -1))[2]).toBe('No sessions left')
    })
  })

  it('add-on credits added and removed: the bonus ones staff give are counted with the month’s own', async () => {
    await run('add-ons', async () => {
      expect(bodyOf(await told('addon', 2))).toEqual(['Hi Mo, we’ve added 2 add-on credits to your Yearling - All-Access membership.', 'What you have now:', '4 sessions left', '4 add-on credits left', ...RENEW, ...BUTTON])
      expect(await db.query('SELECT addon_credits_remaining AS own, bonus_addon_credits AS bonus FROM customer_memberships WHERE id = $1', [ID.membership])).toEqual([{ own: 2, bonus: 2 }])
      const removed = await told('addon', -1)
      keepEmail('addon-removed', removed)
      expect(bodyOf(removed).slice(0, 4)).toEqual(['Hi Mo, we’ve removed 1 add-on credit from your Yearling - All-Access membership.', 'What you have now:', '4 sessions left', '3 add-on credits left'])
      expect(bodyOf(await told('addon', -2))[3]).toBe('1 add-on credit left')
      expect(bodyOf(await told('addon', -1))[3]).toBe('No add-on credits left')
    })
  })

  it('an Unlimited plan: Unlimited sessions; the credits that renew are its add-on ones, and with none of those no day is said', async () => {
    await run('unlimited', async () => {
      await unlimited()
      const added = await told('addon', 1)
      keepEmail('unlimited-addon-added', added)
      expect(bodyOf(added)).toEqual(['Hi Mo, we’ve added 1 add-on credit to your Yearling - All-Access membership.', 'What you have now:', 'Unlimited sessions', '3 add-on credits left', ...RENEW, ...BUTTON])
      await plan('addons_included = 0')
      expect(bodyOf(await told('addon', 1)).slice(1)).toEqual(['What you have now:', 'Unlimited sessions', '4 add-on credits left', ...BUTTON])
    })
  })

  it('before the Herd: the add-on credits are there but not yet to spend, and says so', async () => {
    await run('before-the-herd', async () => {
      await set('is_herd = false')
      const added = await told('addon', 1)
      keepEmail('before-the-herd', added)
      expect(bodyOf(added)[3]).toBe('3 add-on credits, unlocked when you join the Herd')
      await set('addon_credits_remaining = 0, bonus_addon_credits = 0')
      // None to tell of, and the change isn't about them.
      expect(bodyOf(await told('session', 1)).slice(1, 4)).toEqual(['What you have now:', '5 sessions left', 'When they renew:'])
    })
  })

  it('ending, or with a payment owed: the day the credits go, and never that they renew', async () => {
    await run('no-renewal', async () => {
      await set("cancel_effective_date = '2026-11-30'")
      expect(bodyOf(await told('session', 1))).toEqual(['Hi Mo, we’ve added 1 session credit to your Yearling - All-Access membership.', 'What you have now:', '5 sessions left to use before 1 December 2026', '2 add-on credits left', ...BUTTON])
      // Its last day is the month's: still no renewal.
      await set("cancel_effective_date = '2026-12-09'")
      expect(bodyOf(await told('session', 1))[2]).toBe('6 sessions left to use before 10 December 2026')
      await set("cancel_effective_date = NULL, subscription_status = 'past_due'")
      const owed = bodyOf(await told('session', 1))
      expect([owed[2], owed.includes('When they renew:')]).toEqual(['7 sessions left to use before 10 December 2026', false])
    })
  })

  it('with no month of credits running it says the add-on credits alone', async () => {
    await run('no-month', async () => {
      await db.query('DELETE FROM membership_credit_periods WHERE membership_id = $1', [ID.membership])
      expect(bodyOf(await told('addon', 1)).slice(1)).toEqual(['What you have now:', '3 add-on credits left', ...BUTTON])
    })
  })

  it('never the reason staff typed, nor who they are, anywhere in the email', async () => {
    await run('private', async () => {
      for (const [creditType, amount] of [['session', 1], ['session', -1], ['addon', 1], ['addon', -1]] as const) {
        const email = await told(creditType, amount)
        for (const part of [email.subject, email.html, email.text]) expect(part).not.toMatch(/Zanzibar|private note|\bJo\b|jo@example\.com/)
      }
    })
  })

  it('closed or ended between the press and the send: nothing is sent', async () => {
    for (const [reason, arrange] of [
      ['account_closed', () => db.query(CLOSE_ACCOUNT_SQL, [ID.member])],
      ['membership_ended', () => set("subscription_status = 'cancelled'")],
      ['membership_ended', () => set("cancel_effective_date = '2026-11-09'")],
    ] as const) {
      await run(`meanwhile-${reason}`, async () => {
        await press({ creditType: 'session', amount: 1 })
        await arrange()
        const key = (await rows(KIND))[0]?.key as string
        expect(await made(key), reason).toEqual({ kind: 'skip', reason })
      })
    }
  })
})
