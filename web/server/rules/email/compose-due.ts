// Brief W104: the customer's emails that due-emails.ts (and, for a renewal's receipt, payment-emails.ts) puts in the outbox,
// made as they are sent, from the database as it is then. Each uses the generic email (lib/email/generic-email.tsx), with
// its greeting, its one button and its help line. The words are drafts: Wayne and the club amend them (none is drawn).
//
// Every one is ended with nothing sent when it is no longer so: the account closed, the membership ended, the date moved,
// the pass or the gift card spent, voided or extended. A member's price still on its way to Stripe waits (`wait`).
// A guest's waiver reminder is compose.ts's (`guestWaiverReminder`), beside the reminder it is made like; the club's own
// emails are compose-club.ts's.
import 'server-only'
import { createElement } from 'react'
import type { OrderView } from '@/contracts'
import type { Queryable } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { ORDER_TOKEN_DAYS, signLinkToken } from '@/server/http/link-token'
import { openSteps } from '@/server/rules/memberships/left'
import { readOrderView } from '@/server/rules/orders/order-view'
import { londonIso } from '@/server/rules/shop/events'
import { MONTHS, yearDayLine } from '@/lib/dates'
import { GenericEmail, type GenericEmailProps } from '@/lib/email/generic-email'
import { CLUB_ADDRESS, SHARED_WORDS } from '@/lib/email/parts'
import { pounds } from '@/lib/shop/money'
import { cardWords, greeting, linkMissing, momentLine, rendered, sessionName, someMoney, type Composed, type EmailConfig } from './compose-parts'
import { ALL_POSTED_SQL, PAYMENTS_TO_COME_SQL } from './due-emails'
import type { OutboxRow } from './outbox'

