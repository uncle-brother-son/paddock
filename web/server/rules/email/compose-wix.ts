// Brief W110 (item 7): the emails to the members and pass holders who came from Wix (wix-emails.ts queues them), made as they
// are sent, from the database as it is then. Each uses the generic email (lib/email/generic-email.tsx), as every other.
// Brief W113: the words are the client's.
import 'server-only'
import { createElement } from 'react'
import type { Queryable } from '@/server/db'
import { RENEWAL_BILLING_SQL, RENEWAL_PRICE_SQL } from '@/server/rules/memberships/renews-on-sql'
import { CARD_BY_SQL, NO_CARD_SINCE_SQL, WAITING_SQL } from '@/server/rules/memberships/waiting-sql'
import { yearDayLine } from '@/lib/dates'
import { GenericEmail, type EmailParagraph, type GenericEmailProps } from '@/lib/email/generic-email'
import { pounds } from '@/lib/shop/money'
import { greeting, rendered, type Composed, type EmailConfig } from './compose-parts'
import type { OutboxRow } from './outbox'

const bold = (words: string) => ({ bold: words })
const sessions = (count: number): string => (count === 1 ? '1 session' : `${count} sessions`)

/** A Core plan costs what the member paid on Wix, so its price isn't called new. */
const atPrice = (core: boolean): string => (core ? ', at ' : ', at the new price of ')

/** W113: the words the client approved (17 Dec 2026). Those marked "not in the brief" are for cases it gives none for. */
export const WIX_WORDS = {
  membership: {
    subject: 'Your Paddock membership has moved to our new website',
    hi: (name: string) => `Hi ${name},`,
    moved: 'We’ve moved to a new website, and your membership has come with us.',
    /** `everySession`: an All-Access plan. A Core plan's sessions can't be used at peak times, so it isn't told "any session, any day" either. */
    nowOn: (plan: string, monthly: number | null, everySession: boolean): EmailParagraph => [
      'You’re now on ',
      bold(plan),
      `, which gives you ${monthly === null ? 'unlimited sessions' : sessions(monthly)} a month${everySession ? ' on any session, any day, including peak times' : ''}.`,
    ],
    /** `left` null: unlimited. */
    left: (left: number | null): EmailParagraph => ['You have ', bold(left === null ? 'unlimited sessions' : `${sessions(left)} left`), ' this month.'],
    nextPayment: (day: string, price: string, core: boolean): EmailParagraph => ['Your next payment is on ', bold(day), atPrice(core), bold(price), '.'],
    /** Not in the brief: the payment's day had gone by, or was today, when this was sent. */
    paymentWasDue: (day: string, price: string, core: boolean): EmailParagraph => ['Your payment was due on ', bold(day), atPrice(core), bold(price), '.'],
    paymentDueToday: (day: string, price: string, core: boolean): EmailParagraph => ['Your payment is due today, ', bold(day), atPrice(core), bold(price), '.'],
    price: (amount: string, billing: string) => `${amount} a ${billing === 'yearly' ? 'year' : 'month'}`,
    whyCard: (day: string) => `Because we’ve changed payment systems, we couldn’t bring your card details across. Please add a card before ${day} to keep your membership going.`,
    /** Not in the brief. `by`: the last day a card keeps it (W110b), as the account says. */
    whyCardLate: (by: string, amount: string) =>
      `Because we’ve changed payment systems, we couldn’t bring your card details across. Please add a card by ${by} to keep your membership going. We’ll take the ${amount} when you do.`,
    button: 'Add your card',
    signIn: 'To sign in, just enter your email address and we’ll send you a code. There’s no password to remember.',
    choices: (day: string) =>
      `You can switch to a different plan from your account at any time before ${day}, free of charge, including our lower-priced Core plans. If you’d rather not continue, you can cancel before ${day} and you won’t be charged. Any questions, just reply to this email.`,
    /** Not in the brief. */
    choicesLate:
      'You can switch to a different plan from your account before you add your card, free of charge, including our lower-priced Core plans. If you’d rather not continue, you can cancel before you add your card and you won’t be charged. Any questions, just reply to this email.',
    /** Not in the brief: one already cancelled on Wix, which needs no card. */
    ends: (day: string): EmailParagraph => ['Your membership ends on ', bold(day), ', and there’s nothing more to pay.'],
    viewButton: 'View your membership',
    questions: 'Any questions, just reply to this email.',
    bye: 'See you soon, The Paddock',
  },
  reminder: {
    subject: (day: string) => `Add a card to keep your membership (due ${day})`,
    title: 'Add a card to keep your membership',
    body: (name: string, amount: string, day: string) =>
      `Hi ${name}, your next membership payment of ${amount} is due on ${day}, and we don’t have a card for you yet. Add one now to keep your sessions going.`,
    button: 'Add your card',
  },
  pass: {
    subject: 'Your Paddock sessions have moved to our new website',
    hi: (name: string) => `Hi ${name},`,
    moved: 'We’ve moved to a new website, and your session pass has come with us.',
    left: (left: number, day: string): EmailParagraph => ['You have ', bold(`${sessions(left)} left`), ', to use by ', bold(day), ', on any session.'],
    signIn: 'Sign in with your email address to book. We’ll send you a code, so there’s no password to remember.',
    button: 'Book a session',
  },
} as const

