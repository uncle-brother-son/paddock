// Brief W104: the customer's emails that due-emails.ts (and, for a renewal's receipt, payment-emails.ts) puts in the outbox,
// made as they are sent, from the database as it is then. Each uses the generic email (lib/email/generic-email.tsx), with
// its greeting, its one button and its help line. The words are drafts: Wayne and the club amend them (none is drawn).
//
// Every one is ended with nothing sent when it is no longer so: the account closed, the membership ended, the date moved,
// the pass or the gift card spent, voided or extended. A member's price still on its way to Stripe waits (`wait`).
// W96: a change of plan's three are made here too, from the change's own row (plan-change-emails.ts writes theirs).
// W149: and the one about credits staff added or removed (credit-emails.ts writes it).
// A guest's waiver reminder is compose.ts's (`waiverStillToSign`), beside the reminder it is made like; the club's own
// emails are compose-club.ts's.
import 'server-only'
import { createElement } from 'react'
import type { OrderView } from '@/contracts'
import type { Queryable } from '@/server/db'
import { ApiError } from '@/server/http/errors'
import { ORDER_TOKEN_DAYS, signLinkToken } from '@/server/http/link-token'
import { openSteps } from '@/server/rules/memberships/left'
import { RENEWAL_BILLING_SQL, RENEWAL_PLAN_NAME_SQL, RENEWAL_PRICE_SQL } from '@/server/rules/memberships/renews-on-sql'
import { BEFORE_FIRST_PAYMENT_SQL, WAITING_SQL } from '@/server/rules/memberships/waiting-sql'
import { readOrderView } from '@/server/rules/orders/order-view'
import { SESSION_NAME_SQL } from '@/server/rules/sessions/session-name'
import { londonIso } from '@/server/rules/shop/events'
import { MONTHS, yearDayLine } from '@/lib/dates'
import { GenericEmail, type GenericEmailProps } from '@/lib/email/generic-email'
import { CLUB_ADDRESS, SHARED_WORDS } from '@/lib/email/parts'
import { pounds } from '@/lib/shop/money'
import { cardWords, greeting, linkMissing, momentLine, rendered, sessionName, someMoney, type Composed, type EmailConfig } from './compose-parts'
import { MEMBERSHIP_ENDED_SQL } from './credit-emails'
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
  planChange: {
    changedSubject: 'Your membership plan has changed',
    changedIntro: (name: string, from: string, to: string) => `Hi ${name}, we’ve changed your membership from ${from} to ${to}.`,
    whatWeTook: 'What we’ve taken:',
    charged: (amount: string) => `${amount}, the difference for the days left until your next payment.`,
    notCharged: 'There was nothing to pay for the change.',
    yourCredits: 'Your credits:',
    unlimited: 'Unlimited sessions',
    sessions: (left: number, until: string) => `${left === 1 ? '1 session' : `${left} sessions`} left to use before ${until}`,
    addOns: (left: number) => (left === 1 ? '1 add-on credit left' : `${left} add-on credits left`),
    peakStops: 'Your new plan doesn’t cover Peak sessions. Sessions you’ve already booked aren’t affected.',
    nextPayment: 'Your next payment:',
    firstPayment: 'Your first payment with us:',
    firstPaymentWithCard: (amount: string) => `${amount}, once you’ve added a card`,
    needsCard: 'Add a card in your account before then, so it goes through.',
    scheduledSubject: 'Your membership plan is going to change',
    scheduledIntro: (name: string, from: string, to: string, day: string) => `Hi ${name}, your membership will change from ${from} to ${to} on ${day}.`,
    scheduledFirstIntro: (name: string, from: string, to: string) => `Hi ${name}, your membership will change from ${from} to ${to} with your first payment here.`,
    whatHappens: 'What happens next:',
    nothingNow: (plan: string) => `There’s nothing to pay now. You stay on ${plan} until then.`,
    thenYouPay: { monthly: (amount: string) => `From then on you’ll pay ${amount} a month.`, yearly: (amount: string) => `From then on you’ll pay ${amount} a year.` },
    joinsHerd: 'You’ll join the Herd that day.',
    changedYourMind: 'Changed your mind?',
    howToKeep: 'You can keep your current plan any time before then, in your account.',
    undoneSubject: 'You’re keeping your current plan',
    undoneIntro: (name: string, to: string, current: string) => `Hi ${name}, your change to ${to} won’t go ahead. You’re staying on ${current}.`,
    paid: { monthly: (plan: string) => `${plan} (monthly)`, yearly: (plan: string) => `${plan} (yearly)` },
    receipt: 'View your receipt',
    button: 'View your membership',
  },
  credits: {
    subject: 'Your Paddock credits have been updated',
    title: 'Your credits have been updated',
    session: (count: number) => (count === 1 ? '1 session credit' : `${count} session credits`),
    addOn: (count: number) => (count === 1 ? '1 add-on credit' : `${count} add-on credits`),
    added: (name: string, credits: string, plan: string) => `Hi ${name}, we’ve added ${credits} to your ${plan} membership.`,
    removed: (name: string, credits: string, plan: string) => `Hi ${name}, we’ve removed ${credits} from your ${plan} membership.`,
    youNowHave: 'What you have now:',
    unlimited: 'Unlimited sessions',
    noSessions: 'No sessions left',
    sessionsLeft: (left: number) => (left === 1 ? '1 session left' : `${left} sessions left`),
    noAddOns: 'No add-on credits left',
    addOnsLeft: (left: number) => (left === 1 ? '1 add-on credit left' : `${left} add-on credits left`),
    addOnsLocked: (left: number) => `${left === 1 ? '1 add-on credit' : `${left} add-on credits`}, unlocked when you join the Herd`,
    whenTheyRenew: 'When they renew:',
    renewOn: (day: string) => `Your monthly credits renew on ${day}.`,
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
 * A membership as it stands, its member's saved card, and what its next payment is for (W96: a change of plan waiting for it
 * counts): `price`, the plan (`renews_as`) and how often it is paid (`renews_billing`). `to_renew`: a payment
 * is still to come, after today; `ends_first`: it ends before that payment.
 */
