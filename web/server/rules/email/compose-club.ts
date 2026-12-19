// Brief W104 (items 15 to 17): the club's own emails that club-emails.ts puts in the outbox, made as they are sent: the next
// day's summary, something that needs a person, and a new private hire or event booking. Each uses the generic email
// (lib/email/generic-email.tsx) with no help line, as the new order to fulfil does, and goes to STAFF_ORDERS_EMAIL. The
// words are drafts for Wayne and the club. An alert says what the staff app's own list says (orders/stuck-list.ts), and
// is ended with nothing sent when the problem has gone by the time it is made.
import 'server-only'
import { createElement } from 'react'
import type { Queryable } from '@/server/db'
import { ADDON_ORDER_SQL } from '@/server/rules/catalog/addon-order'
import { EXTRA_WAIVER_OUTSTANDING_SQL, STANDARD_WAIVER_OUTSTANDING_SQL } from '@/server/rules/events/attendance'
import { CHANGED_ELSEWHERE } from '@/server/rules/orders/changed-elsewhere'
import { stuckList } from '@/server/rules/orders/stuck-list'
import { SESSION_NAME_SQL } from '@/server/rules/sessions/session-name'
import { londonIso } from '@/server/rules/shop/events'
import { withinLondonDaysSql } from '@/server/rules/time/london-day-sql'
import { atLine, dayLine, whenLine, yearDayLine } from '@/lib/dates'
import { GenericEmail, type GenericEmailProps } from '@/lib/email/generic-email'
import { pounds } from '@/lib/shop/money'
import { ORDER_STUCK_MINUTES, OVERDUE_SQL, type AlertFacts } from './club-emails'
import { momentLine, rendered, sessionName, type Composed, type EmailConfig } from './compose-parts'
import { emailNotSentWords, type GivenUpEmail, type OutboxRow } from './outbox'

const people = (count: number): string => (count === 1 ? '1 person' : `${count} people`)
const places = (count: number): string => (count === 1 ? '1 place' : `${count} places`)

/** Drafts for Wayne and the club, every one. */
export const CLUB_WORDS = {
  summary: {
    subject: (day: string, today: boolean) => `${today ? 'Today' : 'Tomorrow'} at The Paddock: ${day}`,
    title: (day: string) => day,
    nothing: (today: boolean) => `Nothing booked ${today ? 'today' : 'tomorrow'}.`,
    intro: (today: boolean, sessions: number, guests: number, events: number) =>
      `${today ? 'Today' : 'Tomorrow'}: ${[
        ...(sessions > 0 ? [`${sessions === 1 ? '1 session' : `${sessions} sessions`} with ${people(guests)} booked`] : []),
        ...(events > 0 ? [events === 1 ? '1 event' : `${events} events`] : []),
      ].join(', and ')}.`,
    session: (time: string, name: string, isPrivate: boolean) => `${time} - ${name} (${isPrivate ? 'private' : 'public'}):`,
    event: (time: string, name: string) => `${time} - ${name} (event):`,
    booking: (who: string, count: string, toPay: boolean) => `${who} - ${count}${toPay ? ' - payment needed' : ''}`,
    coming: (names: string) => `Coming: ${names}`,
    noneBooked: 'Nobody booked yet',
    addOns: 'Add-ons to get ready:',
    addOn: (count: number, name: string) => `${count} x ${name}`,
    unsigned: 'Still to sign their waiver:',
    unsignedPerson: (name: string, time: string, bookedBy: string | null) => `${name} - ${time}${bookedBy ? ` - booked by ${bookedBy}` : ''}`,
  },
  alert: {
    subject: (what: string, again: boolean) => `${again ? 'Still needs attention' : 'Needs attention'}: ${what}`,
    again: 'We’ve already told you about this, and it’s still open. This is the only reminder.',
    whatToDo: 'What to do:',
    overdue: {
      what: 'a membership payment is overdue',
      intro: (who: string, plan: string, amount: string | null, day: string) => `${who}’s ${plan} membership payment${amount ? ` of ${amount}` : ''} was due on ${day} and hasn’t been paid.`,
      toDo: 'Stripe keeps trying the card, and we email them each time it fails if we have an address for them. Find them on the Customers page of the staff app if you want to get in touch or try the payment again.',
    },
    orderStuck: {
      what: (orderNumber: string) => `order ${orderNumber} is waiting for its payment`,
      intro: (orderNumber: string, who: string, amount: string) => `Order ${orderNumber} for ${who} (${amount}) has been waiting for its payment for over an hour.`,
      toDo: 'It’s on the Orders page of the staff app.',
    },
    readerRefund: {
      what: 'a payment needs refunding by hand',
      intro: 'A payment was taken for something that wasn’t completed, and it couldn’t be refunded automatically.',
      toDo: 'It’s on the Orders page of the staff app.',
    },
    webhookError: {
      what: 'messages from Stripe are failing',
      intro: (count: number, since: string) => `The booking system couldn’t take in ${count === 1 ? '1 message' : `${count} messages`} from Stripe. The oldest came in at ${since}.`,
      toDo: 'Tell Uncle Brother Son, who look after the booking system. Until it’s fixed, members’ payment dates, credits and bookings may be out of date in the staff app. Please don’t change memberships by hand to work round it.',
    },
    webhookQuiet: {
      what: 'messages from Stripe have stopped',
      intro: (since: string | null) => `${since ? `Nothing has arrived from Stripe since ${since}` : 'Nothing has ever arrived from Stripe'}, and at least one membership payment should have come in since then.`,
      toDo: 'Tell Uncle Brother Son, who look after the booking system. Until it’s fixed, membership payments won’t show in the staff app.',
    },
    emailGivenUp: { what: 'an email couldn’t be sent' },
  },
  newBooking: {
    privateSubject: (when: string) => `New private hire: ${when}`,
    eventSubject: (event: string) => `New event booking: ${event}`,
    privateTitle: 'New private hire',
    eventTitle: 'New event booking',
    privateIntro: (who: string, count: string) => `${who} has booked a private session for ${count}.`,
    eventIntro: (who: string, count: string) => `${who} has booked ${count}.`,
    session: 'The session:',
    event: 'The event:',
    bookedBy: 'Booked by:',
    addOns: 'Add-ons:',
    toPay: 'It still needs paying for.',
  },
} as const