/** Sentences that make one paragraph, a space between them. */
const together = (...parts: EmailParagraph[]): EmailParagraph => parts.flatMap((part, index) => [...(index > 0 ? [' '] : []), ...(typeof part === 'string' ? [part] : part)])

const skip = (reason: string): Composed => ({ kind: 'skip', reason })
const TODAY = "(now() AT TIME ZONE 'Europe/London')::date"

const made = async (to: string, subject: string, props: GenericEmailProps): Promise<Composed> => ({
  kind: 'email',
  email: { to, subject, ...(await rendered(createElement(GenericEmail, props))), attachments: [] },
})

const MEMBER_SQL = `
SELECT mp.name, c.first_name, (c.closed_at IS NOT NULL) AS closed, ${WAITING_SQL('m')} AS waiting, (m.subscription_status = 'past_due') AS overdue, mp.is_unlimited, COALESCE(mp.sessions_included, 0) AS sessions_included, COALESCE(mp.level = 'all_access', false) AS all_access, COALESCE(mp.level = 'core', false) AS core,
       (m.subscription_status = 'active' AND m.cancel_effective_date >= ${TODAY}) AS ending, (m.cancel_effective_date)::text AS last_day,
       m.next_renewal_date::text AS renewal, (m.next_renewal_date - ${TODAY})::int AS days, ${RENEWAL_PRICE_SQL('m')} AS price, ${RENEWAL_BILLING_SQL('m')} AS renewal_billing,
       (SELECT p.credits_remaining FROM membership_current_credits p WHERE p.membership_id = m.id) AS sessions_left,
       ${CARD_BY_SQL(`COALESCE(${NO_CARD_SINCE_SQL('m')}, now())`)}::text AS card_by
  FROM customer_memberships m
  JOIN membership_plans mp ON mp.id = m.plan_id
  JOIN customers c ON c.id = m.customer_id
 WHERE m.id = $1::uuid`

interface MemberRow {
  name: string
  first_name: string | null
  closed: boolean
  waiting: boolean
  overdue: boolean
  ending: boolean | null
  is_unlimited: boolean
  sessions_included: number
  all_access: boolean
  core: boolean
  last_day: string | null
  renewal: string
  days: number
  price: string
  /** W96: how often it is paid from that payment on: a move to yearly waits for it. */
  renewal_billing: string
  sessions_left: number | null
  /** W110b: the last day a card keeps it: its three days' own, or, before they start, what they would be from now. */
  card_by: string
}

async function memberOf(db: Queryable, row: OutboxRow): Promise<{ m: MemberRow; to: string } | Composed> {
  if (!row.subject_id || !row.recipient) return skip('no_row')
  const [m] = await db.query<MemberRow>(MEMBER_SQL, [row.subject_id])
  if (!m) return skip('membership_gone')
  if (m.closed) return skip('account_closed')
  return { m, to: row.recipient }
}

