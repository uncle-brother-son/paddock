import { vi } from 'vitest'
import type { AccountCloseInput, AccountCloseQuote } from '@/contracts'
import type { Db } from '@/server/db'
import type { FakeStripe } from '@/server/stripe/fake'
import { ID, mo, MO_SUBSCRIPTION, paidSeat, sam } from '../replay/scenarios'
import { pressSwitch } from './booking-presses'
import type { Scenario, ScenarioContext } from './run'
import { minutesLater, postToTheWebhook } from './website-flow-presses'

/*
 * W92o: a customer closes their account, or asks for a copy of their data, pressed as the website presses it: the page's
 * read, the code, then the close with the figures that read answered sent back, each through its own route, signed in (the
 * rule tests' own presses, testing/close-account.ts). What follows is what happens live: the emails owed are sent, and the
 * 5-minute schedule's step finishes the account (customer/closed-accounts.ts).
 *
 * W92o2: Mo's membership is in the way until it has ended (WQ253), so most of these start with it over; and nothing is
 * closed, and no copy sent, for seven days after a change of email (WQ254).
 *
 * The live ORDER_SWITCH (worker.ts, LIVE_KINDS_ON) has no `customer_close`, so each press has that kind beside it. The
 * helper, the routes and the rules are loaded when a scenario first presses them, and the seeds made when one runs, never
 * while this file loads: worker.ts loads it, and the helper loads worker.ts.
 */

type Who = 'sam' | 'mo'
const helper = () => import('../close-account')

/**
 * `readClose`, `askForCloseCode`, `closeAccount`, `askForMyData` and `makeAccount`: the page's calls. `signsIn`: a sign-in, as
 * the popup finishes one, with the address Supabase now has for the login. `owedEmailsGo`: every email owed, sent.
 * `closedAccountsStep`: the schedule's. `membershipEnds`: Stripe ends Mo's subscription, and its notice comes.
 */
export const CLOSING_ACTIONS: ReadonlySet<string> = new Set(['readClose', 'askForCloseCode', 'closeAccount', 'askForMyData', 'makeAccount', 'signsIn', 'owedEmailsGo', 'closedAccountsStep', 'membershipEnds'])

/** The page's call: the answer's data, or the refusal as it was sent. `switchedOff`: without the kind. `email`: a sign-in's address. */
async function onTheWebsite(action: string, params: unknown): Promise<unknown> {
  const { as, body, switchedOff, email } = params as { as: Who; body?: unknown; switchedOff?: boolean; email?: string }
  const { askForCode, call, MO, NOBODY, pressClose, readQuote, SAM } = await helper()
  const press = { as: as === 'sam' ? SAM : MO }
  const live = pressSwitch.live
  // A sign-in puts a record's address right only while `customer_email` is on (W92j).
  if (!switchedOff) pressSwitch.live = `${live ?? ''},customer_close${action === 'signsIn' ? ',customer_email' : ''}`
  try {
    const { body: answer } =
      action === 'readClose'
        ? await readQuote(press)
        : action === 'askForCloseCode'
          ? await askForCode(press)
          : action === 'closeAccount'
            ? await pressClose(body as AccountCloseInput, press)
            : action === 'askForMyData'
              ? await call((await import('@/app/api/v1/customer/export/route')).POST, 'POST', 'export', {}, { ...press, key: crypto.randomUUID() })
              : action === 'signsIn'
                ? await call((await import('@/app/api/v1/customer/sign-in/link/route')).POST, 'POST', 'sign-in/link', {}, { as: `${press.as}|${email}` })
                : // A new sign-in, with the address the closed account had.
                  await call((await import('@/app/api/v1/customer/sign-in/create/route')).POST, 'POST', 'sign-in/create', body, { as: `${NOBODY}|mo@example.com` })
    return answer.ok ? answer.data : { refused: answer.error }
  } finally {
    pressSwitch.live = live
  }
}