const skip = (reason: string): Composed => ({ kind: 'skip', reason })
const NO_ADDRESS: Composed = { kind: 'fault', error: 'STAFF_ORDERS_EMAIL is not set: the club’s address for its own emails is missing.', retry: true }

const made = async (config: EmailConfig, subject: string, props: Omit<GenericEmailProps, 'site' | 'help'>): Promise<Composed> =>
  config.staffAddress
    ? { kind: 'email', email: { to: config.staffAddress, subject, ...(await rendered(createElement(GenericEmail, { ...props, site: config.site, help: false }))), attachments: [] } }
    : NO_ADDRESS

// --- Item 15: the next day

const CLOCK = (column: string): string => `to_char(${column} AT TIME ZONE 'UTC', 'HH24:MI')`
/** A booking that is happening: paid for, or still to be. A checkout not finished, or one cancelled, isn't. */
const HAPPENING = `b.status NOT IN ('pending', 'cancelled')`

const DAY_BOOKINGS_SQL = `
SELECT s.id AS session_id, ${CLOCK('s.start_time')} AS time, ${SESSION_NAME_SQL} AS service, (s.type = 'private') AS private, btrim(c.first_name || ' ' || c.last_name) AS who, b.party_size AS people,
       (b.status = 'payment_needed') AS to_pay
  FROM bookings b
  JOIN sessions s ON s.id = b.session_id
  JOIN service_types st ON st.id = s.service_type_id
  JOIN customers c ON c.id = b.customer_id
 WHERE ${withinLondonDaysSql('s.start_time', '$1', '$1')} AND ${HAPPENING}
 ORDER BY s.start_time, st.name, s.id, b.created_at, b.id`
const DAY_ADD_ONS_SQL = `
SELECT a.name, sum(x.quantity)::int AS count
  FROM addon_order_lines x
  JOIN bookings b ON b.id = x.booking_id
  JOIN sessions s ON s.id = b.session_id
  JOIN addons a ON a.id = x.addon_id
 WHERE ${withinLondonDaysSql('s.start_time', '$1', '$1')} AND ${HAPPENING} AND x.removed_at IS NULL
 GROUP BY a.id, a.name
 ORDER BY ${ADDON_ORDER_SQL}`