/** The membership has moved: what it is, the sessions left, and the card its next payment needs. One that is ending needs none. */
export async function wixMembership(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  const found = await memberOf(db, row)
  if (!('m' in found)) return found
  const { m, to } = found
  if (!m.waiting && !m.ending) return skip('card_added')
  const words = WIX_WORDS.membership
  const last = m.ending && m.last_day ? m.last_day : null
  // Its payment day has come (W110b: that day itself too): a card added now pays it (memberships/waiting-for-card.ts).
  const late = m.waiting && (m.overdue || m.days <= 0)
  const day = yearDayLine(m.renewal)
  const price = words.price(pounds(m.price), m.renewal_billing)
  const payment = !late ? words.nextPayment(day, price, m.core) : m.days === 0 ? words.paymentDueToday(day, price, m.core) : words.paymentWasDue(day, price, m.core)
  // Late, the month it paid for has gone by: no sessions are said to be left of it.
  const left = late || (!m.is_unlimited && m.sessions_left === null) ? [] : [words.left(m.is_unlimited ? null : m.sessions_left)]
  return made(to, words.subject, {
    site: config.site,
    preview: words.moved,
    title: words.subject,
    paragraphs: [
      words.hi(greeting(m.first_name)),
      together(words.moved, words.nowOn(m.name, m.is_unlimited ? null : m.sessions_included, m.all_access)),
      together(...left, last ? words.ends(yearDayLine(last)) : payment),
      ...(last ? [] : [late ? words.whyCardLate(yearDayLine(m.card_by), pounds(m.price)) : words.whyCard(day)]),
    ],
    button: { label: last ? words.viewButton : words.button, href: `${config.site}/account/membership` },
    afterButton: [words.signIn, last ? words.questions : late ? words.choicesLate : words.choices(day), words.bye],
    // Its own words ask for the reply.
    help: false,
  })
}

/** Still no card, three days before the payment or on the day. Not once the day has gone by, nor once it has one. */
export async function wixCardReminder(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  const found = await memberOf(db, row)
  const facts = row.details.cardReminder
  if (!('m' in found)) return found
  if (!facts) return skip('no_row')
  const { m, to } = found
  if (!m.waiting) return skip('card_added')
  if (m.renewal !== facts.on) return skip('date_changed')
  if (m.days < 0) return skip('too_late')
  const words = WIX_WORDS.reminder
  const day = yearDayLine(m.renewal)
  const body = words.body(greeting(m.first_name), pounds(m.price), day)
  return made(to, words.subject(day), {
    site: config.site,
    preview: body,
    title: words.title,
    paragraphs: [body],
    button: { label: words.button, href: `${config.site}/account/membership` },
  })
}

const PASS_SQL = `
SELECT c.first_name, (c.closed_at IS NOT NULL) AS closed, p.sessions_remaining, p.expiry_date::text AS expiry, (p.expiry_date >= ${TODAY}) AS in_date
  FROM customer_session_passes p
  JOIN customers c ON c.id = p.customer_id
 WHERE p.id = $1::uuid`

/**
 * A pass has moved: the sessions left and the day they are good until. It isn't called by our pass's name, whose own number
 * of sessions may not be the number it was bought with (Wix's 2 Session Package).
 */
export async function wixPass(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  if (!row.subject_id || !row.recipient) return skip('no_row')
  const [p] = await db.query<{ first_name: string | null; closed: boolean; sessions_remaining: number; expiry: string; in_date: boolean }>(PASS_SQL, [row.subject_id])
  if (!p) return skip('pass_gone')
  if (p.closed) return skip('account_closed')
  if (p.sessions_remaining <= 0 || !p.in_date) return skip('no_sessions_left')
  const words = WIX_WORDS.pass
  return made(row.recipient, words.subject, {
    site: config.site,
    preview: words.moved,
    title: words.subject,
    paragraphs: [words.hi(greeting(p.first_name)), together(words.moved, words.left(p.sessions_remaining, yearDayLine(p.expiry))), words.signIn],
    button: { label: words.button, href: `${config.site}/book` },
  })
}