/** Drafts for Wayne, every one. */
export const DUE_WORDS = {
  renewed: {
    subject: 'Your membership has renewed',
    intro: (name: string, amount: string, plan: string) => `Hi ${name}, thank you. We’ve taken ${amount} for your ${plan} membership.`,
    yourPayment: 'Your payment:',
    period: (from: string, until: string) => `${from} to ${until}`,
    receiptNumber: (number: string) => `Receipt number: ${number}`,
    nextPayment: 'Your next payment:',
    receipt: 'View your receipt',
    membership: 'View your membership',
  },
  renewalSoon: {
    subject: (day: string) => `Your membership renews on ${day}`,
    title: 'Your membership renews soon',
    intro: (name: string, plan: string, day: string) => `Hi ${name}, your yearly ${plan} membership renews on ${day}.`,
    whatWeWillTake: 'What we’ll take:',
    paymentOn: (amount: string, day: string) => `${amount} on ${day}`,
    from: (card: string) => `From ${card}`,
    fromSaved: 'From the card saved in your account',
    toChange: 'If you want to change anything:',
    howTo: 'You can update your card, or cancel before that day, in your account. If you’re happy for it to renew, there’s nothing to do.',
    button: 'Manage your membership',
  },
  cardExpiring: {
    subject: 'Your saved card is about to expire',
    intro: (name: string, card: string, month: string) => `Hi ${name}, the card we take your membership payments from (${card}) expires at the end of ${month}.`,
    whatToDo: 'What to do:',
    update: 'Add your new card in your account, so your next payment goes through.',
    button: 'Update card',
  },
  paymentDate: {
    subject: 'Your payment date has changed',
    intro: (name: string, plan: string, day: string) => `Hi ${name}, we’ve changed the payment date for your ${plan} membership. Your next payment is now on ${day}.`,
    whatChanged: 'What’s changed:',
    was: (day: string) => `It was due on ${day}.`,
    charged: (amount: string) => `We’ve taken ${amount} for the extra days until then.`,
    notCharged: 'There was nothing to pay for the change.',
    after: 'After that, your payments carry on every month from the new date.',
    button: 'View your membership',
  },
  priceChange: {
    subject: 'The price of your membership is changing',
    intro: (name: string, plan: string, from: string | null, to: string) => `Hi ${name}, the price of your ${plan} membership is changing${from ? ` from ${from}` : ''} to ${to}.`,
    each: { monthly: (amount: string) => `${amount} a month`, yearly: (amount: string) => `${amount} a year` },
    whenItStarts: 'When it starts:',
    startsOn: (day: string) => `You’ll pay the new price from your next payment, on ${day}.`,
    startsNext: 'You’ll pay the new price from your next payment.',
    nothingToDo: 'You don’t need to do anything. You can see or cancel your membership in your account at any time.',
    button: 'View your membership',
  },
  herd: {
    subject: 'Welcome to the Herd',
    intro: (name: string, plan: string) => `Hi ${name}, your ${plan} membership has joined the Herd.`,
    whatThisMeans: 'What this means:',
    addOns: (count: number) => `Your add-on credits are ready to use: ${count} a month. You can spend them in your next booking.`,
    events: 'You get the Herd price on our events.',
    button: 'Book a session',
  },
  refund: {
    subject: 'Your refund from The Paddock',
    title: 'We’ve refunded you',
    bookingIntro: (name: string) => `Hi ${name}, we’ve made a refund on your booking at the Paddock.`,
    orderIntro: (name: string, orderNumber: string) => `Hi ${name}, we’ve made a refund on your order ${orderNumber}.`,
    whatComesBack: 'What you get back:',
    toCard: (amount: string, card: string | null) => `${amount} back to your card${card ? ` (${card})` : ''}`,
    toStoreCredit: (amount: string) => `${amount} added to your store credit`,
    howLong: 'How long it takes:',
    banks: 'Card refunds usually take 5 to 10 working days to show in your account. It depends on your bank.',
    viewBooking: 'View your booking',
    viewOrder: 'View your order',
  },
  storeCredit: {
    subject: 'We’ve added store credit to your account',
    intro: (name: string, amount: string) => `Hi ${name}, we’ve added ${amount} to your store credit at the Paddock.`,
    yourStoreCredit: 'Your store credit:',
    balance: (amount: string) => `You now have ${amount}.`,
    note: 'Store credit never expires and can be used on anything at checkout.',
    button: 'View your store credit',
  },
  ready: {
    subject: (orderNumber: string) => `Your order is ready to collect: ${orderNumber}`,
    title: 'Your order is ready to collect',
    intro: (name: string, orderNumber: string) => `Hi ${name}, your order ${orderNumber} is ready for you at the Paddock.`,
    toCollect: 'To collect:',
    bring: 'Show this email at the desk and we’ll hand it over.',
    button: 'View your order',
  },
  posted: {
    subject: (orderNumber: string) => `Your order is on its way: ${orderNumber}`,
    title: 'Your order is on its way',
    intro: (name: string, orderNumber: string) => `Hi ${name}, your order ${orderNumber} is in the post.`,
    inTheParcel: 'What we’ve sent:',
    goingTo: 'Going to:',
    button: 'View your order',
  },
  giftCardLine: (amount: string) => `Gift card ${amount}`,
  passExpiring: {
    subject: 'Your pass expires soon',
    intro: (name: string, pass: string, left: number, day: string) => `Hi ${name}, you have ${left === 1 ? '1 session' : `${left} sessions`} left on your ${pass}. Use ${left === 1 ? 'it' : 'them'} by ${day}.`,
    goodToKnow: 'Good to know:',
    after: (left: number) => `After that day the pass ends, and ${left === 1 ? 'a session that hasn’t' : 'any sessions that haven’t'} been used can’t be booked.`,
    button: 'Book a session',
  },
  passUsedUp: {
    subject: 'You’ve used up your pass',
    intro: (name: string, pass: string) => `Hi ${name}, you’ve now used the last session on your ${pass}. Thank you for coming to the Paddock.`,
    another: 'If you’d like to keep coming, you can buy another pass whenever you like.',
    button: 'Buy another pass',
  },
  giftCard: {
    expiringSubject: 'Your gift card expires soon',
    expiringIntro: (name: string, balance: string, day: string) => `Hi ${name}, your gift card for The Paddock still has ${balance} on it. Use it by ${day}.`,
    extendedSubject: 'Your gift card now lasts longer',
    extendedIntro: (name: string, day: string) => `Hi ${name}, we’ve extended your gift card for The Paddock. You can now use it until ${day}.`,
    reactivatedSubject: 'Your gift card is working again',
    reactivatedIntro: (name: string, day: string) => `Hi ${name}, we’ve turned your gift card for The Paddock back on. You can use it until ${day}.`,
    yourGiftCard: 'Your gift card:',
    endingIn: (last: string) => `Code ending ${last}`,
    balance: (amount: string) => `Balance: ${amount}`,
    useBy: (day: string) => `Use by: ${day}`,
    howToUse: 'Enter the code at checkout on our website, or show it at the desk. It’s on your gift card, or in the email it came in.',
    button: 'Book a session',
  },
} as const

const skip = (reason: string): Composed => ({ kind: 'skip', reason })

const made = async (to: string, subject: string, props: GenericEmailProps): Promise<Composed> => ({
  kind: 'email',
  email: { to, subject, ...(await rendered(createElement(GenericEmail, props))), attachments: [] },
})