/** Every event of the day, with nobody booked too. One row a booking (or one with none), its people named. */
const DAY_EVENTS_SQL = `
SELECT e.id AS event_id, ${CLOCK('e.starts_at')} AS time, e.name AS event, btrim(c.first_name || ' ' || c.last_name) AS who, eb.places,
       ARRAY(SELECT btrim(ea.name) FROM event_attendees ea WHERE ea.event_booking_id = eb.id AND ea.cancelled_at IS NULL ORDER BY ea.attendee_type, ea.created_at, ea.id) AS names
  FROM events e
  LEFT JOIN event_bookings eb ON eb.event_id = e.id AND eb.status = 'confirmed'
  LEFT JOIN customers c ON c.id = eb.customer_id
 WHERE ${withinLondonDaysSql('e.starts_at', '$1', '$1')} AND e.cancelled_at IS NULL AND (e.active OR eb.id IS NOT NULL)
 ORDER BY e.starts_at, e.name, e.id, eb.created_at, eb.id`
const DAY_UNSIGNED_SQL = `
SELECT btrim(bg.guest_name) AS name, ${CLOCK('s.start_time')} AS time, CASE WHEN bg.guest_type <> 'account_holder' THEN btrim(c.first_name || ' ' || c.last_name) END AS booked_by, s.start_time AS at
  FROM booking_guests bg
  JOIN bookings b ON b.id = bg.booking_id
  JOIN sessions s ON s.id = b.session_id
  JOIN customers c ON c.id = b.customer_id
 WHERE ${withinLondonDaysSql('s.start_time', '$1', '$1')} AND ${HAPPENING} AND bg.waiver_accepted IS NOT TRUE
UNION ALL
SELECT btrim(ea.name), ${CLOCK('e.starts_at')}, CASE WHEN ea.attendee_type <> 'account_holder' THEN btrim(c.first_name || ' ' || c.last_name) END, e.starts_at
  FROM event_attendees ea
  JOIN event_bookings eb ON eb.id = ea.event_booking_id
  JOIN events e ON e.id = eb.event_id
  JOIN customers c ON c.id = eb.customer_id
 WHERE ${withinLondonDaysSql('e.starts_at', '$1', '$1')} AND e.cancelled_at IS NULL AND eb.status = 'confirmed' AND ea.cancelled_at IS NULL
   AND (${STANDARD_WAIVER_OUTSTANDING_SQL} OR ${EXTRA_WAIVER_OUTSTANDING_SQL})
 ORDER BY at, name`

/** Rows in the order read, gathered under `key`. */
function gathered<T>(rows: readonly T[], key: (row: T) => string): T[][] {
  const groups = new Map<string, T[]>()
  for (const row of rows) groups.set(key(row), [...(groups.get(key(row)) ?? []), row])
  return [...groups.values()]
}

async function dailySummary(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  const day = row.details.summary?.day
  if (!day) return skip('no_row')
  const [now] = await db.query<{ today: boolean; past: boolean }>("SELECT ($1::date = (now() AT TIME ZONE 'Europe/London')::date) AS today, ($1::date < (now() AT TIME ZONE 'Europe/London')::date) AS past", [day])
  if (!now || now.past) return skip('too_late')
  const bookings = await db.query<{ session_id: string; time: string; service: string; private: boolean; who: string; people: number; to_pay: boolean }>(DAY_BOOKINGS_SQL, [day])
  const addOns = await db.query<{ name: string; count: number }>(DAY_ADD_ONS_SQL, [day])
  const events = await db.query<{ event_id: string; time: string; event: string; who: string | null; places: number | null; names: string[] }>(DAY_EVENTS_SQL, [day])
  const unsigned = await db.query<{ name: string; time: string; booked_by: string | null }>(DAY_UNSIGNED_SQL, [day])
  const words = CLUB_WORDS.summary
  const sessions = gathered(bookings, (booking) => booking.session_id)
  const gatherings = gathered(events, (event) => event.event_id)
  const intro =
    sessions.length + gatherings.length === 0
      ? words.nothing(now.today)
      : words.intro(now.today, sessions.length, bookings.reduce((total, booking) => total + booking.people, 0), gatherings.length)
  return made(config, words.subject(dayLine(day), now.today), {
    preview: intro,
    title: words.title(dayLine(day)),
    paragraphs: [intro],
    sections: [
      ...sessions.flatMap((group) => {
        const [first] = group
        return first ? [{ label: words.session(first.time, first.service, first.private), lines: group.map((booking) => words.booking(booking.who, people(booking.people), booking.to_pay)) }] : []
      }),
      ...gatherings.flatMap((group) => {
        const [first] = group
        if (!first) return []
        const booked = group.filter((booking) => booking.places !== null)
        const lines = booked.flatMap((booking) => [words.booking(booking.who ?? '', places(booking.places ?? 0), false), ...(booking.names.length > 0 ? [words.coming(booking.names.join(', '))] : [])])
        return [{ label: words.event(first.time, first.event), lines: lines.length > 0 ? lines : [words.noneBooked] }]
      }),
      ...(addOns.length > 0 ? [{ label: words.addOns, lines: addOns.map((addOn) => words.addOn(addOn.count, addOn.name)) }] : []),
      ...(unsigned.length > 0 ? [{ label: words.unsigned, lines: unsigned.map((person) => words.unsignedPerson(person.name, person.time, person.booked_by)) }] : []),
    ],
  })
}

