import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { NextRequest } from 'next/server'
import Stripe from 'stripe'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { POST } from '@/app/api/stripe/webhook/route'
import type { Db } from '@/server/db'
import { composeEmail, type ComposedEmail, type EmailConfig } from '@/server/rules/email/compose'
import type { OutboxRow } from '@/server/rules/email/outbox'
import { oweMembershipPayment, queueBookingsToPay } from '@/server/rules/email/payment-emails'
import { insert } from '@/server/rules/testing/database'
import { ID, MO_SUBSCRIPTION, seed, whileFailing } from '@/server/rules/testing/replay/scenarios'
import { replayStripe } from '@/server/rules/testing/replay/stripe-binding'
import { replay, startReplay, type ReplayEnvironment } from '@/server/rules/testing/sweep/run'
import { workerSide } from '@/server/rules/testing/sweep/worker'
import { CLOSE_ACCOUNT_SQL, keepEmail } from '@/server/rules/testing/outbox-emails'
import { invoiceEvent, subscriptionUpdatedEvent } from '@/server/rules/testing/webhook'
import type { FakeStripe } from '@/server/stripe/fake'

// Brief W103 item 2 (WQ315): what a member is sent when their membership's payment fails, on the replay's live schema,
// with Stripe's notices posted to the webhook's own route, signed, and the database's own functions. Each email is owed
// once: for a failure's flagged bookings, for each try of an invoice, and for a membership Stripe ended for want of
// payment; never again for a notice sent twice, and never for an ending somebody asked for.
//
// Mo pays £40 a month. His next payment is due on 10 December 2026 and fails that day at 14:00.

vi.setConfig({ testTimeout: 120_000 })

const holder = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/server/db/connection', () => ({ openRequestDb: () => holder.db as Db, closeRequestDb: () => {} }))
vi.mock('@/server/stripe/client', async (importOriginal) => {
  const { stripeClientMock } = await import('@/server/rules/testing/replay/stripe-binding')
  return stripeClientMock(await importOriginal<typeof import('@/server/stripe/client')>())
})

const WEBHOOK_SECRET = 'whsec_w103_payment_emails'
const RENEWS = Date.UTC(2026, 11, 10) / 1000
const NEXT_END = Date.UTC(2027, 0, 10) / 1000
const FAILURE = '2026-12-10T14:00:00.000Z'
const at = (moment: string) => vi.setSystemTime(new Date(moment))
const seconds = (moment: string) => Date.parse(moment) / 1000

let environment: ReplayEnvironment
let db: Db
beforeAll(async () => {
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_w103_payment_emails')
  vi.stubEnv('STRIPE_WEBHOOK_SECRET', WEBHOOK_SECRET)
  environment = await startReplay()
  db = environment.database.db
  holder.db = db
})
afterAll(() => {
  vi.unstubAllEnvs()
  return environment.stop()
})

/** The replay's seed, with Mo's membership on a Stripe subscription whose next payment is on 10 December. */
const run = (name: string, steps: (stripe: FakeStripe) => Promise<void>) =>
  replay(
    environment,
    {
      name: `w103-payment-${name}`,
      async seed(seedDb, stripe) {
        await seed(seedDb, stripe)
        await seedDb.query("UPDATE customer_memberships SET stripe_subscription_id = $1, next_renewal_date = '2026-12-10' WHERE id = $2", [MO_SUBSCRIPTION, ID.membership])
        stripe.addSubscription(MO_SUBSCRIPTION, 'cus_member', 'price_seed_monthly')
      },
      async run({ stripe }) {
        replayStripe.current = stripe
        try {
          await steps(stripe)
        } finally {
          replayStripe.current = null
        }
      },
    },
    workerSide()
  )

/** The notice as Stripe posts it, signed with the endpoint's secret. Answers the route's status. */
async function post(event: Stripe.Event): Promise<number> {
  const payload = JSON.stringify(event)
  const timestamp = Math.floor(Date.now() / 1000)
  const signature = new Stripe('sk_test_w103_payment_emails').webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET, timestamp })
  return (await POST(new NextRequest('http://localhost/api/stripe/webhook', { method: 'POST', body: payload, headers: { 'stripe-signature': signature } }))).status
}