const MEMBER_SQL = `
SELECT mp.name, c.first_name, (c.closed_at IS NOT NULL) AS closed, m.subscription_status, m.billing_frequency, m.is_herd,
       m.next_renewal_date::text AS next_renewal_date, (m.next_renewal_date > ${TODAY}) AS renewal_ahead,
       COALESCE(m.cancel_effective_date < m.next_renewal_date, false) AS ends_first,
       ${RENEWAL_PRICE_SQL('m')} AS price, ${RENEWAL_PLAN_NAME_SQL('m')} AS renews_as, ${RENEWAL_BILLING_SQL('m')} AS renews_billing,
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
  renews_as: string
  renews_billing: string | null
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

/**
 * W142 (WQ524): what its next payment takes, or null when it takes nothing: a £0 plan (a staff plan) has no payment to
 * tell of, so no email says "£0 on" a day or "What we'll take: £0".
 */
const priceToTake = (m: MemberRow): string | null => (m.price !== null && someMoney(m.price) ? m.price : null)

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
  // The next payment only while there is one (W142: none at £0), and only the one after the days this paid for.
  const price = priceToTake(m)
  const next = m.subscription_status === 'active' && !m.ends_first && m.renewal_ahead && m.next_renewal_date && price ? DUE_WORDS.renewalSoon.paymentOn(pounds(price), yearDayLine(m.next_renewal_date)) : null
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
  // W142: a £0 renewal takes nothing, so there is nothing to warn of.
  const price = priceToTake(m)
  if (!price) return skip('nothing_to_take')
  if (m.next_renewal_date !== facts.on) return skip('date_changed')
  if (!m.renewal_ahead) return skip('too_late')
  if (await priceWithStripe(db, row.subject_id)) return PRICE_WITH_STRIPE
  const words = DUE_WORDS.renewalSoon
  const day = yearDayLine(facts.on)
  const intro = words.intro(greeting(m.first_name), m.renews_as, day)
  const card = m.saved_card_last4 ? cardWords({ brand: m.saved_card_brand, last4: m.saved_card_last4 }) : null
  return made(to, words.subject(day), {
    site: config.site,
    preview: intro,
    title: words.title,
    paragraphs: [intro],
    sections: [
      { label: words.whatWeWillTake, lines: [words.paymentOn(pounds(price), day), card ? words.from(card) : words.fromSaved] },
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
  const each = words.each[m.renews_billing === 'yearly' ? 'yearly' : 'monthly']
  const intro = words.intro(greeting(m.first_name), m.renews_as, facts.from && Number(facts.from) !== Number(m.price) ? each(pounds(facts.from)) : null, each(pounds(m.price)))
  return made(to, words.subject, {
    site: config.site,
    preview: intro,
    title: words.subject,
    paragraphs: [intro],
    sections: [{ label: words.whenItStarts, lines: [m.renewal_ahead && m.next_renewal_date ? words.startsOn(yearDayLine(m.next_renewal_date)) : words.startsNext, words.nothingToDo] }],
    button: { label: words.button, href: `${config.site}/account/membership` },
  })
}

// --- W96: a change of plan

/**
 * A change of plan (`$2`) of the membership `$1`, and how the membership stands now. `stands`: it is still on the plan the change
 * put it on; `kept`: still on the one it would have left. The credits are the ones running today.
 */
const PLAN_CHANGE_SQL = `
SELECT pc.status, pc.end_reason, pc.amount::text AS amount, pc.effective_date::text AS on, pc.order_id, pc.from_billing, pc.to_billing,
       fp.name AS from_name, tp.name AS to_name, (fp.level = 'all_access' AND tp.level = 'core') AS peak_stops,
       (m.plan_id = pc.to_plan_id AND COALESCE(m.billing_frequency, 'monthly') = pc.to_billing) AS stands,
       (m.plan_id = pc.from_plan_id AND COALESCE(m.billing_frequency, 'monthly') = pc.from_billing) AS kept,
       EXISTS (SELECT 1 FROM membership_plan_changes s WHERE s.membership_id = m.id AND s.status = 'scheduled' AND s.id <> pc.id) AS another_scheduled,
       (pc.to_billing = 'yearly' AND pc.from_billing = 'monthly' AND NOT m.is_herd AND m.herd_override IS NULL) AS joins_herd,
       ${WAITING_SQL('m')} AS waiting, ${BEFORE_FIRST_PAYMENT_SQL('m')} AS before_first_payment,
       mcc.is_unlimited, mcc.credits_remaining AS sessions, (mcc.period_end + 1)::text AS credits_until, (m.addon_credits_remaining + m.bonus_addon_credits) AS addons
  FROM membership_plan_changes pc
  JOIN customer_memberships m ON m.id = pc.membership_id
  JOIN membership_plans fp ON fp.id = pc.from_plan_id
  JOIN membership_plans tp ON tp.id = pc.to_plan_id
  LEFT JOIN membership_current_credits mcc ON mcc.membership_id = m.id
 WHERE pc.membership_id = $1::uuid AND pc.id = $2::uuid`

interface PlanChangeRow {
  status: string
  end_reason: string | null
  amount: string
  on: string
  order_id: string | null
  from_billing: 'monthly' | 'yearly'
  to_billing: 'monthly' | 'yearly'
  from_name: string
  to_name: string
  peak_stops: boolean | null
  stands: boolean
  kept: boolean
  another_scheduled: boolean
  joins_herd: boolean
  waiting: boolean
  before_first_payment: boolean
  is_unlimited: boolean | null
  sessions: number | null
  credits_until: string | null
  addons: number
}

async function planChangeOf(db: Queryable, row: OutboxRow): Promise<{ m: MemberRow; to: string; c: PlanChangeRow; from: string; into: string } | Composed> {
  const found = await memberOf(db, row)
  const facts = row.details.planChange
  if (!('m' in found)) return found
  if (!facts) return skip('no_row')
  const [c] = await db.query<PlanChangeRow>(PLAN_CHANGE_SQL, [row.subject_id, facts.changeId])
  if (!c) return skip('no_row')
  // Between monthly and yearly the plan's name alone may not say what changes.
  const named = (plan: string, billing: 'monthly' | 'yearly'): string => (c.from_billing === c.to_billing ? plan : DUE_WORDS.planChange.paid[billing](plan))
  return { ...found, c, from: named(c.from_name, c.from_billing), into: named(c.to_name, c.to_billing) }
}

/** What comes next, when it is known: a first payment here (a member from Wix), or the next renewal. W142: none at £0. */
function nextPaymentSection(m: MemberRow, c: PlanChangeRow): NonNullable<GenericEmailProps['sections']> {
  const words = DUE_WORDS.planChange
  const price = priceToTake(m)
  if (!price || m.ends_first || m.subscription_status === 'cancelled') return []
  const ahead = m.renewal_ahead && m.next_renewal_date ? DUE_WORDS.renewalSoon.paymentOn(pounds(price), yearDayLine(m.next_renewal_date)) : null
  if (c.before_first_payment) return [{ label: words.firstPayment, lines: ahead ? [ahead, ...(c.waiting ? [words.needsCard] : [])] : [words.firstPaymentWithCard(pounds(price))] }]
  return ahead && m.subscription_status === 'active' ? [{ label: words.nextPayment, lines: [ahead] }] : []
}

/** A plan changed: it happened, and money may have been taken for it, so it is told of whatever has changed since. */
async function planChanged(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  const found = await planChangeOf(db, row)
  if (!('c' in found)) return found
  const { m, to, c, from, into } = found
  const charged = someMoney(c.amount)
  if (c.status !== 'done') return skip('not_made')
  if (m.subscription_status === 'cancelled' && !charged) return skip('membership_cancelled')
  const words = DUE_WORDS.planChange
  const intro = words.changedIntro(greeting(m.first_name), from, into)
  const credits = [
    ...(c.is_unlimited ? [words.unlimited] : c.sessions !== null && c.credits_until ? [words.sessions(c.sessions, yearDayLine(c.credits_until))] : []),
    ...(m.is_herd && c.addons > 0 ? [words.addOns(c.addons)] : []),
    ...(c.peak_stops ? [words.peakStops] : []),
  ]
  // Its next payment isn't said while Stripe is still to be sent the new price.
  const next = c.stands && !(await priceWithStripe(db, row.subject_id)) ? nextPaymentSection(m, c) : []
  return made(to, words.changedSubject, {
    site: config.site,
    preview: intro,
    title: words.changedSubject,
    paragraphs: [intro],
    sections: [
      { label: words.whatWeTook, lines: [charged ? words.charged(pounds(c.amount)) : words.notCharged] },
      ...(c.stands && m.subscription_status !== 'cancelled' && credits.length > 0 ? [{ label: words.yourCredits, lines: credits }] : []),
      ...next,
    ],
    button: charged && c.order_id ? { label: words.receipt, href: `${config.site}/account/orders/${c.order_id}` } : { label: words.button, href: `${config.site}/account/membership` },
  })
}

/** A change of plan waiting for the renewal. Not once that day has come, nor when it has been undone or replaced since. */
async function planChangeScheduled(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  const found = await planChangeOf(db, row)
  if (!('c' in found)) return found
  const { m, to, c, from, into } = found
  if (c.status !== 'scheduled' || !m.price) return skip('not_scheduled')
  if (!m.renewal_ahead && !c.before_first_payment) return skip('too_late')
  if (await priceWithStripe(db, row.subject_id)) return PRICE_WITH_STRIPE
  const words = DUE_WORDS.planChange
  const name = greeting(m.first_name)
  const intro = m.renewal_ahead ? words.scheduledIntro(name, from, into, yearDayLine(c.on)) : words.scheduledFirstIntro(name, from, into)
  return made(to, words.scheduledSubject, {
    site: config.site,
    preview: intro,
    title: words.scheduledSubject,
    paragraphs: [intro],
    sections: [
      { label: words.whatHappens, lines: [words.nothingNow(from), words.thenYouPay[c.to_billing](pounds(m.price)), ...(c.joins_herd ? [words.joinsHerd] : [])] },
      { label: words.changedYourMind, lines: [words.howToKeep] },
    ],
    button: { label: words.button, href: `${config.site}/account/membership` },
  })
}

/** A change of plan that won't happen, undone by the member or the desk. Not when another has been chosen since. */
async function planChangeUndone(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  const found = await planChangeOf(db, row)
  if (!('c' in found)) return found
  const { m, to, c, from, into } = found
  if (c.status !== 'undone' || c.end_reason !== 'undone') return skip('not_undone')
  if (m.subscription_status === 'cancelled') return skip('membership_cancelled')
  if (!c.kept || c.another_scheduled) return skip('changed_again')
  if (await priceWithStripe(db, row.subject_id)) return PRICE_WITH_STRIPE
  const words = DUE_WORDS.planChange
  const intro = words.undoneIntro(greeting(m.first_name), into, from)
  return made(to, words.undoneSubject, {
    site: config.site,
    preview: intro,
    title: words.undoneSubject,
    paragraphs: [intro],
    sections: nextPaymentSection(m, c),
    button: { label: words.button, href: `${config.site}/account/membership` },
  })
}

// --- W149: credits staff added or removed

/**
 * What a membership has now: this month's sessions, its add-on credits (staff's bonus ones with the month's own), and the day after
 * the last it can use them. `renews`: another month of credits starts that day.
 */
const CREDITS_NOW_SQL = `
SELECT ${MEMBERSHIP_ENDED_SQL} AS ended, mcc.is_unlimited, mcc.credits_remaining AS sessions, (m.addon_credits_remaining + m.bonus_addon_credits) AS addons,
       (LEAST(mcc.period_end, m.cancel_effective_date) + 1)::text AS until,
       (m.subscription_status = 'active' AND (m.cancel_effective_date IS NULL OR m.cancel_effective_date > mcc.period_end)) AS renews
  FROM customer_memberships m
  LEFT JOIN membership_current_credits mcc ON mcc.membership_id = m.id
 WHERE m.id = $1::uuid`

/** Credits staff added or removed by hand, and what the member has now. The reason staff typed is their own, and isn't said. */
async function creditsAdjusted(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  const found = await memberOf(db, row)
  const facts = row.details.creditsAdjusted
  if (!('m' in found)) return found
  if (!facts) return skip('no_row')
  const { m, to } = found
  const [now] = await db.query<{ ended: boolean; is_unlimited: boolean | null; sessions: number | null; addons: number; until: string | null; renews: boolean | null }>(CREDITS_NOW_SQL, [row.subject_id])
  if (!now) return skip('membership_gone')
  if (now.ended) return skip('membership_ended')
  const words = DUE_WORDS.credits
  const count = Math.abs(facts.amount)
  const intro = (facts.amount > 0 ? words.added : words.removed)(greeting(m.first_name), facts.creditType === 'addon' ? words.addOn(count) : words.session(count), m.name)
  // Credits that won't renew (the membership is ending, or a payment is owed) are told of with the day they go.
  const sessions = now.is_unlimited
    ? [words.unlimited]
    : now.sessions === null || !now.until
      ? []
      : [now.sessions === 0 ? words.noSessions : now.renews ? words.sessionsLeft(now.sessions) : DUE_WORDS.planChange.sessions(now.sessions, yearDayLine(now.until))]
  const addOns =
    now.addons > 0 ? [m.is_herd ? words.addOnsLeft(now.addons) : words.addOnsLocked(now.addons)] : facts.creditType === 'addon' || (m.is_herd && m.addons_included > 0) ? [words.noAddOns] : []
  const lines = [...sessions, ...addOns]
  const renewing = now.renews && now.until && (now.is_unlimited === false || m.addons_included > 0)
  return made(to, words.subject, {
    site: config.site,
    preview: intro,
    title: words.title,
    paragraphs: [intro],
    sections: [...(lines.length > 0 ? [{ label: words.youNowHave, lines }] : []), ...(renewing && now.until ? [{ label: words.whenTheyRenew, lines: [words.renewOn(yearDayLine(now.until))] }] : [])],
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
SELECT c.first_name, (c.closed_at IS NOT NULL) AS closed, NULL::text AS order_number, ${SESSION_NAME_SQL} AS title, ${londonIso('s.start_time')} AS starts_at,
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
  membership_plan_changed: planChanged,
  membership_plan_change_scheduled: planChangeScheduled,
  membership_plan_change_undone: planChangeUndone,
  membership_credits_adjusted: creditsAdjusted,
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