const TODAY = "(now() AT TIME ZONE 'Europe/London')::date"

// --- Memberships

/**
 * A membership as it stands, with its plan's price for how it is paid, and its member's saved card. `to_renew`: a payment
 * is still to come, after today; `ends_first`: it ends before that payment.
 */
const MEMBER_SQL = `
SELECT mp.name, c.first_name, (c.closed_at IS NOT NULL) AS closed, m.subscription_status, m.billing_frequency, m.is_herd,
       m.next_renewal_date::text AS next_renewal_date, (m.next_renewal_date > ${TODAY}) AS renewal_ahead,
       COALESCE(m.cancel_effective_date < m.next_renewal_date, false) AS ends_first,
       (CASE WHEN m.billing_frequency = 'yearly' THEN mp.price_yearly ELSE mp.price_monthly END)::numeric(10,2)::text AS price,
       COALESCE(mp.addons_included, 0) AS addons_included, c.saved_card_brand, c.saved_card_last4
  FROM customer_memberships m
  JOIN membership_plans mp ON mp.id = m.plan_id
  JOIN customers c ON c.id = m.customer_id
 WHERE m.id = $1::uuid`

interface MemberRow {
  name: string
  first_name: string | null
  closed: boolean
  subscription_status: string | null
  billing_frequency: string | null
  is_herd: boolean | null
  next_renewal_date: string | null
  renewal_ahead: boolean | null
  ends_first: boolean
  price: string | null
  addons_included: number
  saved_card_brand: string | null
  saved_card_last4: string | null
}

/** The membership a row is about, or why there is nothing to send. */
async function memberOf(db: Queryable, row: OutboxRow): Promise<{ m: MemberRow; to: string } | Composed> {
  if (!row.subject_id || !row.recipient) return skip('no_row')
  const [m] = await db.query<MemberRow>(MEMBER_SQL, [row.subject_id])
  if (!m) return skip('membership_gone')
  if (m.closed) return skip('account_closed')
  return { m, to: row.recipient }
}

const PRICE_WITH_STRIPE: Composed = { kind: 'wait', why: 'The membership’s new price is still with Stripe: the email waits until Stripe has answered.' }
const priceWithStripe = async (db: Queryable, membershipId: string | null): Promise<boolean> => (await openSteps(db)).some((step) => step.membershipId === membershipId && step.kind === 'price')

/** Item 1: a renewal Stripe took, with its receipt. The payment happened, so it is told of whatever has changed since. */
async function membershipRenewed(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  const found = await memberOf(db, row)
  const facts = row.details.renewed
  if (!('m' in found)) return found
  if (!facts) return skip('no_row')
  const { m, to } = found
  const words = DUE_WORDS.renewed
  const intro = words.intro(greeting(m.first_name), pounds(facts.amount), m.name)
  // The next payment only while there is one, and only the one after the days this paid for.
  const next = m.subscription_status === 'active' && !m.ends_first && m.renewal_ahead && m.next_renewal_date && m.price ? DUE_WORDS.renewalSoon.paymentOn(pounds(m.price), yearDayLine(m.next_renewal_date)) : null
  return made(to, words.subject, {
    site: config.site,
    preview: intro,
    title: words.subject,
    paragraphs: [intro],
    sections: [
      {
        label: words.yourPayment,
        name: m.name,
        lines: [pounds(facts.amount), ...(facts.from && facts.until ? [words.period(yearDayLine(facts.from), yearDayLine(facts.until))] : []), ...(facts.number ? [words.receiptNumber(facts.number)] : [])],
      },
      ...(next ? [{ label: words.nextPayment, lines: [next] }] : []),
    ],
    button: facts.number
      ? { label: words.receipt, href: `${config.site}/account/membership/receipts/${encodeURIComponent(facts.number)}` }
      : { label: words.membership, href: `${config.site}/account/membership` },
  })
}