// --- Item 16: something that needs a person

const OVERDUE_MEMBER_SQL = `
SELECT btrim(c.first_name || ' ' || c.last_name) AS who, mp.name AS plan, m.next_renewal_date::text AS due,
       (CASE WHEN m.billing_frequency = 'yearly' THEN mp.price_yearly ELSE mp.price_monthly END)::numeric(10,2)::text AS price
  FROM customer_memberships m
  JOIN membership_plans mp ON mp.id = m.plan_id
  JOIN customers c ON c.id = m.customer_id
 WHERE m.id = $1::uuid AND m.next_renewal_date = $2::date AND ${OVERDUE_SQL}`
const LAST_NOTICE_SQL = `SELECT (max(received_at) < now() - interval '1 day') IS NOT FALSE AS quiet FROM stripe_webhook_events`
const GIVEN_UP_EMAIL_SQL = 'SELECT kind, recipient, attempts, last_error FROM email_outbox WHERE id = $1::uuid AND given_up_at IS NOT NULL'

/** What an alert says: in short for its subject, then in full. Null: it is no longer so. */
async function problemNow(db: Queryable, facts: AlertFacts): Promise<{ what: string; intro: string; toDo: string[] } | null> {
  const words = CLUB_WORDS.alert
  switch (facts.problem) {
    case 'membership_overdue': {
      const [id, due] = facts.id.split(':')
      const [m] = await db.query<{ who: string; plan: string; due: string; price: string | null }>(OVERDUE_MEMBER_SQL, [id ?? '', due ?? ''])
      return m ? { what: words.overdue.what, intro: words.overdue.intro(m.who, m.plan, m.price ? pounds(m.price) : null, yearDayLine(m.due)), toDo: [words.overdue.toDo] } : null
    }
    case 'order_stuck': {
      const item = (await stuckList(db, { olderThanMinutes: ORDER_STUCK_MINUTES })).checkout.find((order) => order.orderId === facts.id && order.reason !== CHANGED_ELSEWHERE)
      if (!item) return null
      const number = item.orderNumber ?? ''
      return { what: words.orderStuck.what(number), intro: words.orderStuck.intro(number, item.customerName, pounds(item.amount.toFixed(2))), toDo: [item.words, words.orderStuck.toDo] }
    }
    case 'reader_refund': {
      const item = (await stuckList(db)).refunds.find((refund) => refund.paymentIntentId === facts.id && refund.state === 'failed')
      return item ? { what: words.readerRefund.what, intro: words.readerRefund.intro, toDo: [item.words, words.readerRefund.toDo] } : null
    }
    case 'webhook_error': {
      const { webhook } = await stuckList(db)
      return webhook && webhook.oldestAt ? { what: words.webhookError.what, intro: words.webhookError.intro(webhook.count, atLine(webhook.oldestAt)), toDo: [words.webhookError.toDo] } : null
    }
    case 'webhook_quiet': {
      const [last] = await db.query<{ quiet: boolean }>(LAST_NOTICE_SQL)
      return last?.quiet ? { what: words.webhookQuiet.what, intro: words.webhookQuiet.intro(facts.id === 'never' ? null : atLine(facts.id)), toDo: [words.webhookQuiet.toDo] } : null
    }
    case 'email_given_up': {
      const [email] = await db.query<Pick<GivenUpEmail, 'kind' | 'recipient' | 'attempts' | 'last_error'>>(GIVEN_UP_EMAIL_SQL, [facts.id])
      return email ? { what: words.emailGivenUp.what, intro: emailNotSentWords(email), toDo: [] } : null
    }
  }
}