/** A confirmed credit booking of Mo's, at `hour` o'clock (London) on a day. Its id. */
let sessions = 0
async function creditBooking(date: string, hour = 10): Promise<string> {
  const two = (n: number) => String(n).padStart(2, '0')
  const slot = { start_time: `${date} ${two(hour)}:00:00+00`, end_time: `${date} ${two(hour + 1)}:00:00+00` }
  const session = `10000000-0000-4000-8000-0000000b${two(0)}${two(++sessions)}`
  await insert(db, 'sessions', { id: session, service_type_id: ID.serviceType, type: 'public', capacity: 10, band_id: ID.band, ...slot })
  return insert(db, 'bookings', { customer_id: ID.member, party_size: 1, status: 'confirmed', price_paid: '0', redemption_source: 'membership_credit', redeemed_membership_id: ID.membership, session_id: session, ...slot })
}

/** The renewal's invoice, made once; then a try of it that failed, as Stripe tells it. */
function renewalStarts(stripe: FakeStripe): void {
  stripe.startRenewal(MO_SUBSCRIPTION, NEXT_END)
  stripe.setSubscription(MO_SUBSCRIPTION, { status: 'past_due' })
}
const failedTry = (stripe: FakeStripe, attempt: number, nextTry: string | null, more: { id?: string; amountRemaining?: number } = {}) =>
  invoiceEvent('invoice.payment_failed', MO_SUBSCRIPTION, { id: stripe.latestInvoice(MO_SUBSCRIPTION), periodStart: RENEWS, periodEnd: NEXT_END, attempt, nextTry: nextTry === null ? null : seconds(nextTry), ...more })
const paid = (stripe: FakeStripe) => invoiceEvent('invoice.paid', MO_SUBSCRIPTION, { id: stripe.latestInvoice(MO_SUBSCRIPTION), periodStart: RENEWS, periodEnd: NEXT_END, amountPaid: 4000 })
/** Stripe's notice that the subscription has ended, with its own reason. */
const ended = (reason: 'payment_failed' | 'cancellation_requested' | null): Stripe.Event => {
  const event = subscriptionUpdatedEvent(MO_SUBSCRIPTION, { cancelAt: null, periodEnd: NEXT_END, status: 'canceled' })
  return { ...event, type: 'customer.subscription.deleted', data: { object: { ...event.data.object, cancellation_details: { reason, comment: null, feedback: null } } } } as unknown as Stripe.Event
}

const rows = (kind: string) =>
  db.query<OutboxRow>(`SELECT id, key, kind, order_id, subject_id, recipient, details, attempts, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at FROM email_outbox WHERE kind = $1 ORDER BY created_at, key`, [kind])
const owed = async () => (await db.query<{ line: string }>("SELECT kind || ' -> ' || recipient AS line FROM email_outbox ORDER BY created_at, kind")).map((row) => row.line)
const NEEDED = 'booking_payment_needed -> mo@example.com'
const FAILED = 'membership_payment_failed -> mo@example.com'
const ENDED = 'membership_ended -> mo@example.com'
// W104 (item 1): the renewal's own receipt, once Stripe has taken it.
const RENEWED = 'membership_renewed -> mo@example.com'

const CONFIG: EmailConfig = { sanity: null, site: 'https://paddock.test', linkSecret: 'w103-the-link-signing-secret-for-these-tests-only', clubAddress: 'hello@paddock.test', staffAddress: 'orders@paddock.test' }
const made = async (kind: string, index = 0) => {
  const row = (await rows(kind))[index]
  if (!row) throw new Error(`No ${kind} row`)
  return composeEmail(db, row, CONFIG)
}
async function emailOf(kind: string, index = 0): Promise<ComposedEmail> {
  const answer = await made(kind, index)
  if (answer.kind !== 'email') throw new Error(`${kind} made no email: ${JSON.stringify(answer)}`)
  return answer.email
}
/** The email's lines between its title and its help line, as a mail client that shows no HTML shows them. */
const linesOf = (email: ComposedEmail): string[] =>
  email.text
    .split('\n')
    .map((line) => line.replaceAll(String.fromCodePoint(0xa0), ' ').trim())
    .filter((line) => line !== '')