/** Item 2: a yearly membership about to renew. Not once that day has come, nor when it won't renew then after all. */
async function membershipRenewalSoon(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  const found = await memberOf(db, row)
  const facts = row.details.renewal
  if (!('m' in found)) return found
  if (!facts) return skip('no_row')
  const { m, to } = found
  if (m.subscription_status !== 'active' || m.ends_first || m.billing_frequency !== 'yearly' || !m.price) return skip('not_renewing')
  if (m.next_renewal_date !== facts.on) return skip('date_changed')
  if (!m.renewal_ahead) return skip('too_late')
  if (await priceWithStripe(db, row.subject_id)) return PRICE_WITH_STRIPE
  const words = DUE_WORDS.renewalSoon
  const day = yearDayLine(facts.on)
  const intro = words.intro(greeting(m.first_name), m.name, day)
  const card = m.saved_card_last4 ? cardWords({ brand: m.saved_card_brand, last4: m.saved_card_last4 }) : null
  return made(to, words.subject(day), {
    site: config.site,
    preview: intro,
    title: words.title,
    paragraphs: [intro],
    sections: [
      { label: words.whatWeWillTake, lines: [words.paymentOn(pounds(m.price), day), card ? words.from(card) : words.fromSaved] },
      { label: words.toChange, lines: [words.howTo] },
    ],
    button: { label: words.button, href: `${config.site}/account/membership` },
  })
}

/** `$1` the customer, `$2` the card's last month ("2027-01"). */
const SAVED_CARD_SQL = `
SELECT c.first_name, (c.closed_at IS NOT NULL) AS closed, c.saved_card_brand AS brand, c.saved_card_last4 AS last4,
       (c.saved_payment_method_id IS NOT NULL AND c.saved_card_exp_year || '-' || lpad(c.saved_card_exp_month::text, 2, '0') = $2::text) AS same_month,
       ${TODAY} >= (($2::text || '-01')::date + interval '1 month')::date AS expired, ${PAYMENTS_TO_COME_SQL} AS payments_to_come
  FROM customers c
 WHERE c.id = $1::uuid`

/** Item 3: the saved card of a member with payments to come is about to expire. Not once it has been replaced. */
async function cardExpiring(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  const facts = row.details.card
  if (!row.subject_id || !row.recipient || !facts) return skip('no_row')
  const [c] = await db.query<{ first_name: string | null; closed: boolean; brand: string | null; last4: string | null; same_month: boolean | null; expired: boolean; payments_to_come: boolean }>(SAVED_CARD_SQL, [row.subject_id, facts.month])
  if (!c) return skip('customer_gone')
  if (c.closed) return skip('account_closed')
  if (!c.same_month || c.last4 !== facts.last4 || c.brand !== facts.brand) return skip('card_replaced')
  if (!c.payments_to_come) return skip('no_payments_to_come')
  if (c.expired) return skip('too_late')
  const words = DUE_WORDS.cardExpiring
  const [year, month] = facts.month.split('-')
  const intro = words.intro(greeting(c.first_name), cardWords({ brand: facts.brand, last4: facts.last4 }) ?? 'your saved card', `${MONTHS[Number(month) - 1] ?? ''} ${year}`)
  return made(row.recipient, words.subject, {
    site: config.site,
    preview: intro,
    title: words.subject,
    paragraphs: [intro],
    sections: [{ label: words.whatToDo, lines: [words.update] }],
    button: { label: words.button, href: `${config.site}/account/membership` },
  })
}

/** Item 4: staff changed the day a membership is paid. Not once it has ended, or its date has changed again. */
async function paymentDateChanged(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  const found = await memberOf(db, row)
  const facts = row.details.paymentDate
  if (!('m' in found)) return found
  if (!facts) return skip('no_row')
  const { m, to } = found
  if (m.subscription_status === 'cancelled') return skip('membership_cancelled')
  if (m.next_renewal_date !== facts.after) return skip('date_changed')
  const words = DUE_WORDS.paymentDate
  const intro = words.intro(greeting(m.first_name), m.name, yearDayLine(facts.after))
  return made(to, words.subject, {
    site: config.site,
    preview: intro,
    title: words.subject,
    paragraphs: [intro],
    sections: [
      {
        label: words.whatChanged,
        lines: [...(facts.before ? [words.was(yearDayLine(facts.before))] : []), someMoney(facts.amount) ? words.charged(pounds(Number(facts.amount).toFixed(2))) : words.notCharged, ...(m.ends_first ? [] : [words.after])],
      },
    ],
    button: { label: words.button, href: `${config.site}/account/membership` },
  })
}

/** A later price move of the same membership (`$1`) than `$2`: its own email says what the price is now. */
const LATER_MOVE_SQL = `
SELECT 1 AS later FROM audit_log a
 WHERE a.action = 'membership.price_moved' AND a.entity_type = 'membership' AND a.entity_id = $1::text AND a.id <> $2::uuid
   AND a.at > (SELECT b.at FROM audit_log b WHERE b.id = $2::uuid) LIMIT 1`