/** Every email owed, made and handed to a sender that sends nothing: who each was to, what it was called and what went with it. */
async function sendWhatIsOwed(db: Db): Promise<unknown> {
  const { EMAIL_CONFIG } = await helper()
  const { drainOutbox } = await import('@/server/rules/email/drain')
  const sent: unknown[] = []
  const sender: Parameters<typeof drainOutbox>[1] = {
    async send({ to, subject, attachments }) {
      sent.push({ to, subject, attachments: attachments.map(({ filename }) => filename) })
      return { outcome: 'sent', id: `resend_w92o_${sent.length}` }
    },
  }
  return { ...(await drainOutbox(db, sender, { ...EMAIL_CONFIG, from: 'The Paddock <test@paddock.test>' }, { filter: { all: true }, limit: 20 })), emails: sent }
}

/** Stripe ends Mo's subscription, at the renewal it was cancelled at, and tells the webhook. */
async function membershipEnds(stripe: FakeStripe): Promise<unknown> {
  stripe.setSubscription(MO_SUBSCRIPTION, { status: 'canceled' })
  return postToTheWebhook({ id: 'evt_w92o_membership_ended', object: 'event', type: 'customer.subscription.deleted', livemode: false, data: { object: { id: MO_SUBSCRIPTION, object: 'subscription' } } })
}

/** How the all-Worker side (worker.ts) presses each of them. */
export async function closingPress(db: Db, stripe: FakeStripe, action: string, params: unknown): Promise<unknown> {
  if (action === 'owedEmailsGo') return sendWhatIsOwed(db)
  if (action === 'membershipEnds') return membershipEnds(stripe)
  if (action === 'closedAccountsStep') return (await import('@/server/rules/customer/closed-accounts')).finishClosedAccounts(db, stripe, { requestId: crypto.randomUUID() })
  return onTheWebsite(action, params)
}

// --- The scenarios

type More = (db: Db, stripe: FakeStripe) => Promise<unknown>
/** The replay's seed, Sam and Mo signed in and Mo's membership live, then `more`. */
const seeded =
  (more?: More): Scenario['seed'] =>
  async (db, stripe) =>
    (await helper()).closeSeed(more && (async (...seededWith) => void (await more(...seededWith))))(db, stripe)
/** The same with Mo's membership over, so nothing of Mo's is in a close's way. */
const over = (more?: More): Scenario['seed'] =>
  seeded(async (db, stripe) => {
    await (await helper()).membershipOver(db, stripe)
    await more?.(db, stripe)
  })

/** The page read and the code asked for: what the customer then sends, the six digits read out of the code's email. */
async function aboutToClose({ call, db }: ScenarioContext, as: Who): Promise<AccountCloseInput> {
  const { confirmedOf, digitsSent } = await helper()
  const quote = (await call('readClose', { as })) as AccountCloseQuote
  await call('askForCloseCode', { as })
  return { code: await digitsSent(db), confirmed: confirmedOf(quote) }
}
const closes = async (context: ScenarioContext, as: Who): Promise<AccountCloseInput> => {
  const body = await aboutToClose(context, as)
  await context.call('closeAccount', { as, body })
  return body
}
/** An order staff make; one refused is the scenario's own mistake. */
async function atTheDesk({ call }: ScenarioContext, order: Record<string, unknown>): Promise<{ bookingId: string }> {
  const placed = (await call('createOrder', order)) as { orderId?: string; bookingId: string }
  if (!placed.orderId) throw new Error(`The desk's order was refused: ${JSON.stringify(placed)}`)
  return placed
}
const samsCreditUsed = (db: Db) => db.query('UPDATE customers SET store_credit_balance = 0 WHERE id = $1', [ID.customer])