/** With W103_EMAILS_OUT set, the email as it is sent, for its pictures. */
function keep(name: string, email: ComposedEmail): void {
  const out = process.env.W103_EMAILS_OUT
  if (!out) return
  mkdirSync(out, { recursive: true })
  writeFileSync(path.join(out, `${name}.html`), email.html)
  writeFileSync(path.join(out, `${name}.txt`), `Subject: ${email.subject}\n\n${email.text}`)
}

describe('a renewal fails (WQ315)', () => {
  it('its flagged bookings are in one email, each with its own pay-by time: 72 hours on, or the session’s start when that is sooner; the try has its own email', async () => {
    await run('fails', async (stripe) => {
      const eleventh = await creditBooking('2026-12-11')
      const fifteenth = await creditBooking('2026-12-15', 18)
      const twentieth = await creditBooking('2026-12-20')
      // Before the last day paid for: stays confirmed, and isn't named.
      await creditBooking('2026-12-09')
      at(FAILURE)
      renewalStarts(stripe)
      const notice = failedTry(stripe, 1, '2026-12-11T14:00:00Z')
      expect(await post(notice)).toBe(200)
      expect(await owed()).toEqual([NEEDED, FAILED])
      const [needed] = await rows('booking_payment_needed')
      expect(needed).toMatchObject({ subject_id: ID.membership, details: { toPay: { bookings: [eleventh, fifteenth, twentieth] } } })

      const email = await emailOf('booking_payment_needed')
      keep('booking-payment-needed-three', email)
      expect(email.to).toBe('mo@example.com')
      expect(email.subject).toBe('Your bookings need paying for')
      const lines = linesOf(email)
      expect(lines.filter((line) => line.startsWith('Pay by'))).toEqual(['Pay by 10:00 - Friday 11 December', 'Pay by 14:00 - Sunday 13 December', 'Pay by 14:00 - Sunday 13 December'])
      expect(lines.filter((line) => /60 min/.test(line))).toEqual(['10:00 - Friday 11 December - 60 min', '18:00 - Tuesday 15 December - 60 min', '10:00 - Sunday 20 December - 60 min'])
      expect(email.html).toContain('href="https://paddock.test/account/bookings"')

      const failed = await emailOf('membership_payment_failed')
      keep('membership-payment-failed-first', failed)
      expect(failed.subject).toBe('We couldn’t take your membership payment')
      expect(linesOf(failed)).toEqual(expect.arrayContaining(['That was our first try. We’ll try again on 11 December.']))
      expect(linesOf(failed).some((line) => /we couldn’t take £40 for your .+ membership on 10 December\.$/.test(line))).toBe(true)
      expect(failed.html).toContain('href="https://paddock.test/account/membership"')
    })
  })

  it('one booking flagged: the email speaks of one, and its button opens it', async () => {
    await run('one-booking', async (stripe) => {
      const fifteenth = await creditBooking('2026-12-15')
      at(FAILURE)
      renewalStarts(stripe)
      await post(failedTry(stripe, 1, '2026-12-11T14:00:00Z'))
      const email = await emailOf('booking_payment_needed')
      keep('booking-payment-needed-one', email)
      expect(email.subject).toBe('Your booking needs paying for')
      expect(email.html).toContain(`href="https://paddock.test/account/bookings/${fifteenth}"`)
    })
  })

  it('nothing flagged: only the try’s email', async () => {
    await run('no-bookings', async (stripe) => {
      at(FAILURE)
      renewalStarts(stripe)
      await post(failedTry(stripe, 1, '2026-12-11T14:00:00Z'))
      expect(await owed()).toEqual([FAILED])
    })
  })

  it('the same notice twice, and the same try told again in a notice of its own: nothing more is owed', async () => {
    await run('twice', async (stripe) => {
      await creditBooking('2026-12-15')
      at(FAILURE)
      renewalStarts(stripe)
      const notice = failedTry(stripe, 1, '2026-12-11T14:00:00Z')
      await post(notice)
      await post(notice)
      at('2026-12-10T14:05:00.000Z')
      expect(await post(failedTry(stripe, 1, '2026-12-11T14:00:00Z'))).toBe(200)
      expect(await owed()).toEqual([NEEDED, FAILED])
    })
  })

  it('a booking only a later try flags (held by a change when the first failed): an email of its own, which doesn’t name the ones already told of', async () => {
    await run('flagged-later', async (stripe) => {
      const first = await creditBooking('2026-12-15')
      at(FAILURE)
      renewalStarts(stripe)
      await post(failedTry(stripe, 1, '2026-12-11T14:00:00Z'))
      const second = await creditBooking('2026-12-20')
      at('2026-12-11T14:00:00.000Z')
      await post(failedTry(stripe, 2, '2026-12-13T14:00:00Z'))
      expect((await rows('booking_payment_needed')).map((row) => row.details.toPay?.bookings)).toEqual([[first], [second]])
    })
  })

  it('every later try has its own email, saying which it was and when the next is; the last says so; the bookings’ email is never sent again', async () => {
    await run('tries', async (stripe) => {
      await creditBooking('2026-12-15')
      renewalStarts(stripe)
      const tries: Array<[string, string | null, string]> = [
        ['2026-12-10T14:00:00.000Z', '2026-12-11T14:00:00Z', 'That was our first try. We’ll try again on 11 December.'],
        ['2026-12-11T14:00:00.000Z', '2026-12-13T14:00:00Z', 'That was our second try. We’ll try again on 13 December.'],
        ['2026-12-13T13:00:00.000Z', '2026-12-16T14:00:00Z', 'That was our third try. We’ll try again on 16 December.'],
        ['2026-12-16T14:00:00.000Z', null, 'That was our last try, so your membership is about to end.'],
      ]
      for (const [index, [when, next, words]] of tries.entries()) {
        at(when)
        expect(await post(failedTry(stripe, index + 1, next))).toBe(200)
        const email = await emailOf('membership_payment_failed', index)
        if (next === null) keep('membership-payment-failed-last', email)
        expect(linesOf(email)).toContain(words)
      }
      expect((await owed()).filter((line) => line === NEEDED)).toHaveLength(1)
      expect((await rows('membership_payment_failed')).map((row) => row.details.paymentFailed?.attempt)).toEqual([1, 2, 3, 4])
      // An email still waiting when a later try has failed says nothing that is still so: ended with nothing sent.
      expect(await made('membership_payment_failed', 0)).toEqual({ kind: 'skip', reason: 'later_try' })
    })
  })

  it('names no next try that has come and gone by the time the email is sent', async () => {
    await run('late', async (stripe) => {
      at(FAILURE)
      renewalStarts(stripe)
      await post(failedTry(stripe, 2, '2026-12-11T14:00:00Z'))
      at('2026-12-11T15:00:00.000Z')
      expect(linesOf(await emailOf('membership_payment_failed'))).toContain('That was our second try.')
    })
  })

  it('paid before the next try: the emails still waiting are ended with nothing sent, only the receipt is owed (W104), and next month’s failure is a new one', async () => {
    await run('paid', async (stripe) => {
      const fifteenth = await creditBooking('2026-12-15')
      at(FAILURE)
      renewalStarts(stripe)
      await post(failedTry(stripe, 1, '2026-12-11T14:00:00Z'))
      at('2026-12-10T15:00:00.000Z')
      stripe.setSubscription(MO_SUBSCRIPTION, { status: 'active', periodEnd: NEXT_END })
      expect(await post(paid(stripe))).toBe(200)
      expect((await db.query<{ status: string }>('SELECT status FROM bookings WHERE id = $1', [fifteenth]))[0]?.status).toBe('confirmed')
      expect(await owed()).toEqual([NEEDED, FAILED, RENEWED])
      expect(await made('booking_payment_needed')).toEqual({ kind: 'skip', reason: 'nothing_to_pay' })
      expect(await made('membership_payment_failed')).toEqual({ kind: 'skip', reason: 'no_longer_owed' })

      await creditBooking('2027-01-20')
      at('2027-01-10T14:00:00.000Z')
      const february = Date.UTC(2027, 1, 10) / 1000
      stripe.startRenewal(MO_SUBSCRIPTION, february)
      stripe.setSubscription(MO_SUBSCRIPTION, { status: 'past_due' })
      await post(invoiceEvent('invoice.payment_failed', MO_SUBSCRIPTION, { id: stripe.latestInvoice(MO_SUBSCRIPTION), periodStart: NEXT_END, periodEnd: february, attempt: 1, nextTry: seconds('2027-01-11T14:00:00Z') }))
      expect((await owed()).sort()).toEqual([NEEDED, NEEDED, FAILED, FAILED, RENEWED])
    })
  })

  it('a booking paid for before the email goes isn’t in it', async () => {
    await run('one-paid', async (stripe) => {
      const eleventh = await creditBooking('2026-12-12')
      await creditBooking('2026-12-15')
      at(FAILURE)
      renewalStarts(stripe)
      await post(failedTry(stripe, 1, '2026-12-11T14:00:00Z'))
      await db.query("UPDATE bookings SET status = 'confirmed', payment_due_by = NULL WHERE id = $1", [eleventh])
      const email = await emailOf('booking_payment_needed')
      expect(email.subject).toBe('Your booking needs paying for')
      expect(linesOf(email).filter((line) => /60 min/.test(line))).toEqual(['10:00 - Tuesday 15 December - 60 min'])
    })
  })

  it('the bookings are flagged and their email owed together, or neither; a try’s email that can’t be written makes the notice an error, so Stripe sends it again', async () => {
    await run('rolled-back', async (stripe) => {
      const fifteenth = await creditBooking('2026-12-15')
      const status = async () => (await db.query<{ status: string }>('SELECT status FROM bookings WHERE id = $1', [fifteenth]))[0]?.status
      at(FAILURE)
      renewalStarts(stripe)
      const notice = failedTry(stripe, 1, '2026-12-11T14:00:00Z')
      await whileFailing(db, { table: 'email_outbox', event: 'INSERT', when: "NEW.kind = 'booking_payment_needed'" }, async () => expect(await post(notice)).toBe(500))
      expect(await status()).toBe('confirmed')
      expect(await owed()).toEqual([])
      await whileFailing(db, { table: 'email_outbox', event: 'INSERT', when: "NEW.kind = 'membership_payment_failed'" }, async () => expect(await post(notice)).toBe(500))
      expect(await status()).toBe('payment_needed')
      expect(await owed()).toEqual([NEEDED])
      expect(await post(notice)).toBe(200)
      expect(await owed()).toEqual([NEEDED, FAILED])
    })
  })

  it('a member with no email on their record is owed none, and the notice is still handled', async () => {
    await run('no-email', async (stripe) => {
      const fifteenth = await creditBooking('2026-12-15')
      await db.query("UPDATE customers SET email = ' ' WHERE id = $1", [ID.member])
      at(FAILURE)
      renewalStarts(stripe)
      expect(await post(failedTry(stripe, 1, '2026-12-11T14:00:00Z'))).toBe(200)
      expect(await post(ended('payment_failed'))).toBe(200)
      expect(await owed()).toEqual([])
      expect((await db.query<{ status: string }>('SELECT status FROM bookings WHERE id = $1', [fifteenth]))[0]?.status).toBe('payment_needed')
    })
  })

  it('a failure for a subscription no membership here has, or for a membership that has ended, owes nothing', async () => {
    await run('not-ours', async (stripe) => {
      at(FAILURE)
      renewalStarts(stripe)
      await db.query("UPDATE customer_memberships SET subscription_status = 'cancelled', cancel_effective_date = '2026-12-09' WHERE id = $1", [ID.membership])
      await post(failedTry(stripe, 1, '2026-12-11T14:00:00Z'))
      expect(await owed()).toEqual([])
      expect(await db.transaction((tx) => queueBookingsToPay(tx, 'sub_nobody', { bookings_flagged: 1 }))).toBeNull()
      expect(await oweMembershipPayment(db, { kind: 'failed', subscriptionId: 'sub_nobody', invoice: 'in_x', attempt: 1, amount: '40.00', failedAt: FAILURE, nextTryAt: null })).toBeNull()
    })
  })
})