/** Item 5: a plan's new price, from this member's own next payment. Not to one whose membership ends before it. */
async function membershipPriceChanged(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  const found = await memberOf(db, row)
  const facts = row.details.price
  if (!('m' in found)) return found
  if (!facts || !row.subject_id) return skip('no_row')
  const { m, to } = found
  if (m.subscription_status === 'cancelled' || m.ends_first || !m.price) return skip('not_renewing')
  if ((await db.query(LATER_MOVE_SQL, [row.subject_id, facts.moved])).length > 0) return skip('changed_again')
  if (await priceWithStripe(db, row.subject_id)) return PRICE_WITH_STRIPE
  const words = DUE_WORDS.priceChange
  const each = words.each[m.billing_frequency === 'yearly' ? 'yearly' : 'monthly']
  const intro = words.intro(greeting(m.first_name), m.name, facts.from && Number(facts.from) !== Number(m.price) ? each(pounds(facts.from)) : null, each(pounds(m.price)))
  return made(to, words.subject, {
    site: config.site,
    preview: intro,
    title: words.subject,
    paragraphs: [intro],
    sections: [{ label: words.whenItStarts, lines: [m.renewal_ahead && m.next_renewal_date ? words.startsOn(yearDayLine(m.next_renewal_date)) : words.startsNext, words.nothingToDo] }],
    button: { label: words.button, href: `${config.site}/account/membership` },
  })
}

/** Item 6: a membership in the Herd, once: its add-on credits can be spent. */
async function herdJoined(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  const found = await memberOf(db, row)
  if (!('m' in found)) return found
  const { m, to } = found
  if (m.subscription_status === 'cancelled') return skip('membership_cancelled')
  if (!m.is_herd) return skip('not_in_the_herd')
  const words = DUE_WORDS.herd
  const intro = words.intro(greeting(m.first_name), m.name)
  return made(to, words.subject, {
    site: config.site,
    preview: intro,
    title: words.subject,
    paragraphs: [intro],
    sections: [{ label: words.whatThisMeans, lines: [...(m.addons_included > 0 ? [words.addOns(m.addons_included)] : []), words.events] }],
    button: { label: words.button, href: `${config.site}/book` },
  })
}

// --- Refunds and store credit

const REFUNDED_BOOKING_SQL = `
SELECT c.first_name, (c.closed_at IS NOT NULL) AS closed, NULL::text AS order_number, st.name AS title, ${londonIso('s.start_time')} AS starts_at,
       (EXTRACT(EPOCH FROM s.end_time - s.start_time) / 60)::int AS minutes, c.store_credit_balance::numeric(10,2)::text AS balance,
       (SELECT o.reader_payment->'card' FROM orders o WHERE o.id = $2::uuid) AS card
  FROM bookings b
  JOIN customers c ON c.id = b.customer_id
  JOIN sessions s ON s.id = b.session_id
  JOIN service_types st ON st.id = s.service_type_id
 WHERE b.id = $1::uuid`
const REFUNDED_ORDER_SQL = `
SELECT c.first_name, (c.closed_at IS NOT NULL) AS closed, 'PAD-' || o.order_number AS order_number, NULL::text AS title, NULL::text AS starts_at,
       NULL::int AS minutes, c.store_credit_balance::numeric(10,2)::text AS balance,
       (SELECT p.reader_payment->'card' FROM orders p WHERE p.id = $2::uuid) AS card
  FROM orders o
  JOIN customers c ON c.id = o.customer_id
 WHERE o.id = $1::uuid`

/** A card an order's payment was taken on, as it keeps it, when it keeps one. */
const cardOf = (card: unknown): string | null => {
  if (typeof card !== 'object' || card === null) return null
  const text = (key: string): string | null => (key in card && typeof (card as Record<string, unknown>)[key] === 'string' ? ((card as Record<string, unknown>)[key] as string) : null)
  return cardWords({ brand: text('brand'), last4: text('last4'), wallet: text('wallet') })
}