export const W92O_SCENARIOS: readonly Scenario[] = [
  {
    // WQ253: a membership is in the way until it has ended. Renewing, it is cancelled first (here at the desk); then the page
    // gives the day it ends; then Stripe ends it and says so, and the account is closed, its saved card with it. Pressed again
    // (a second tab): nobody's account. Once the closing email has gone, the name goes too.
    name: 'w92o-close-only-once-the-membership-has-ended',
    seed: seeded(async (_db, stripe) => stripe.addCard('pm_member', { last4: '4444', brand: 'visa' }, 'cus_member')),
    async run(context) {
      const { call } = context
      await call('readClose', { as: 'mo' })
      await call('askForCloseCode', { as: 'mo' })
      await call('setMembershipCancellation', { membershipId: ID.membership, cancel: true })
      await call('readClose', { as: 'mo' })
      await call('askForCloseCode', { as: 'mo' })
      vi.setSystemTime(new Date('2026-12-10T10:00:00Z'))
      await call('membershipEnds', {})
      const body = await closes(context, 'mo')
      await call('closeAccount', { as: 'mo', body })
      await call('closedAccountsStep', {})
      await call('owedEmailsGo', {})
      await call('closedAccountsStep', {})
      await call('closedAccountsStep', {})
    },
  },
  {
    // WQ253: its last day has gone by and Stripe still has it (the end never reached Stripe), so Stripe could go on taking
    // money: in the way, with "Please contact us first", and the 5-minute check lists it for staff. They end it in Stripe, the
    // notice is lost, and the check sees that it has ended: the account is closed.
    name: 'w92o-close-a-membership-stripe-has-not-ended',
    seed: seeded(async (db, stripe) => (await helper()).membershipEnding('2026-11-08')(db, stripe)),
    async run(context) {
      const { call, stripe } = context
      await call('readClose', { as: 'mo' })
      await call('askForCloseCode', { as: 'mo' })
      await call('fiveMinuteCheck', {})
      stripe.setSubscription(MO_SUBSCRIPTION, { status: 'canceled' })
      minutesLater(5)
      await call('fiveMinuteCheck', {})
      await closes(context, 'mo')
      await call('owedEmailsGo', {})
      await call('closedAccountsStep', {})
    },
  },
  {
    // WQ254: Mo's address was changed at Supabase and the Worker never told, so the next sign-in puts the record right (L-A16):
    // from then nothing is closed and no copy goes for seven days. On the seventh day both do, to the new address.
    name: 'w92o-close-seven-days-after-a-change-of-email',
    seed: over(),
    async run(context) {
      const { call } = context
      await call('signsIn', { as: 'mo', email: 'mo.new@example.com' })
      await call('readClose', { as: 'mo' })
      await call('askForCloseCode', { as: 'mo' })
      await call('askForMyData', { as: 'mo' })
      vi.setSystemTime(new Date('2026-11-17T00:00:00Z'))
      await call('askForMyData', { as: 'mo' })
      await closes(context, 'mo')
      await call('owedEmailsGo', {})
      await call('closedAccountsStep', {})
    },
  },
  {
    // A pass with 3 sessions left: they are said to be lost, and the pass stays as it was.
    name: 'w92o-close-with-a-pass',
    seed: seeded(samsCreditUsed),
    async run(context) {
      await closes(context, 'sam')
      await context.call('owedEmailsGo', {})
      await context.call('closedAccountsStep', {})
    },
  },
  {
    // The address is free as soon as the account is closed: a new account with it, with nothing of the old one's.
    name: 'w92o-close-then-a-new-account-with-the-same-email',
    seed: over(),
    async run(context) {
      await closes(context, 'mo')
      await context.call('makeAccount', { as: 'mo', body: { firstName: 'Mo', lastName: 'Again' } })
      await context.call('owedEmailsGo', {})
      await context.call('closedAccountsStep', {})
    },
  },
  {
    // £30 of store credit, a booking, an event place and an order to collect: the list, and no code while there is one.
    name: 'w92o-close-everything-to-sort-out-first',
    seed: seeded(),
    async run(context) {
      const { call } = context
      const cash = (amount: number) => ({ method: 'cash', confirmedCashAmount: amount })
      await atTheDesk(context, { customerId: ID.customer, booking: paidSeat([sam]), payment: cash(20) })
      await atTheDesk(context, { customerId: ID.customer, event: { eventId: ID.event, accountHolderAttending: true, guestsOver18Confirmed: true, attendees: [{ ...sam, isAccountHolder: true }] }, payment: cash(40) })
      await atTheDesk(context, { customerId: ID.customer, products: [{ productVariantId: ID.variant, quantity: 2, unitPrice: 12, systemUnitPrice: 12 }], payment: cash(24) })
      await call('readClose', { as: 'sam' })
      await call('askForCloseCode', { as: 'sam' })
    },
  },
  {
    // A booking made at the desk while the page was open: refused, with nothing closed. Cancelled there and refunded: the
    // same code still closes the account.
    name: 'w92o-close-a-booking-made-at-the-desk-meanwhile',
    seed: over(),
    async run(context) {
      const { call } = context
      const body = await aboutToClose(context, 'mo')
      const { bookingId } = await atTheDesk(context, { customerId: ID.member, booking: paidSeat([mo]), payment: { method: 'card' } })
      await call('closeAccount', { as: 'mo', body })
      await call('refundBooking', { bookingId, refundMethod: 'card' })
      await call('closeAccount', { as: 'mo', body })
    },
  },
  {
    // A pass bought at the desk while the page was open, which closing would lose: the new figures, confirmed again.
    name: 'w92o-close-a-pass-bought-meanwhile-confirmed-again',
    seed: over(),
    async run(context) {
      const { call } = context
      const { confirmedOf } = await helper()
      const body = await aboutToClose(context, 'mo')
      await atTheDesk(context, { customerId: ID.member, sessionPassTypeId: ID.passType, payment: { method: 'card' } })
      await call('closeAccount', { as: 'mo', body })
      await call('closeAccount', { as: 'mo', body: { ...body, confirmed: confirmedOf((await call('readClose', { as: 'mo' })) as AccountCloseQuote) } })
    },
  },
  {
    // Five wrong guesses, and the right one is no use after them; the next code is.
    name: 'w92o-close-five-wrong-codes-then-a-new-one',
    seed: over(),
    async run(context) {
      const { call, db } = context
      const { digitsSent } = await helper()
      const body = await aboutToClose(context, 'mo')
      for (let guess = 1; guess <= 5; guess += 1) await call('closeAccount', { as: 'mo', body: { ...body, code: String((Number(body.code) + guess) % 1_000_000).padStart(6, '0') } })
      await call('closeAccount', { as: 'mo', body })
      await call('askForCloseCode', { as: 'mo' })
      minutesLater(1)
      await call('askForCloseCode', { as: 'mo' })
      await call('closeAccount', { as: 'mo', body: { ...body, code: await digitsSent(db) } })
    },
  },
  {
    // `customer_close` off: each of the page's calls refused before anything is read or a key is kept.
    name: 'w92o-close-switched-off',
    seed: seeded(),
    async run({ call }) {
      const off = { as: 'mo', switchedOff: true }
      await call('readClose', off)
      await call('askForCloseCode', off)
      await call('closeAccount', { ...off, body: { code: '123456', confirmed: { passes: [] } } })
      await call('askForMyData', off)
    },
  },
  {
    // A copy of their data, emailed with its two files; a second inside the hour refused, and one after it sent.
    name: 'w92o-a-copy-of-their-data',
    seed: seeded(),
    async run({ call }) {
      await call('askForMyData', { as: 'mo' })
      await call('owedEmailsGo', {})
      minutesLater(30)
      await call('askForMyData', { as: 'mo' })
      minutesLater(31)
      await call('askForMyData', { as: 'mo' })
      await call('owedEmailsGo', {})
    },
  },
]
