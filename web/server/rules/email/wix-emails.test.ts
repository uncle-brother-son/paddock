import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Db } from '@/server/db'
import { SHARED_WORDS } from '@/lib/email/parts'
import type { ComposedEmail } from '@/server/rules/email/compose-parts'
import { openProblems, queueClubEmails } from '@/server/rules/email/club-emails'
import { queueDueEmails } from '@/server/rules/email/due-emails'
import { claimOwedEmail, EMAIL_KIND_WORDS, EMAIL_KINDS } from '@/server/rules/email/outbox'
import { FIRST_PAYMENT_ACTION, NO_CARD_ACTION } from '@/server/rules/memberships/waiting-sql'
import { LOGINS_SQL, seedToMove } from '@/server/rules/testing/customer-changes'
import { insert } from '@/server/rules/testing/database'
import { CLOSE_ACCOUNT_SQL, EMAILS_FROM_SQL, keepEmail, linesOf, outboxReads } from '@/server/rules/testing/outbox-emails'
import { ID } from '@/server/rules/testing/replay/scenarios'
import { replay, startReplay, type ReplayEnvironment } from '@/server/rules/testing/sweep/run'
import { workerSide } from '@/server/rules/testing/sweep/worker'

// Brief W110 items 7 and 8: the emails to the members and pass holders from Wix, and the switch that holds them and every
// other email about an imported membership or pass. Mo's membership (£40, 4 sessions a month, next payment 10 December) and
// Sam's pass (3 sessions, until 2030) are the imported ones. The clock starts at 10 Nov 2026 09:00 (London is on GMT).

vi.setConfig({ testTimeout: 120_000 })

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({ openRequestDb: () => holder.db as Db, closeRequestDb: () => {} }))

let environment: ReplayEnvironment
let db: Db
beforeAll(async () => {
  environment = await startReplay()
  db = environment.database.db
  holder.db = db
  await environment.database.pg.exec(LOGINS_SQL)
})
afterAll(() => environment.stop())

const { row, made, emailOf } = outboxReads(() => db)
const at = (moment: string) => vi.setSystemTime(Date.parse(moment))
const turn = (on: boolean) => db.query('UPDATE email_settings SET wix_emails = $1', [on])
// eslint-disable-next-line no-restricted-syntax -- test data only: every `sql` is a literal written in this file; the id goes in as a parameter
const set = (sql: string) => db.query(`UPDATE customer_memberships SET ${sql} WHERE id = $1`, [ID.membership])

const run = (name: string, on: boolean, steps: () => Promise<void>) =>
  replay(
    environment,
    {
      name: `w110-emails-${name}`,
      async seed(seedDb, stripe) {
        await seedToMove(seedDb, stripe)
        await seedDb.query(EMAILS_FROM_SQL)
        await seedDb.query('UPDATE email_settings SET wix_emails = $1', [on])
        await seedDb.query("UPDATE customer_memberships SET wix_order_id = 'wix-mo', credits_from = '2026-12-10', next_renewal_date = '2026-12-10', is_herd = false, stripe_subscription_id = NULL WHERE id = $1", [ID.membership])
        await seedDb.query("UPDATE customer_session_passes SET wix_order_id = 'wix-sam' WHERE id = $1", [ID.ownedPass])
      },
      run: steps,
    },
    workerSide()
  )