async function staffAlert(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  const facts = row.details.alert
  if (!facts) return skip('no_row')
  const problem = await problemNow(db, facts)
  if (!problem) return skip('sorted')
  const words = CLUB_WORDS.alert
  const subject = words.subject(problem.what, facts.again)
  return made(config, subject, {
    preview: problem.intro,
    title: `${problem.what.charAt(0).toUpperCase()}${problem.what.slice(1)}`,
    paragraphs: [problem.intro, ...(facts.again ? [words.again] : [])],
    sections: problem.toDo.length > 0 ? [{ label: words.whatToDo, lines: problem.toDo }] : [],
  })
}

// --- Item 17: a new private hire or event booking

const NEW_PRIVATE_SQL = `
SELECT btrim(c.first_name || ' ' || c.last_name) AS who, c.email, c.phone, ${SESSION_NAME_SQL} AS what, ${londonIso('s.start_time')} AS starts_at,
       (EXTRACT(EPOCH FROM s.end_time - s.start_time) / 60)::int AS minutes, b.party_size AS count, b.status,
       ARRAY(SELECT sum(x.quantity) || ' x ' || a.name FROM addon_order_lines x JOIN addons a ON a.id = x.addon_id WHERE x.booking_id = b.id AND x.removed_at IS NULL GROUP BY a.id, a.name ORDER BY ${ADDON_ORDER_SQL}) AS add_ons
  FROM bookings b
  JOIN sessions s ON s.id = b.session_id
  JOIN service_types st ON st.id = s.service_type_id
  JOIN customers c ON c.id = b.customer_id
 WHERE b.id = $1::uuid`
const NEW_EVENT_SQL = `
SELECT btrim(c.first_name || ' ' || c.last_name) AS who, c.email, c.phone, e.name AS what, ${londonIso('e.starts_at')} AS starts_at,
       NULL::int AS minutes, eb.places AS count, eb.status, '{}'::text[] AS add_ons
  FROM event_bookings eb
  JOIN events e ON e.id = eb.event_id
  JOIN customers c ON c.id = eb.customer_id
 WHERE eb.id = $1::uuid`

async function staffNewBooking(db: Queryable, row: OutboxRow, config: EmailConfig): Promise<Composed> {
  const of = row.details.newBooking?.of
  if (!row.subject_id || !of) return skip('no_row')
  const [b] = await db.query<{ who: string; email: string | null; phone: string | null; what: string; starts_at: string | null; minutes: number | null; count: number; status: string; add_ons: string[] }>(
    of === 'event' ? NEW_EVENT_SQL : NEW_PRIVATE_SQL,
    [row.subject_id]
  )
  if (!b) return skip('booking_gone')
  if (b.status === 'cancelled') return skip('booking_cancelled')
  const words = CLUB_WORDS.newBooking
  const event = of === 'event'
  const intro = event ? words.eventIntro(b.who, places(b.count)) : words.privateIntro(b.who, people(b.count))
  return made(config, event ? words.eventSubject(b.what) : words.privateSubject(b.starts_at ? whenLine(b.starts_at) : b.what), {
    preview: intro,
    title: event ? words.eventTitle : words.privateTitle,
    paragraphs: [b.status === 'payment_needed' ? `${intro} ${words.toPay}` : intro],
    sections: [
      { label: event ? words.event : words.session, ...sessionName(b.what), lines: [momentLine(b.starts_at, b.minutes), event ? places(b.count) : people(b.count)] },
      ...(b.add_ons.length > 0 ? [{ label: words.addOns, lines: b.add_ons }] : []),
      { label: words.bookedBy, lines: [b.who, b.email, b.phone].filter((line): line is string => Boolean(line?.trim()) && !line?.endsWith('@closed.invalid')) },
    ],
  })
}

/** The kinds made here, and what makes each. */
export const CLUB_COMPOSERS = {
  staff_daily_summary: dailySummary,
  staff_alert: staffAlert,
  staff_new_booking: staffNewBooking,
} as const