describe('W104 item 1: a renewal Stripe took', () => {
  const NUMBER = 'PADMEM-0007'
  const taken = (stripe: FakeStripe, more: Partial<Parameters<typeof invoiceEvent>[2]> = {}) =>
    invoiceEvent('invoice.paid', MO_SUBSCRIPTION, { id: stripe.latestInvoice(MO_SUBSCRIPTION), number: NUMBER, periodStart: RENEWS, periodEnd: NEXT_END, amountPaid: 4000, ...more })
  const renews = (stripe: FakeStripe) => {
    at('2026-12-10T01:00:00.000Z')
    stripe.startRenewal(MO_SUBSCRIPTION, NEXT_END)
    stripe.setSubscription(MO_SUBSCRIPTION, { status: 'active', periodEnd: NEXT_END })
  }

  it('its receipt, once for an invoice however often Stripe tells of it: the plan, the amount, the days it paid for and the next payment', async () => {
    await run('renewed', async (stripe) => {
      renews(stripe)
      const notice = taken(stripe)
      expect(await post(notice)).toBe(200)
      expect(await post(notice)).toBe(200)
      at('2026-12-10T02:00:00.000Z')
      expect(await post(taken(stripe))).toBe(200)
      expect(await owed()).toEqual([RENEWED])
      const email = await emailOf('membership_renewed')
      keepEmail('01-membership-renewed', email)
      expect(email.subject).toBe('Your membership has renewed')
      expect(linesOf(email)).toEqual(expect.arrayContaining(['Hi Mo, thank you. We’ve taken £40 for your Core membership.', '10 December 2026 to 10 January 2027', `Receipt number: ${NUMBER}`, '£40 on 10 January 2027']))
      expect(email.html).toContain(`href="https://paddock.test/account/membership/receipts/${NUMBER}"`)
    })
  })

  it('none for the first payment, a payment date change’s invoice, one with nothing to pay, or a member whose row has ended here', async () => {
    for (const [name, more] of [['first', { billingReason: 'subscription_create' }], ['date-change', { billingReason: 'subscription_update' }], ['nothing', { amountPaid: 0 }]] as const) {
      await run(`renewed-not-${name}`, async (stripe) => {
        renews(stripe)
        expect(await post(taken(stripe, more))).toBe(200)
        expect(await owed()).toEqual([])
      })
    }
    await run('renewed-not-ended', async (stripe) => {
      renews(stripe)
      await db.query("UPDATE customer_memberships SET subscription_status = 'cancelled', cancel_effective_date = '2026-12-09' WHERE id = $1", [ID.membership])
      expect(await post(taken(stripe))).toBe(200)
      expect(await owed()).toEqual([])
    })
  })

  it('W142 (WQ524): a £0 plan’s renewal is recorded, with no receipt; a receipt whose next payment is £0 says no next payment', async () => {
    await run('renewed-free-plan', async (stripe) => {
      await db.query('UPDATE membership_plans SET price_monthly = 0 WHERE id = $1', [ID.plan])
      renews(stripe)
      expect(await post(taken(stripe, { amountPaid: 0 }))).toBe(200)
      expect(await db.query('SELECT next_renewal_date::text AS next FROM customer_memberships WHERE id = $1', [ID.membership])).toEqual([{ next: '2027-01-10' }])
      expect(await owed()).toEqual([])
    })
    await run('renewed-next-free', async (stripe) => {
      renews(stripe)
      expect(await post(taken(stripe))).toBe(200)
      await db.query('UPDATE membership_plans SET price_monthly = 0 WHERE id = $1', [ID.plan])
      const lines = linesOf(await emailOf('membership_renewed'))
      expect(lines).toEqual(expect.arrayContaining(['Hi Mo, thank you. We’ve taken £40 for your Core membership.']))
      expect(lines.filter((line) => line === 'Your next payment:' || line.startsWith('£0'))).toEqual([])
    })
  })

  it('none to a closed account, whether it closed before the renewal or before the email went', async () => {
    await run('renewed-closed-before', async (stripe) => {
      await db.query(CLOSE_ACCOUNT_SQL, [ID.member])
      renews(stripe)
      expect(await post(taken(stripe))).toBe(200)
      expect(await owed()).toEqual([])
    })
    await run('renewed-closed-after', async (stripe) => {
      renews(stripe)
      await post(taken(stripe))
      await db.query(CLOSE_ACCOUNT_SQL, [ID.member])
      expect(await made('membership_renewed')).toEqual({ kind: 'skip', reason: 'account_closed' })
    })
  })

  it('the receipt can’t be written: the notice is an error, so Stripe sends it again, and then it is', async () => {
    await run('renewed-fails', async (stripe) => {
      renews(stripe)
      await whileFailing(db, { table: 'email_outbox', event: 'INSERT', when: "NEW.kind = 'membership_renewed'" }, async () => expect(await post(taken(stripe))).toBe(500))
      expect(await owed()).toEqual([])
      expect(await post(taken(stripe))).toBe(200)
      expect(await owed()).toEqual([RENEWED])
    })
  })
})