/** Item 7: what a refund sent back, and the balance it left. It happened, so it is told of whatever has changed since. */
async function refundConfirmation(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  const facts = row.details.refund
  if (!row.subject_id || !row.recipient || !facts) return skip('no_row')
  const [r] = await db.query<{
    first_name: string | null
    closed: boolean
    order_number: string | null
    title: string | null
    starts_at: string | null
    minutes: number | null
    balance: string | null
    card: unknown
  }>(facts.on === 'booking' ? REFUNDED_BOOKING_SQL : REFUNDED_ORDER_SQL, [row.subject_id, facts.cardOrder])
  if (!r) return skip('gone')
  if (r.closed) return skip('account_closed')
  const words = DUE_WORDS.refund
  const toCard = someMoney(facts.card)
  const toCredit = someMoney(facts.storeCredit)
  if (!toCard && !toCredit) return skip('nothing_refunded')
  const intro = facts.on === 'booking' ? words.bookingIntro(greeting(r.first_name)) : words.orderIntro(greeting(r.first_name), r.order_number ?? '')
  return made(row.recipient, words.subject, {
    site: config.site,
    preview: intro,
    title: words.title,
    paragraphs: [intro],
    sections: [
      ...(facts.on === 'booking' ? [{ label: 'Your session:', ...sessionName(r.title), lines: [momentLine(r.starts_at, r.minutes)] }] : []),
      { label: words.whatComesBack, lines: [...(toCard ? [words.toCard(pounds(facts.card), cardOf(r.card))] : []), ...(toCredit ? [words.toStoreCredit(pounds(facts.storeCredit))] : [])] },
      ...(toCard ? [{ label: words.howLong, lines: [words.banks] }] : []),
      ...(toCredit ? [{ label: DUE_WORDS.storeCredit.yourStoreCredit, lines: [DUE_WORDS.storeCredit.balance(pounds(r.balance ?? '0.00')), DUE_WORDS.storeCredit.note] }] : []),
    ],
    button:
      facts.on === 'booking' ? { label: words.viewBooking, href: `${config.site}/account/bookings/${row.subject_id}` } : { label: words.viewOrder, href: `${config.site}/account/orders/${row.subject_id}` },
  })
}

/** Item 8: store credit staff added by hand, and the balance now. The reason staff typed is their own, and isn't said. */
async function storeCreditAdded(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  const facts = row.details.credit
  if (!row.subject_id || !row.recipient || !facts) return skip('no_row')
  const [c] = await db.query<{ first_name: string | null; closed: boolean; balance: string | null }>(
    'SELECT first_name, (closed_at IS NOT NULL) AS closed, store_credit_balance::numeric(10,2)::text AS balance FROM customers WHERE id = $1::uuid',
    [row.subject_id]
  )
  if (!c) return skip('customer_gone')
  if (c.closed) return skip('account_closed')
  const words = DUE_WORDS.storeCredit
  const intro = words.intro(greeting(c.first_name), pounds(facts.amount))
  return made(row.recipient, words.subject, {
    site: config.site,
    preview: intro,
    title: words.subject,
    paragraphs: [intro],
    sections: [{ label: words.yourStoreCredit, lines: [words.balance(pounds(c.balance ?? '0.00')), words.note] }],
    button: { label: words.button, href: `${config.site}/account/store-credit` },
  })
}

// --- Collect and post

/** An order's own facts for item 9, and its physical gift cards: those to hand over, and those to post. */
const FULFILLED_ORDER_SQL = `
SELECT c.first_name, (c.closed_at IS NOT NULL) AS closed, ${ALL_POSTED_SQL} AS all_posted,
       (SELECT count(*) FROM order_line_items l WHERE l.order_id = o.id AND l.item_type = 'product' AND l.refunded_at IS NULL AND l.fulfillment_status IS DISTINCT FROM 'fulfilled')::int AS products_waiting,
       ARRAY(SELECT g.original_value::numeric(10,2)::text FROM order_line_items l JOIN gift_cards g ON g.id = l.gift_card_id
              WHERE l.order_id = o.id AND l.item_type = 'gift_card' AND l.refunded_at IS NULL AND g.voided IS NOT TRUE AND g.fulfillment_method = 'pickup' AND g.picked_up IS NOT TRUE ORDER BY l.created_at, l.id) AS to_collect,
       ARRAY(SELECT g.original_value::numeric(10,2)::text FROM order_line_items l JOIN gift_cards g ON g.id = l.gift_card_id
              WHERE l.order_id = o.id AND l.item_type = 'gift_card' AND l.refunded_at IS NULL AND g.voided IS NOT TRUE AND g.fulfillment_method = 'shipping' ORDER BY l.created_at, l.id) AS to_post
  FROM orders o
  JOIN customers c ON c.id = o.customer_id
 WHERE o.id = $1::uuid`

const productLines = (order: OrderView): string[] => order.products.filter((p) => !p.refunded).map((p) => `${p.name}${p.size ? ` - ${p.size}` : ''} × ${p.quantity}`)

