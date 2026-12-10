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
 * rule tests' own presses, testing/close-account.ts). What follows is what happens live: the emails owed are sent, the
 * 5-minute schedule's step finishes the account (customer/closed-accounts.ts), and Stripe takes the last payment and tells
 * the webhook.
 *
 * The live ORDER_SWITCH (worker.ts, LIVE_KINDS_ON) has no `customer_close`, so each press has that kind beside it. The
 * helper, the routes and the rules are loaded when a scenario first presses them, and the seeds made when one runs, never
 * while this file loads: worker.ts loads it, and the helper loads worker.ts.
 */

type Who = 'sam' | 'mo'
const helper = () => import('../close-account')

/**
 * `readClose`, `askForCloseCode`, `closeAccount`, `askForMyData` and `makeAccount`: the page's calls. `owedEmailsGo`: every
 * email owed, sent. `closedAccountsStep`: the schedule's. `lastPaymentTaken`: Mo's renewal, paid, and Stripe's notice of it.
 */
export const CLOSING_ACTIONS: ReadonlySet<string> = new Set(['readClose', 'askForCloseCode', 'closeAccount', 'askForMyData', 'makeAccount', 'owedEmailsGo', 'closedAccountsStep', 'lastPaymentTaken'])

/** The page's call: the answer's data, or the refusal as it was sent. `switchedOff`: without the kind. */
async function onTheWebsite(action: string, params: unknown): Promise<unknown> {
  const { as, body, switchedOff } = params as { as: Who; body?: unknown; switchedOff?: boolean }
  const { askForCode, call, MO, NOBODY, pressClose, readQuote, SAM } = await helper()
  const press = { as: as === 'sam' ? SAM : MO }
  const live = pressSwitch.live
  if (!switchedOff) pressSwitch.live = `${live ?? ''},customer_close`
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

/** Mo's renewal taken, and Stripe's `invoice.paid` for it. */
async function renewalTaken(stripe: FakeStripe): Promise<unknown> {
  const { invoiceEvent } = await import('../webhook')
  const paidUpTo = () => stripe.subscriptionSettings(MO_SUBSCRIPTION)?.periodEnd ?? 0
  const periodStart = paidUpTo()
  const invoice = stripe.startRenewal(MO_SUBSCRIPTION)
  return postToTheWebhook({ ...invoiceEvent('invoice.paid', MO_SUBSCRIPTION, { id: invoice, periodStart, periodEnd: paidUpTo(), amountPaid: 4000 }), id: 'evt_w92o_last_payment' })
}

/** How the all-Worker side (worker.ts) presses each of them. */
export async function closingPress(db: Db, stripe: FakeStripe, action: string, params: unknown): Promise<unknown> {
  if (action === 'owedEmailsGo') return sendWhatIsOwed(db)
  if (action === 'lastPaymentTaken') return renewalTaken(stripe)
  if (action === 'closedAccountsStep') return (await import('@/server/rules/customer/closed-accounts')).finishClosedAccounts(db, stripe, { requestId: crypto.randomUUID() })
  return onTheWebsite(action, params)
}

// --- The scenarios

const seeded =
  (more?: (db: Db, stripe: FakeStripe) => Promise<unknown>): Scenario['seed'] =>
  async (db, stripe) =>
    (await helper()).closeSeed(more && (async (...seededWith) => void (await more(...seededWith))))(db, stripe)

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
    // Mo's membership, past its minimum term: it ends with the month paid for, so nothing is left to take and the saved card
    // goes at once. Pressed again (a second tab): nobody's account. Once the closing email has gone, the name goes too.
    name: 'w92o-close-a-membership-with-nothing-left-to-pay',
    seed: seeded(async (_db, stripe) => stripe.addCard('pm_member', { last4: '4444', brand: 'visa' }, 'cus_member')),
    async run(context) {
      const { call } = context
      const body = await closes(context, 'mo')
      await call('closeAccount', { as: 'mo', body })
      await call('closedAccountsStep', {})
      await call('owedEmailsGo', {})
      await call('closedAccountsStep', {})
      await call('closedAccountsStep', {})
    },
  },
  {
    // In the minimum term: £40 still to take on 20 November. The name, email and saved card stay for it; Stripe takes it and
    // says so; then they go, and the membership runs on to 19 December.
    name: 'w92o-close-in-the-minimum-term-then-the-last-payment',
    seed: seeded(async (db, stripe) => {
      await (await helper()).inMinimumTerm(db, stripe)
      stripe.addCard('pm_member', { last4: '4444', brand: 'visa' }, 'cus_member')
    }),
    async run(context) {
      const { call } = context
      await closes(context, 'mo')
      await call('owedEmailsGo', {})
      await call('closedAccountsStep', {})
      vi.setSystemTime(new Date('2026-11-20T10:00:00Z'))
      await call('lastPaymentTaken', {})
      await call('closedAccountsStep', {})
    },
  },
  {
    // No membership, and a pass with 3 sessions left: they are said to be lost, and the pass stays as it was.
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
    seed: seeded(),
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
    seed: seeded(),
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
    seed: seeded(),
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
    seed: seeded(),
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
    // Stripe doesn't take the membership's end: the account is closed all the same, the 5-minute check sends it again, and
    // only then does the name go.
    name: 'w92o-close-the-end-not-taken-by-stripe-the-check-sends-it-again',
    seed: seeded(),
    async run(context) {
      const { call, stripe } = context
      const { fakeStripeErrors } = await import('@/server/stripe/fake')
      const body = await aboutToClose(context, 'mo')
      stripe.failNext('subscriptions.update', { kind: 'error', error: fakeStripeErrors.server() })
      await call('closeAccount', { as: 'mo', body })
      await call('owedEmailsGo', {})
      await call('closedAccountsStep', {})
      minutesLater(20)
      await call('fiveMinuteCheck', {})
      await call('closedAccountsStep', {})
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
      await call('closeAccount', { ...off, body: { code: '123456', confirmed: { memberships: [], passes: [] } } })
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