describe('Stripe ends the membership because no try was paid (WQ315)', () => {
  it('one email, however often it is told: ended, the credits gone, the booking still to be paid for, and Rejoin', async () => {
    await run('ended', async (stripe) => {
      await creditBooking('2026-12-20')
      at('2026-12-16T13:00:00.000Z')
      renewalStarts(stripe)
      await post(failedTry(stripe, 4, null))
      at('2026-12-16T14:00:00.000Z')
      stripe.setSubscription(MO_SUBSCRIPTION, { status: 'canceled' })
      expect(await post(ended('payment_failed'))).toBe(200)
      expect(await post(ended('payment_failed'))).toBe(200)
      expect((await owed()).filter((line) => line === ENDED)).toHaveLength(1)
      const email = await emailOf('membership_ended')
      keep('membership-ended-with-a-booking', email)
      expect(email.subject).toBe('Your membership has ended')
      const lines = linesOf(email)
      expect(lines).toEqual(expect.arrayContaining(['Any credits you had left can no longer be used.', '10:00 - Sunday 20 December - 60 min', 'Pay by 13:00 - Saturday 19 December']))
      expect(email.html).toContain('href="https://paddock.test/account/membership"')
      // The last try's own email, if it hasn't gone, says the membership is about to end: it has, so it isn't sent.
      expect(await made('membership_payment_failed')).toEqual({ kind: 'skip', reason: 'no_longer_owed' })
      // With no booking left to pay for, the email says nothing of one.
      await db.query("UPDATE bookings SET status = 'cancelled' WHERE customer_id = $1", [ID.member])
      const without = await emailOf('membership_ended')
      keep('membership-ended', without)
      expect(linesOf(without).filter((line) => /booking|Pay by/.test(line))).toEqual([])
    })
  })

  it.each([
    ['asked for', 'cancellation_requested'],
    ['with no reason given', null],
  ] as const)('an ending %s owes nothing here', async (name, reason) => {
    await run(`ended-${name}`, async (stripe) => {
      at('2026-12-16T14:00:00.000Z')
      renewalStarts(stripe)
      stripe.setSubscription(MO_SUBSCRIPTION, { status: 'canceled' })
      expect(await post(ended(reason))).toBe(200)
      expect((await db.query<{ status: string }>('SELECT subscription_status AS status FROM customer_memberships WHERE id = $1', [ID.membership]))[0]?.status).toBe('cancelled')
      expect(await owed()).toEqual([])
    })
  })

  it('a membership a cancel gave a last day still to come has not ended here: nothing is owed', async () => {
    await run('last-day-ahead', async (stripe) => {
      at('2026-12-16T14:00:00.000Z')
      await db.query("UPDATE customer_memberships SET cancel_effective_date = '2027-01-09' WHERE id = $1", [ID.membership])
      stripe.setSubscription(MO_SUBSCRIPTION, { status: 'canceled' })
      await post(ended('payment_failed'))
      expect(await owed()).toEqual([])
    })
  })
})