/** Item 9: an order ready to collect (`posted` false), or one posted whole. */
async function orderFulfilled(db: Queryable, row: OutboxRow, config: EmailConfig, posted: boolean): Promise<Composed> {
  if (!row.order_id || !row.recipient) return skip('no_order')
  const [facts] = await db.query<{ first_name: string | null; closed: boolean; all_posted: boolean | null; products_waiting: number; to_collect: string[]; to_post: string[] }>(FULFILLED_ORDER_SQL, [row.order_id])
  if (!facts) return skip('order_gone')
  if (facts.closed) return skip('account_closed')
  let read
  try {
    read = await readOrderView(db, row.order_id, { guestWithToken: true })
  } catch (err) {
    if (err instanceof ApiError && err.code === 'NOT_FOUND') return skip('order_gone')
    throw err
  }
  if (read.status !== 'confirmed' || !read.order) return skip('not_paid')
  // Unticked again since: due-emails.ts owes it once more when the order is next posted whole.
  if (posted && !facts.all_posted) return skip('not_posted')
  const address = read.order.delivery?.address ?? null
  // Goods to post aren't here to collect: only its gift cards kept at the desk are, when the order goes by post.
  const things = [...(posted || !address ? productLines(read.order) : []), ...(posted ? facts.to_post : facts.to_collect).map((amount) => DUE_WORDS.giftCardLine(pounds(amount)))]
  if (things.length === 0 || (!posted && facts.to_collect.length === 0 && facts.products_waiting === 0)) return skip(posted ? 'nothing_to_post' : 'already_collected')
  if (!config.linkSecret) return linkMissing
  const token = await signLinkToken('order', row.order_id, ORDER_TOKEN_DAYS, config.linkSecret, Date.parse(row.created_at))
  const words = posted ? DUE_WORDS.posted : DUE_WORDS.ready
  const intro = words.intro(greeting(facts.first_name), read.orderNumber)
  return made(row.recipient, words.subject(read.orderNumber), {
    site: config.site,
    preview: intro,
    title: words.title,
    paragraphs: [intro],
    sections: [
      { label: posted ? DUE_WORDS.posted.inTheParcel : DUE_WORDS.ready.toCollect, lines: [...things, ...(posted ? [] : [DUE_WORDS.ready.bring])] },
      posted
        ? { label: DUE_WORDS.posted.goingTo, lines: address ? [address.name, address.line1, address.line2, address.city, address.postcode].filter((part): part is string => Boolean(part)) : [] }
        : { label: SHARED_WORDS.findUs, lines: [CLUB_ADDRESS] },
    ],
    button: { label: words.button, href: `${config.site}/checkout/confirmation/${row.order_id}#token=${token}` },
  })
}

// --- Passes and gift cards

const PASS_SQL = `
SELECT t.name, c.first_name, (c.closed_at IS NOT NULL) AS closed, p.sessions_remaining, p.expiry_date::text AS expiry_date, (p.expiry_date >= ${TODAY}) AS in_date
  FROM customer_session_passes p
  JOIN session_pass_types t ON t.id = p.pass_type_id
  JOIN customers c ON c.id = p.customer_id
 WHERE p.id = $1::uuid`

/** Items 10 and 11: a pass about to expire with sessions left, or one whose last session has been used. */
async function passEmail(db: Queryable, row: OutboxRow, config: EmailConfig, usedUp: boolean): Promise<Composed> {
  const facts = row.details.expiry
  if (!row.subject_id || !row.recipient || (!usedUp && !facts)) return skip('no_row')
  const [p] = await db.query<{ name: string; first_name: string | null; closed: boolean; sessions_remaining: number; expiry_date: string | null; in_date: boolean | null }>(PASS_SQL, [row.subject_id])
  if (!p) return skip('pass_gone')
  if (p.closed) return skip('account_closed')
  if (usedUp) {
    // One given back since: due-emails.ts owes it once more when the pass is next used up.
    if (p.sessions_remaining > 0) return skip('sessions_left')
    const words = DUE_WORDS.passUsedUp
    const intro = words.intro(greeting(p.first_name), p.name)
    return made(row.recipient, words.subject, {
      site: config.site,
      preview: intro,
      title: words.subject,
      paragraphs: [intro, words.another],
      // Their Passes page, whose Buy a pass goes to the passes on sale wherever an editor has put them.
      button: { label: words.button, href: `${config.site}/account/passes` },
    })
  }
  if (p.sessions_remaining <= 0) return skip('used_up')
  if (p.expiry_date !== facts?.on) return skip('date_changed')
  if (!p.in_date) return skip('too_late')
  const words = DUE_WORDS.passExpiring
  const intro = words.intro(greeting(p.first_name), p.name, p.sessions_remaining, yearDayLine(p.expiry_date))
  return made(row.recipient, words.subject, {
    site: config.site,
    preview: intro,
    title: words.subject,
    paragraphs: [intro],
    sections: [{ label: words.goodToKnow, lines: [words.after(p.sessions_remaining)] }],
    button: { label: words.button, href: `${config.site}/book` },
  })
}

