// Brief W110 (item 7): the emails to the members and pass holders who came from Wix (wix-emails.ts queues them), made as they
// are sent, from the database as it is then. Each uses the generic email (lib/email/generic-email.tsx), as every other. The
// words are placeholders: the lead writes the final ones for Wayne.
import 'server-only'
import { createElement } from 'react'
import type { Queryable } from '@/server/db'
import { RENEWAL_PLAN_NAME_SQL, RENEWAL_PRICE_SQL } from '@/server/rules/memberships/renews-on-sql'
import { CARD_BY_SQL, NO_CARD_SINCE_SQL, WAITING_SQL } from '@/server/rules/memberships/waiting-sql'
import { yearDayLine } from '@/lib/dates'
import { GenericEmail, type GenericEmailProps } from '@/lib/email/generic-email'
import { pounds } from '@/lib/shop/money'
import { greeting, rendered, type Composed, type EmailConfig } from './compose-parts'
import type { OutboxRow } from './outbox'

/** Placeholders, every one: the lead writes the final words. */
export const WIX_WORDS = {
  membership: {
    subject: 'Your membership has moved to our new website',
    intro: (name: string, plan: string) => `Hi ${name}, we have a new website and your membership has moved to it. It’s now called ${plan}.`,
    yourMembership: 'Your membership:',
    sessionsLeft: (left: number, until: string) => `${left === 1 ? '1 session' : `${left} sessions`} left until ${until}`,
    unlimited: 'Unlimited sessions',
    nextPayment: (day: string) => `Next payment: ${day}`,
    paymentDue: (day: string) => `Payment due: ${day}`,
    price: (amount: string) => `${amount} a month`,
    ends: (day: string) => `Your membership ends on ${day}. There’s nothing more to pay.`,
    addCard: 'Add your card:',
    whyCard: (day: string) => `We can’t move your card from our old website. Please add it in your account before ${day}. We won’t take anything before that day.`,
    /** The payment's day had come before this could be sent. W110b: with the last day a card keeps it, as the account says. */
    whyCardLate: (amount: string, by: string) =>
      `We can’t move your card from our old website, so we haven’t been able to take this payment. We still need a card for your membership. Add one by ${by} to keep it. We’ll take the ${amount} when you do, and your membership carries on.`,
    signIn: 'How to sign in:',
    byCode: 'Sign in with this email address and we’ll send you a code. There’s no password.',
    cancel: 'You can cancel any time before then in your account.',
    button: 'Add your card',
    viewButton: 'View your membership',
  },
  reminder: {
    subject: (day: string) => `Add a card before ${day} to keep your membership`,
    title: 'We still need a card for your membership',
    intro: (name: string, plan: string, amount: string, day: string) => `Hi ${name}, your next ${plan} membership payment of ${amount} is on ${day}, and you haven’t added a card to our new website yet.`,
    todaySubject: 'Your membership payment is due today',
    todayIntro: (name: string, plan: string, amount: string) => `Hi ${name}, your ${plan} membership payment of ${amount} is due today, and you haven’t added a card to our new website yet.`,
    whatToDo: 'What to do:',
    add: 'Add your card in your account and your membership carries on as it is.',
    without: 'Without a card, sessions you’ve booked with your membership after that day will need paying for, and your membership ends three days later.',
    cancel: 'If you don’t want to carry on, you can cancel in your account before then.',
    button: 'Add your card',
  },
  pass: {
    subject: 'Your sessions have moved to our new website',
    intro: (name: string) => `Hi ${name}, we have a new website and the sessions you’ve already paid for have moved to it.`,
    yourSessions: 'Your sessions:',
    left: (left: number) => `${left === 1 ? '1 session' : `${left} sessions`} left`,
    useBy: (left: number, day: string) => `Use ${left === 1 ? 'it' : 'them'} by ${day}`,
    signIn: 'How to use them:',
    howTo: 'Sign in on our website with this email address and we’ll send you a code. There’s no password. Then book a session and choose to pay with your pass.',
    button: 'Book a session',
  },
} as const

const skip = (reason: string): Composed => ({ kind: 'skip', reason })
const TODAY = "(now() AT TIME ZONE 'Europe/London')::date"

const made = async (to: string, subject: string, props: GenericEmailProps): Promise<Composed> => ({
  kind: 'email',
  email: { to, subject, ...(await rendered(createElement(GenericEmail, props))), attachments: [] },
})

const MEMBER_SQL = `
SELECT mp.name, c.first_name, (c.closed_at IS NOT NULL) AS closed, ${WAITING_SQL('m')} AS waiting, (m.subscription_status = 'past_due') AS overdue, mp.is_unlimited,
       (m.subscription_status = 'active' AND m.cancel_effective_date >= ${TODAY}) AS ending, (m.cancel_effective_date)::text AS last_day,
       m.next_renewal_date::text AS renewal, (m.next_renewal_date - ${TODAY})::int AS days, ${RENEWAL_PRICE_SQL('m')} AS price, ${RENEWAL_PLAN_NAME_SQL('m')} AS renews_as,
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
  last_day: string | null
  renewal: string
  days: number
  price: string
  /** W96: the plan that payment is for: the one they have, or the one they go to with it. */
  renews_as: string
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
  const intro = words.intro(greeting(m.first_name), m.name)
  const until = m.ending && m.last_day ? m.last_day : m.renewal
  // Its payment day has come (W110b: that day itself too): a card added now pays it (memberships/waiting-for-card.ts).
  const late = m.waiting && (m.overdue || m.days <= 0)
  const sessions = late ? [] : m.is_unlimited ? [words.unlimited] : m.sessions_left === null ? [] : [words.sessionsLeft(m.sessions_left, yearDayLine(until))]
  const account = `${config.site}/account/membership`
  return made(to, words.subject, {
    site: config.site,
    preview: intro,
    title: words.subject,
    paragraphs: [intro],
    sections: [
      { label: words.yourMembership, name: m.name, lines: [...sessions, ...(m.waiting ? [late ? words.paymentDue(yearDayLine(m.renewal)) : words.nextPayment(yearDayLine(m.renewal)), words.price(pounds(m.price))] : [words.ends(yearDayLine(until))])] },
      ...(m.waiting ? [{ label: words.addCard, lines: late ? [words.whyCardLate(pounds(m.price), yearDayLine(m.card_by))] : [words.whyCard(yearDayLine(m.renewal)), words.cancel] }] : []),
      { label: words.signIn, lines: [words.byCode] },
    ],
    button: { label: m.waiting ? words.button : words.viewButton, href: account },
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
  const today = m.days === 0
  const intro = today ? words.todayIntro(greeting(m.first_name), m.renews_as, pounds(m.price)) : words.intro(greeting(m.first_name), m.renews_as, pounds(m.price), day)
  return made(to, today ? words.todaySubject : words.subject(day), {
    site: config.site,
    preview: intro,
    title: today ? words.todaySubject : words.title,
    paragraphs: [intro],
    sections: [{ label: words.whatToDo, lines: [words.add, words.without, ...(today ? [] : [words.cancel])] }],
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
  const intro = words.intro(greeting(p.first_name))
  return made(row.recipient, words.subject, {
    site: config.site,
    preview: intro,
    title: words.subject,
    paragraphs: [intro],
    sections: [
      { label: words.yourSessions, lines: [words.left(p.sessions_remaining), words.useBy(p.sessions_remaining, yearDayLine(p.expiry))] },
      { label: words.signIn, lines: [words.howTo] },
    ],
    button: { label: words.button, href: `${config.site}/book` },
  })
}