// Brief W105 item 4: the same email from the other ways a membership ends: here, Stripe's notice that it has.
describe('W105 item 4: a membership ended in Stripe for any other reason leaves bookings to pay for', () => {
  const endsInStripe = (stripe: FakeStripe) => {
    at('2026-12-16T14:00:00.000Z')
    stripe.setSubscription(MO_SUBSCRIPTION, { status: 'canceled' })
  }

  it.each([
    ['a manager cancelling it there', 'cancellation_requested'],
    ['no reason given', null],
  ] as const)('%s: one email naming the bookings, saying it has ended and nothing of a payment; told twice, still one', async (name, reason) => {
    await run(`ended-to-pay-${name}`, async (stripe) => {
      const before = await creditBooking('2026-12-15')
      const twentieth = await creditBooking('2026-12-20')
      const later = await creditBooking('2026-12-21', 18)
      endsInStripe(stripe)
      expect(await post(ended(reason))).toBe(200)
      expect(await post(ended(reason))).toBe(200)
      expect(await owed()).toEqual([NEEDED])
      const [row] = await rows('booking_payment_needed')
      expect(row).toMatchObject({ subject_id: ID.membership, details: { toPay: { bookings: [twentieth, later], because: 'ended' } } })
      expect(row?.details.toPay?.bookings).not.toContain(before)
      const email = await emailOf('booking_payment_needed')
      keep('w105-ended-two-bookings', email)
      expect(email.subject).toBe('Your bookings need paying for')
      expect(linesOf(email)).toContain('Hi Mo, your Core membership has ended, so these 2 bookings, made with its credits, now need paying for.')
      expect(email.text).not.toMatch(/couldn’t take|membership payment/)
      await db.query("UPDATE bookings SET status = 'cancelled' WHERE id = $1", [later])
      const one = await emailOf('booking_payment_needed')
      keep('w105-ended-one-booking', one)
      expect(linesOf(one)).toContain('Hi Mo, your Core membership has ended, so this booking, made with its credits, now needs paying for.')
    })
  })

  it('Stripe ends it early while its last day here is still to come: the email gives that day', async () => {
    await run('ended-to-pay-last-day-ahead', async (stripe) => {
      const covered = await creditBooking('2027-01-05')
      const after = await creditBooking('2027-01-12')
      await db.query("UPDATE customer_memberships SET cancel_effective_date = '2027-01-09' WHERE id = $1", [ID.membership])
      endsInStripe(stripe)
      await post(ended('cancellation_requested'))
      expect((await rows('booking_payment_needed')).map((row) => row.details.toPay?.bookings)).toEqual([[after]])
      expect(covered).not.toBe(after)
      const email = await emailOf('booking_payment_needed')
      keep('w105-ends-on-a-day', email)
      expect(linesOf(email)).toContain('Hi Mo, your Core membership ends on 9 January 2027, so this booking, made with its credits, now needs paying for.')
    })
  })

  it('ended for want of payment: its own email lists every booking to pay for, so it is the only one; but with the last day still to come that one isn’t owed, and this is', async () => {
    await run('ended-unpaid-one-email', async (stripe) => {
      await creditBooking('2026-12-20')
      endsInStripe(stripe)
      await post(ended('payment_failed'))
      expect(await owed()).toEqual([ENDED])
      expect(linesOf(await emailOf('membership_ended'))).toContain('10:00 - Sunday 20 December - 60 min')
    })
    await run('ended-unpaid-last-day-ahead', async (stripe) => {
      await creditBooking('2027-01-12')
      await db.query("UPDATE customer_memberships SET cancel_effective_date = '2027-01-09' WHERE id = $1", [ID.membership])
      endsInStripe(stripe)
      await post(ended('payment_failed'))
      expect(await owed()).toEqual([NEEDED])
    })
  })

  it('the email can’t be written: the membership isn’t ended either, and Stripe’s next notice does both', async () => {
    await run('ended-to-pay-rolled-back', async (stripe) => {
      const twentieth = await creditBooking('2026-12-20')
      const status = async () => (await db.query<{ status: string }>('SELECT status FROM bookings WHERE id = $1', [twentieth]))[0]?.status
      endsInStripe(stripe)
      const notice = ended('cancellation_requested')
      await whileFailing(db, { table: 'email_outbox', event: 'INSERT', when: "NEW.kind = 'booking_payment_needed'" }, async () => expect(await post(notice)).toBe(500))
      expect(await status()).toBe('confirmed')
      expect(await post(notice)).toBe(200)
      expect(await status()).toBe('payment_needed')
      expect(await owed()).toEqual([NEEDED])
    })
  })
})