/**
 * A gift card as it stands, never its whole code (L12: that is in its own email and nowhere else). `$2` an extension (its
 * audit row) or null: whether a later one has been made.
 */
const GIFT_CARD_NOW_SQL = `
SELECT right(g.code, 4) AS last, g.remaining_balance::numeric(10,2)::text AS balance, g.expiry_date::text AS expiry_date, (g.expiry_date >= ${TODAY}) AS in_date, COALESCE(g.voided, false) AS voided,
       g.recipient_name, NULLIF(btrim(g.recipient_email), '') AS recipient_email, c.first_name, (c.closed_at IS NOT NULL) AS buyer_closed,
       EXISTS (SELECT 1 FROM audit_log a WHERE a.action = 'gift_card.extended' AND a.entity_type = 'gift_card' AND a.entity_id = g.id::text
                  AND a.at > (SELECT b.at FROM audit_log b WHERE b.id = $2::uuid)) AS extended_since
  FROM gift_cards g
  LEFT JOIN customers c ON c.id = g.purchaser_id
 WHERE g.id = $1::uuid`

/** Items 12 and 13: a gift card about to expire with money on it, or one staff extended or turned back on. */
async function giftCardEmail(db: Queryable, row: OutboxRow, config: EmailConfig, extended: boolean): Promise<Composed> {
  const expiry = row.details.expiry
  const extension = row.details.extended
  if (!row.subject_id || !row.recipient || (extended ? !extension : !expiry)) return skip('no_row')
  const [g] = await db.query<{
    last: string
    balance: string
    expiry_date: string | null
    in_date: boolean | null
    voided: boolean
    recipient_name: string | null
    recipient_email: string | null
    first_name: string | null
    buyer_closed: boolean | null
    extended_since: boolean
  }>(GIFT_CARD_NOW_SQL, [row.subject_id, extension?.extension ?? null])
  if (!g) return skip('gift_card_gone')
  if (g.voided) return skip('gift_card_voided')
  if (!someMoney(g.balance)) return skip('nothing_left')
  if (!g.recipient_email && g.buyer_closed) return skip('account_closed')
  if (!g.expiry_date || !g.in_date) return skip('too_late')
  if (extended ? g.extended_since : g.expiry_date !== expiry?.on) return skip('date_changed')
  const words = DUE_WORDS.giftCard
  const name = greeting(g.recipient_email ? g.recipient_name : g.first_name)
  const day = yearDayLine(g.expiry_date)
  const [subject, intro] = !extended
    ? [words.expiringSubject, words.expiringIntro(name, pounds(g.balance), day)]
    : extension?.reactivated
      ? [words.reactivatedSubject, words.reactivatedIntro(name, day)]
      : [words.extendedSubject, words.extendedIntro(name, day)]
  return made(row.recipient, subject, {
    site: config.site,
    preview: intro,
    title: subject,
    paragraphs: [intro],
    sections: [{ label: words.yourGiftCard, lines: [words.endingIn(g.last), words.balance(pounds(g.balance)), words.useBy(day), words.howToUse] }],
    button: { label: words.button, href: `${config.site}/book` },
  })
}

/** The kinds made here, and what makes each. */
export const DUE_COMPOSERS = {
  membership_renewed: membershipRenewed,
  membership_renewal_soon: membershipRenewalSoon,
  card_expiring: cardExpiring,
  payment_date_changed: paymentDateChanged,
  membership_price_changed: membershipPriceChanged,
  herd_joined: herdJoined,
  refund_confirmation: refundConfirmation,
  store_credit_added: storeCreditAdded,
  order_ready: (db: Queryable, row: OutboxRow, config: EmailConfig) => orderFulfilled(db, row, config, false),
  order_posted: (db: Queryable, row: OutboxRow, config: EmailConfig) => orderFulfilled(db, row, config, true),
  pass_expiring: (db: Queryable, row: OutboxRow, config: EmailConfig) => passEmail(db, row, config, false),
  pass_used_up: (db: Queryable, row: OutboxRow, config: EmailConfig) => passEmail(db, row, config, true),
  gift_card_expiring: (db: Queryable, row: OutboxRow, config: EmailConfig) => giftCardEmail(db, row, config, false),
  gift_card_extended: (db: Queryable, row: OutboxRow, config: EmailConfig) => giftCardEmail(db, row, config, true),
} as const