async function queue(): Promise<string[]> {
  const answer = await queueDueEmails(db)
  expect(answer.failed).toEqual([])
  return answer.keys.filter((key) => key.startsWith('wix_'))
}
const MEMBERSHIP = `wix_membership:${ID.membership}`
const PASS = `wix_pass:${ID.ownedPass}`
const reminder = (days: number) => `wix_card_reminder:${ID.membership}:2026-12-10:${days}`
const owe = (key: string, kind: string, subject: string, details: Record<string, unknown> = {}) => insert(db, 'email_outbox', { key, kind, subject_id: subject, recipient: 'mo@example.com', details: JSON.stringify(details) })
/** What an email says from its heading to its footer, a paragraph a line; a button is its words, then its address. */
const bodyOf = (email: ComposedEmail): string[] => {
  const lines = linesOf(email)
  const heading = email.subject.replace(/ \(due .*/, '').toLowerCase()
  const from = lines.findIndex((line) => line.toLowerCase() === heading)
  const to = lines.indexOf(SHARED_WORDS.copyright)
  if (from < 0 || to < 0) throw new Error(`No heading or no footer:\n${lines.join('\n')}`)
  return lines.slice(from + 1, to)
}
const boldOf = (email: ComposedEmail): string[] => [...email.html.matchAll(/<strong[^>]*>([^<]*)<\/strong>/g)].map(([, words]) => words ?? '')
const plan = (values: string) => {
  const sql = `UPDATE membership_plans SET ${values} WHERE id = $1`
  return db.query(sql, [ID.plan])
}
const ACCOUNT = 'https://paddock.test/account/membership'
const SIGN_IN = 'To sign in, just enter your email address and we’ll send you a code. There’s no password to remember.'
const claimed = async (key: string): Promise<boolean> => (await claimOwedEmail(db, { keys: [key] } as Parameters<typeof claimOwedEmail>[1])) !== null

describe('the switch', () => {
  it('is off in the database as it starts, and the three kinds are the outbox’s last before W96’s three and W149’s one', async () => {
    await run('default', false, async () => {
      expect(await db.query("SELECT column_default AS d FROM information_schema.columns WHERE table_name = 'email_settings' AND column_name = 'wix_emails'")).toEqual([{ d: 'false' }])
    })
    expect(EMAIL_KINDS.slice(-7)).toEqual(['wix_membership', 'wix_card_reminder', 'wix_pass', 'membership_plan_changed', 'membership_plan_change_scheduled', 'membership_plan_change_undone', 'membership_credits_adjusted'])
    for (const kind of EMAIL_KINDS) expect(EMAIL_KIND_WORDS[kind]).toBeTruthy()
  })

  it('off: none of the three is written, on any day', async () => {
    await run('off', false, async () => {
      for (const day of ['2026-11-10T09:00:00Z', '2026-12-07T09:00:00Z', '2026-12-10T09:00:00Z']) {
        at(day)
        expect(await queue(), day).toEqual([])
      }
    })
  })

  it('off: every email about an imported membership or pass waits, untried, however long; on, each goes', async () => {
    await run('held', false, async () => {
      const booking = await insert(db, 'bookings', { session_id: ID.session, customer_id: ID.member, party_size: 1, status: 'cancelled', price_paid: '0', redemption_source: 'membership_credit', redeemed_membership_id: ID.membership, start_time: '2026-11-12 10:00:00+00', end_time: '2026-11-12 11:00:00+00' })
      const guest = await insert(db, 'booking_guests', { booking_id: booking, guest_name: 'Alex Guest', guest_type: 'additional_guest', guest_email: 'alex@example.com' })
      const membership = ['booking_payment_needed', 'membership_payment_failed', 'membership_ended', 'membership_renewed', 'membership_cancel_scheduled', 'herd_joined', 'payment_date_changed', 'membership_price_changed']
      for (const kind of membership) await owe(`${kind}:held`, kind, ID.membership)
      for (const kind of ['pass_expiring', 'pass_used_up']) await owe(`${kind}:held`, kind, ID.ownedPass)
      await owe('booking_cancelled:held', 'booking_cancelled', booking, { by: 'lapse' })
      await owe('guest_booking_cancelled:held', 'guest_booking_cancelled', guest, { by: 'lapse' })
      const keys = [...membership, 'pass_expiring', 'pass_used_up', 'booking_cancelled', 'guest_booking_cancelled'].map((kind) => `${kind}:held`)
      at('2026-11-20T09:00:00Z')
      for (const key of keys) expect(await claimed(key), key).toBe(false)
      expect(await db.query("SELECT DISTINCT attempts, claimed_until, skipped_reason, given_up_at FROM email_outbox WHERE key LIKE '%:held'")).toEqual([{ attempts: 0, claimed_until: null, skipped_reason: null, given_up_at: null }])
      await turn(true)
      for (const key of keys) expect(await claimed(key), key).toBe(true)
    })
  })

  it('off: everybody else’s emails go, and so do an imported member’s own that aren’t about the membership', async () => {
    await run('others', false, async () => {
      const booking = await insert(db, 'bookings', { session_id: ID.session, customer_id: ID.member, party_size: 1, status: 'cancelled', price_paid: '0', redemption_source: 'membership_credit', redeemed_membership_id: ID.membership, start_time: '2026-11-12 10:00:00+00', end_time: '2026-11-12 11:00:00+00' })
      // Cancelled by Mo himself, or by the club: not for the payment.
      await owe('booking_cancelled:own', 'booking_cancelled', booking, { cancel: { storeCredit: '0.00' } })
      await owe('booking_cancelled:desk', 'booking_cancelled', booking, { by: 'desk' })
      await owe('store_credit_added:mo', 'store_credit_added', ID.member)
      for (const key of ['booking_cancelled:own', 'booking_cancelled:desk', 'store_credit_added:mo']) expect(await claimed(key), key).toBe(true)
      await set('wix_order_id = NULL, credits_from = NULL')
      await db.query('UPDATE customer_session_passes SET wix_order_id = NULL')
      await owe('membership_ended:bought-here', 'membership_ended', ID.membership)
      await owe('pass_expiring:bought-here', 'pass_expiring', ID.ownedPass)
      await owe('booking_cancelled:bought-here', 'booking_cancelled', booking, { by: 'lapse' })
      for (const key of ['membership_ended:bought-here', 'pass_expiring:bought-here', 'booking_cancelled:bought-here']) expect(await claimed(key), key).toBe(true)
    })
  })

  it('the club isn’t told a member is overdue before the member is told anything; nor of a booking brought from Wix, ever', async () => {
    await run('club', false, async () => {
      await set("subscription_status = 'past_due'")
      at('2026-12-12T12:00:00Z')
      const overdue = async () => (await openProblems(db)).problems.filter((problem) => problem.problem === 'membership_overdue').length
      expect(await overdue()).toBe(0)
      await turn(true)
      expect(await overdue()).toBe(1)
      await turn(false)
      await set('wix_order_id = NULL, credits_from = NULL')
      expect(await overdue()).toBe(1)

      const hire = (wix: string | null, day: string) => insert(db, 'bookings', { session_id: ID.privateSession, customer_id: ID.customer, party_size: 1, status: 'confirmed', price_paid: '0', wix_booking_id: wix, start_time: `${day} 10:00:00+00`, end_time: `${day} 12:00:00+00` })
      const fromWix = await hire('wix-1', '2026-12-20')
      await turn(true)
      expect((await queueClubEmails(db)).keys.filter((key) => key.startsWith('staff_new_booking'))).toEqual([])
      await db.query('UPDATE bookings SET wix_booking_id = NULL WHERE id = $1', [fromWix])
      expect((await queueClubEmails(db)).keys.filter((key) => key.startsWith('staff_new_booking'))).toEqual([`staff_new_booking:${fromWix}`])
    })
  })
})

describe('on: your membership has moved', () => {
  it('once, to each member waiting for a card, in the client’s words (W113)', async () => {
    await run('membership', true, async () => {
      await plan("name = 'Foal - All-Access', level = 'all_access'")
      expect(await queue()).toEqual([MEMBERSHIP, PASS])
      expect(await queue()).toEqual([])
      expect(await row(MEMBERSHIP)).toMatchObject({ kind: 'wix_membership', recipient: 'mo@example.com', order_id: null })
      const email = await emailOf(MEMBERSHIP)
      keepEmail('wix-membership', email)
      expect(email.subject).toBe('Your Paddock membership has moved to our new website')
      expect(bodyOf(email)).toEqual([
        'Hi Mo,',
        'We’ve moved to a new website, and your membership has come with us. You’re now on Foal - All-Access, which gives you 4 sessions a month on any session, any day, including peak times.',
        'You have 4 sessions left this month. Your next payment is on 10 December 2026, at the new price of £40 a month.',
        'Because we’ve changed payment systems, we couldn’t bring your card details across. Please add a card before 10 December 2026 to keep your membership going.',
        `Add your card ${ACCOUNT}`,
        SIGN_IN,
        'You can switch to a different plan from your account at any time before 10 December 2026, free of charge, including our lower-priced Core plans. If you’d rather not continue, you can cancel before 10 December 2026 and you won’t be charged. Any questions, just reply to this email.',
        'See you soon, The Paddock',
      ])
      expect(boldOf(email)).toEqual(['Foal - All-Access', '4 sessions left', '10 December 2026', '£40 a month'])
    })
  })

  it('an unlimited plan says so; one session is one session; none is none', async () => {
    await run('membership-sessions', true, async () => {
      await plan("name = 'Champion - All-Access', level = 'all_access'")
      await queue()
      const says = async () => bodyOf(await emailOf(MEMBERSHIP)).join('\n')
      const left = (count: number) => db.query('UPDATE membership_credit_periods SET credits_allocated = $2 WHERE membership_id = $1', [ID.membership, count])
      await left(1)
      await plan('sessions_included = 1')
      expect(await says()).toContain('which gives you 1 session a month on any session')
      expect(await says()).toContain('You have 1 session left this month.')
      await left(0)
      expect(await says()).toContain('You have 0 sessions left this month.')
      await plan('is_unlimited = true')
      const unlimited = await emailOf(MEMBERSHIP)
      keepEmail('wix-membership-unlimited', unlimited)
      expect(bodyOf(unlimited)[1]).toContain('which gives you unlimited sessions a month on any session, any day, including peak times.')
      expect(bodyOf(unlimited)[2]).toBe('You have unlimited sessions this month. Your next payment is on 10 December 2026, at the new price of £40 a month.')
      expect(boldOf(unlimited)).toContain('unlimited sessions')
    })
  })

  it('W113: a Core plan, whose sessions can’t be used at peak times, is never said to cover any session, and its price is called new, as any plan’s (W123); nor is a plan with no level said to cover any', async () => {
    await run('membership-core', true, async () => {
      await queue()
      for (const level of ["'core'", 'NULL']) {
        await plan(`level = ${level}`)
        const email = await emailOf(MEMBERSHIP)
        if (level !== 'NULL') keepEmail('wix-membership-core', email)
        expect(bodyOf(email)[1], level).toBe('We’ve moved to a new website, and your membership has come with us. You’re now on Core, which gives you 4 sessions a month.')
        expect(email.text, level).not.toMatch(/peak|any session|any day/i)
        expect(bodyOf(email)[2], level).toBe('You have 4 sessions left this month. Your next payment is on 10 December 2026, at the new price of £40 a month.')
      }
      await plan("level = 'core'")
      at('2026-12-10T09:00:00Z')
      expect(bodyOf(await emailOf(MEMBERSHIP))[2]).toBe('Your payment is due today, 10 December 2026, at the new price of £40 a month.')
      at('2026-12-12T09:00:00Z')
      expect(bodyOf(await emailOf(MEMBERSHIP))[2]).toBe('Your payment was due on 10 December 2026, at the new price of £40 a month.')
    })
  })

  it('W113: a move to yearly waiting for that payment: its price is a year’s', async () => {
    await run('membership-yearly', true, async () => {
      await plan("level = 'all_access'")
      await queue()
      await insert(db, 'membership_plan_changes', { membership_id: ID.membership, kind: 'renewal', status: 'scheduled', from_plan_id: ID.plan, to_plan_id: ID.plan, from_billing: 'monthly', to_billing: 'yearly', effective_date: '2026-12-10', channel: 'customer' })
      const text = bodyOf(await emailOf(MEMBERSHIP)).join('\n')
      expect(text).toContain('Your next payment is on 10 December 2026, at the new price of £400 a year.')
      expect(text).not.toContain('£40 a month')
    })
  })

  it('one already cancelled on Wix is told its last day, and is asked for no card', async () => {
    await run('membership-ending', true, async () => {
      await plan("name = 'Foal - All-Access', level = 'all_access'")
      await set("cancel_effective_date = '2026-12-09'")
      expect(await queue()).toContain(MEMBERSHIP)
      const email = await emailOf(MEMBERSHIP)
      keepEmail('wix-membership-ending', email)
      const body = bodyOf(email)
      expect(body.slice(2)).toEqual([
        'You have 4 sessions left this month. Your membership ends on 9 December 2026, and there’s nothing more to pay.',
        `View your membership ${ACCOUNT}`,
        SIGN_IN,
        'Any questions, just reply to this email.',
        'See you soon, The Paddock',
      ])
      expect(body.join('\n')).not.toMatch(/card|next payment|£|switch/i)
    })
  })

  it('one whose payment day had gone by is told it was due, never to add a card before a day that has passed', async () => {
    await run('membership-late', true, async () => {
      await plan("name = 'Foal - All-Access', level = 'all_access'")
      await set("subscription_status = 'past_due'")
      at('2026-12-12T09:00:00Z')
      expect(await queue()).toContain(MEMBERSHIP)
      const email = await emailOf(MEMBERSHIP)
      keepEmail('wix-membership-late', email)
      expect(bodyOf(email).slice(2)).toEqual([
        'Your payment was due on 10 December 2026, at the new price of £40 a month.',
        'Because we’ve changed payment systems, we couldn’t bring your card details across. Please add a card by 14 December 2026 to keep your membership going. We’ll take the £40 when you do.',
        `Add your card ${ACCOUNT}`,
        SIGN_IN,
        'You can switch to a different plan from your account before you add your card, free of charge, including our lower-priced Core plans. If you’d rather not continue, you can cancel before you add your card and you won’t be charged. Any questions, just reply to this email.',
        'See you soon, The Paddock',
      ])
      expect(email.text).not.toMatch(/next payment|before 10 December|sessions? left/i)
    })
  })

  it('W110b: the last day it gives is its three days’ own once they have started, and counted from now before; the payment day itself reads as due today', async () => {
    await run('membership-late-day', true, async () => {
      await plan("level = 'all_access'")
      const says = async () => linesOf(await emailOf(MEMBERSHIP)).join('\n')
      at('2026-12-10T09:00:00Z')
      await queue()
      expect(await says()).toContain('Your payment is due today, 10 December 2026, at the new price of £40 a month.')
      expect(await says()).toContain('Please add a card by 12 December 2026 to keep your membership going.')
      expect(await says()).not.toMatch(/was due|before 10 December|sessions? left/)
      await set("subscription_status = 'past_due'")
      await insert(db, 'audit_log', { actor_type: 'system', action: NO_CARD_ACTION, entity_type: 'membership', entity_id: ID.membership, details: '{}' })
      at('2026-12-11T15:00:00Z')
      expect(await says()).toContain('Your payment was due on 10 December 2026')
      expect(await says()).toContain('Please add a card by 12 December 2026 to keep your membership going.')
      // Before the day it is asked for by that day, as before.
      await set("subscription_status = 'active'")
      at('2026-12-09T15:00:00Z')
      expect(await says()).toContain('Please add a card before 10 December 2026 to keep your membership going.')
    })
  })

  it.each([
    ['not from Wix', 'wix_order_id = NULL, credits_from = NULL'],
    ['with a card set up', "stripe_subscription_id = 'sub_mo'"],
    ['ended', "subscription_status = 'cancelled', cancel_effective_date = '2026-12-09'"],
    ['past its last day', "cancel_effective_date = '2026-11-09'"],
  ])('not to one %s', async (name, sql) => {
    await run(`membership-not-${name}`, true, async () => {
      await set(sql)
      expect(await queue()).toEqual([PASS])
    })
  })

  it('sends nothing when a card was added, or it ended, before it went; nor to a closed account, nor with no address', async () => {
    await run('membership-no-longer', true, async () => {
      await queue()
      await set("stripe_subscription_id = 'sub_mo'")
      expect(await made(MEMBERSHIP)).toEqual({ kind: 'skip', reason: 'card_added' })
      await set("stripe_subscription_id = NULL, subscription_status = 'cancelled'")
      expect((await made(MEMBERSHIP)).kind).toBe('skip')
      await db.query(CLOSE_ACCOUNT_SQL, [ID.member])
      expect(await made(MEMBERSHIP)).toEqual({ kind: 'skip', reason: 'account_closed' })
    })
    await run('membership-closed', true, async () => {
      await db.query(CLOSE_ACCOUNT_SQL, [ID.member])
      expect(await queue()).toEqual([PASS])
    })
    await run('membership-no-address', true, async () => {
      await db.query("UPDATE customers SET email = ' ' WHERE id = $1", [ID.member])
      expect(await queue()).toEqual([PASS])
    })
  })
})

describe('on: the card reminders', () => {
  it('three days before from 09:00 in London, and on the day; not between, not after, and once each', async () => {
    await run('reminders', true, async () => {
      await queue()
      for (const [moment, keys] of [
        ['2026-12-06T12:00:00Z', []],
        ['2026-12-07T08:59:00Z', []],
        ['2026-12-07T09:00:00Z', [reminder(3)]],
        ['2026-12-07T15:00:00Z', []],
        ['2026-12-08T12:00:00Z', []],
        ['2026-12-09T12:00:00Z', []],
        ['2026-12-10T08:59:00Z', []],
        ['2026-12-10T09:00:00Z', [reminder(0)]],
        ['2026-12-10T15:00:00Z', []],
        ['2026-12-11T12:00:00Z', []],
      ] as const) {
        at(moment)
        expect(await queue(), moment).toEqual(keys)
      }
    })
  })

  it('says the amount and the day, in the client’s words (W113), and the same on the day itself', async () => {
    await run('reminder-words', true, async () => {
      await queue()
      at('2026-12-07T09:00:00Z')
      await queue()
      const before = await emailOf(reminder(3))
      keepEmail('wix-card-reminder', before)
      expect(before.subject).toBe('Add a card to keep your membership (due 10 December 2026)')
      expect(bodyOf(before)).toEqual([
        'Hi Mo, your next membership payment of £40 is due on 10 December 2026, and we don’t have a card for you yet. Add one now to keep your sessions going.',
        `Add your card ${ACCOUNT}`,
        SHARED_WORDS.help,
      ])
      at('2026-12-10T09:00:00Z')
      await queue()
      const today = await emailOf(reminder(0))
      expect([today.subject, bodyOf(today)]).toEqual([before.subject, bodyOf(before)])
      // After the day neither goes.
      at('2026-12-11T00:01:00Z')
      expect(await made(reminder(0))).toEqual({ kind: 'skip', reason: 'too_late' })
      expect(await made(reminder(3))).toEqual({ kind: 'skip', reason: 'too_late' })
    })
  })

  it('not on the day the first email went, which has just said it; nor once there is a card, one being set up, or a cancel', async () => {
    await run('reminder-first-day', true, async () => {
      at('2026-12-07T10:00:00Z')
      expect(await queue()).toEqual([MEMBERSHIP, PASS])
      at('2026-12-10T09:00:00Z')
      expect(await queue()).toEqual([reminder(0)])
    })
    const none = async (name: string, change: () => Promise<unknown>) =>
      run(`reminder-not-${name}`, true, async () => {
        await queue()
        at('2026-12-07T09:00:00Z')
        await change()
        expect(await queue(), name).toEqual([])
      })
    await none('card', () => set("stripe_subscription_id = 'sub_mo'"))
    await none('cancelled', () => set("cancel_effective_date = '2026-12-09'"))
    await none('being-set-up', () => insert(db, 'audit_log', { actor_type: 'customer', actor_id: ID.member, action: FIRST_PAYMENT_ACTION, entity_type: 'membership', entity_id: ID.membership, details: JSON.stringify({ state: 'started', startId: 'one' }) }))
    await none('not-from-wix', () => set('wix_order_id = NULL, credits_from = NULL'))
  })

  it('sends nothing once the card is added, or the day has moved', async () => {
    await run('reminder-no-longer', true, async () => {
      await queue()
      at('2026-12-07T09:00:00Z')
      await queue()
      await set("next_renewal_date = '2026-12-20'")
      expect(await made(reminder(3))).toEqual({ kind: 'skip', reason: 'date_changed' })
      await set("stripe_subscription_id = 'sub_mo'")
      expect(await made(reminder(3))).toEqual({ kind: 'skip', reason: 'card_added' })
    })
  })
})

describe('on: your sessions have moved', () => {
  it('once for each pass with sessions left, in the client’s words (W113)', async () => {
    await run('pass', true, async () => {
      expect(await queue()).toContain(PASS)
      const email = await emailOf(PASS)
      keepEmail('wix-pass', email)
      expect(email).toMatchObject({ to: 'sam@example.com', subject: 'Your Paddock sessions have moved to our new website' })
      expect(bodyOf(email)).toEqual([
        'Hi Sam,',
        'We’ve moved to a new website, and your session pass has come with us. You have 3 sessions left, to use by 1 January 2030, on any session.',
        'Sign in with your email address to book. We’ll send you a code, so there’s no password to remember.',
        'Book a session https://paddock.test/book',
        SHARED_WORDS.help,
      ])
      expect(boldOf(email)).toEqual(['3 sessions left', '1 January 2030'])
      await db.query('UPDATE customer_session_passes SET sessions_remaining = 1')
      expect(bodyOf(await emailOf(PASS))[1]).toContain('You have 1 session left, to use by 1 January 2030, on any session.')
      await db.query('UPDATE customer_session_passes SET sessions_remaining = 0')
      expect(await made(PASS)).toEqual({ kind: 'skip', reason: 'no_sessions_left' })
    })
  })

  it.each([
    ['not from Wix', 'wix_order_id = NULL'],
    ['used up', 'sessions_remaining = 0'],
    ['past its day', "expiry_date = '2026-11-09'"],
  ])('not for one %s', async (name, sql) => {
    await run(`pass-not-${name}`, true, async () => {
      // eslint-disable-next-line no-restricted-syntax -- test data only: each `sql` is a literal written above
      await db.query(`UPDATE customer_session_passes SET ${sql}`)
      expect(await queue()).toEqual([MEMBERSHIP])
    })
  })
})

describe('W114: your booking has moved (a Wix booking brought in at a new time)', () => {
  /** Mo's booking from Wix at 09:30 on 12 November, brought in on the 10:00 session, as the import writes it. */
  const imported = async (more: Record<string, unknown> = {}): Promise<string> => {
    const booking = await insert(db, 'bookings', { session_id: ID.session, customer_id: ID.member, party_size: 2, status: 'confirmed', price_paid: '0', paid_elsewhere: 'Paid on Wix', wix_booking_id: 'wix-moved', start_time: '2026-11-12 10:00:00+00', end_time: '2026-11-12 11:00:00+00', ...more })
    const batch = await insert(db, 'import_batches', { source: 'rehearsal' })
    await insert(db, 'import_rows', { batch_id: batch, kind: 'booking', wix_id: 'wix-moved', entity_id: booking, made: true, details: JSON.stringify({ movedFrom: '2026-11-12T09:30', to: ID.session }) })
    return booking
  }
  const moved = async (): Promise<string[]> => {
    const answer = await queueDueEmails(db)
    expect(answer.failed).toEqual([])
    return answer.keys.filter((key) => key.startsWith('booking_moved:'))
  }

  it('off: never written; on: written once, saying the new time, the old one, and the calendar entry at the new time', async () => {
    await run('moved', false, async () => {
      at('2026-11-10T09:00:00Z')
      const booking = await imported()
      const key = `booking_moved:${booking}:wix`
      expect(await moved()).toEqual([])
      expect(await db.query("SELECT count(*)::int AS n FROM email_outbox WHERE kind = 'booking_moved'")).toEqual([{ n: 0 }])
      await turn(true)
      expect(await moved()).toEqual([key])
      for (const later of ['2026-11-10T09:05:00Z', '2026-11-11T09:00:00Z']) {
        at(later)
        expect(await moved(), later).toEqual([])
      }
      expect(await db.query("SELECT count(*)::int AS n FROM email_outbox WHERE kind = 'booking_moved'")).toEqual([{ n: 1 }])
      const email = await emailOf(key)
      keepEmail('wix-booking-moved', email)
      expect(email.to).toBe('mo@example.com')
      expect(email.subject).toBe('Your booking has moved')
      expect(bodyOf(email)).toEqual([
        'Hi Mo, your booking at the Paddock has moved to a new time.',
        'Your new time:',
        'Sauna',
        '10:00 - Thursday 12 November - 60 min',
        '2 people',
        'It was:',
        '09:30 - Thursday 12 November - 60 min',
        `View your booking https://paddock.test/account/bookings/${booking}`,
        SHARED_WORDS.help,
      ])
      const file = email.attachments.find((one) => one.contentType.startsWith('text/calendar'))?.content ?? ''
      expect(String(file)).toContain('DTSTART:20261112T100000Z')
    })
  })

  it.each([
    ['cancelled since', { status: 'cancelled' }],
    ['moved again since', {}],
  ])('not for one %s', async (name, more: Record<string, unknown>) => {
    await run(`moved-not-${name}`, true, async () => {
      at('2026-11-10T09:00:00Z')
      if (!('status' in more)) {
        const other = await insert(db, 'sessions', { service_type_id: ID.serviceType, start_time: '2026-11-13 10:00:00+00', end_time: '2026-11-13 11:00:00+00', type: 'public', capacity: 10, band_id: ID.band })
        await imported({ session_id: other, start_time: '2026-11-13 10:00:00+00', end_time: '2026-11-13 11:00:00+00' })
      } else await imported(more)
      expect(await moved()).toEqual([])
    })
  })

  it('not once it has started', async () => {
    await run('moved-started', true, async () => {
      at('2026-11-12T10:30:00Z')
      await imported()
      expect(await moved()).toEqual([])
    })
  })
})
