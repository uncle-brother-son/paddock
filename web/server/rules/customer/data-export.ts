// Brief W92o (Q-A8 / WQ244; the W92 account plan's W92o): Download my data: a copy of what the club holds about the
// signed-in customer, emailed to their account's address as two files, one to read and one for a computer (JSON).
//
//  - Asked for by a press, once an hour, counted under the customer's lock from the outbox's own rows (one that couldn't
//    be sent, or was ended with nothing sent, doesn't count), and not for seven days after a change of the account's email
//    (email-wait.ts, WQ254). Its email is queued in the press's transaction and sent straight after it, or within minutes
//    by the schedule.
//  - Made as it is sent (email/compose.ts), from the database as it is then, and kept nowhere: the outbox row holds who
//    asked and the address, never the data. Not sent once the account has closed or has another address.
//  - What is in it is named here, field by field, and nothing else can be: the account's own reads (each limited to this
//    customer, with nothing an unpaid order holds: WQ103), less their ids, and four statements of its own for what no page
//    shows (W103, WQ313: the messages they sent us with the contact form among them, found by the account's email). So there is no staff note or name in it (special requests and cancel reasons are staff's notes: L-A1), no
//    Stripe, Sanity or database id, no gift card's code (L12), and nothing of another customer's. A guest they brought is
//    another person: counted, never named. The file says what it leaves out.
import 'server-only'
import type { AccountExport, AccountExportState, CustomerBooking, CustomerContext, CustomerEventBooking, CustomerMembership, CustomerOrder, CustomerPass } from '@/contracts'
import { paidWords, sessionKindLine } from '@/lib/account/bookings'
import { membershipTitle } from '@/lib/account/membership'
import { orderItemLine, signedPounds, storeCreditWords } from '@/lib/account/orders'
import { ACCOUNT_BOOKINGS_COPY as BOOKINGS, ACCOUNT_DETAILS_COPY as DETAILS, ACCOUNT_MEMBERSHIP_COPY as MEMBERSHIP, ACCOUNT_MONEY_COPY as MONEY, ACCOUNT_ORDERS_COPY as ORDERS } from '@/lib/account/words'
import { CHECKOUT_COPY } from '@/lib/checkout/words'
import { cardWords } from '@/lib/confirmation/order'
import { contactSubjectLabel } from '@/lib/contact/subjects'
import { inLondon, londonDay, orderDayLine, yearDayLine } from '@/lib/dates'
import type { DataFileEntry, DataFileProps } from '@/lib/email/data-file'
import { pounds } from '@/lib/shop/money'
import type { Db, Queryable } from '@/server/db'
import { queueDataExportEmail } from '@/server/rules/email/close-emails'
import { SESSION_NAME_SQL } from '@/server/rules/sessions/session-name'
import { londonIso } from '@/server/rules/shop/events'
import { listCustomerBookings, listCustomerEventBookings, londonIsoOfMoment } from './account-bookings'
import { listCustomerMemberships } from './account-memberships'
import { listCustomerPasses, readCustomerStoreCredit } from './account-money'
import { listCustomerOrders } from './account-orders'
import { inCloseTransaction, notLinked } from './close-press'
import { ACCOUNT_CLOSE_WORDS, closeRefusal, DATA_FILE_WORDS as WORDS } from './close-words'
import { emailWaitUntil } from './email-wait'
import { BOOKING_NOT_UNPAID_SQL, EVENT_BOOKING_NOT_UNPAID_SQL, ORDER_WAS_PAID_SQL } from './sign-in'

// --- Asking for it

/** The latest copy asked for that went or is still to go, and when another can be asked for: an hour after it. */
const LATEST_SQL = `
SELECT ${londonIsoOfMoment('x.created_at')} AS asked_at, x.sent_at IS NOT NULL AS sent,
       CASE WHEN x.created_at > now() - interval '1 hour' THEN ${londonIsoOfMoment("x.created_at + interval '1 hour'")} END AS again_at
  FROM email_outbox x
 WHERE x.kind = 'data_export' AND x.subject_id = $1::uuid AND x.skipped_reason IS NULL AND x.given_up_at IS NULL
 ORDER BY x.created_at DESC, x.id DESC
 LIMIT 1`

async function stateOf(q: Queryable, customerId: string): Promise<AccountExportState> {
  const [latest] = await q.query<{ asked_at: string; sent: boolean; again_at: string | null }>(LATEST_SQL, [customerId])
  return { latest: latest ? { askedAt: latest.asked_at, sent: latest.sent } : null, againAt: latest?.again_at ?? null, waitUntil: await emailWaitUntil(q, customerId) }
}

/** GET /api/v1/customer/export. */
export async function readDataExport(db: Queryable, customer: CustomerContext): Promise<AccountExport> {
  return { email: customer.email.trim(), ...(await stateOf(db, customer.customerId)) }
}

/** POST /api/v1/customer/export. Answers the email's key too, for the route to send once this has committed. */
export async function askForDataExport(db: Db, press: { customer: CustomerContext; pressKey: string }): Promise<{ answer: AccountExportState; emails: string[] }> {
  const { customerId, authUserId } = press.customer
  return inCloseTransaction(db, async (tx) => {
    const [row] = await tx.query<{ email: string; auth_user_id: string | null }>('SELECT email, auth_user_id::text AS auth_user_id FROM customers WHERE id = $1::uuid FOR NO KEY UPDATE', [customerId])
    if (!row || row.auth_user_id !== authUserId) throw notLinked()
    const { againAt, waitUntil } = await stateOf(tx, customerId)
    if (waitUntil !== null) throw closeRefusal('CONFLICT', 'email_changed', ACCOUNT_CLOSE_WORDS.emailChanged(waitUntil))
    if (againAt !== null) throw closeRefusal('RATE_LIMITED', 'too_soon', ACCOUNT_CLOSE_WORDS.exportTooSoon, { againAt })
    const emails = await queueDataExportEmail(tx, customerId, row.email, press.pressKey)
    if (emails.length === 0) throw new Error(`No data email was written for customer ${customerId}.`)
    return { answer: await stateOf(tx, customerId), emails }
  })
}

// --- What is in it

const given = (column: string): string => `NULLIF(btrim(${column}), '')`

interface RecordRow {
  asked_at: string
  first_name: string
  last_name: string
  email: string
  phone: string | null
  date_of_birth: string | null
  line1: string | null
  line2: string | null
  city: string | null
  postcode: string | null
  country: string | null
  card_brand: string | null
  card_last4: string | null
  card_exp_month: number | null
  card_exp_year: number | null
  made_on: string
  email_news: boolean
  text_news_since: string | null
  birthday_treat: boolean
  booking_reminders: boolean
}

/** Their record, less its ids. `$2`: the moment they asked, in London's time as every other. */
const RECORD_SQL = `
SELECT ${londonIsoOfMoment('$2::timestamptz')} AS asked_at, c.first_name, c.last_name, btrim(c.email) AS email, ${given('c.phone')} AS phone, c.date_of_birth::text AS date_of_birth,
       ${given('c.address_line1')} AS line1, ${given('c.address_line2')} AS line2, ${given('c.city')} AS city, ${given('c.postcode')} AS postcode, ${given('c.country')} AS country,
       ${given('c.saved_card_brand')} AS card_brand, ${given('c.saved_card_last4')} AS card_last4, c.saved_card_exp_month AS card_exp_month, c.saved_card_exp_year AS card_exp_year,
       to_char(c.created_at AT TIME ZONE 'Europe/London', 'YYYY-MM-DD') AS made_on,
       COALESCE(c.marketing_consent, false) AS email_news, ${londonIsoOfMoment('c.sms_consent_at')} AS text_news_since,
       COALESCE(c.birthday_marketing_consent, false) AS birthday_treat, c.booking_reminders
  FROM customers c WHERE c.id = $1::uuid`

type Delivery = Partial<Record<'name' | 'line1' | 'line2' | 'city' | 'postcode' | 'country', string | null>>
type Card = Partial<Record<'brand' | 'last4' | 'wallet', string | null>>
interface OrderFactsRow {
  id: string
  promo_code: string | null
  delivery: Delivery | null
  card: Card | null
}

/** What the Orders page leaves out of each paid order: its promo code, where it was posted to, and the card that paid. */
const ORDER_FACTS_SQL = `
SELECT o.id::text AS id, ${given('o.promo_code')} AS promo_code, o.shipping_address AS delivery, o.reader_payment->'card' AS card
  FROM orders o
 WHERE o.customer_id = $1::uuid AND ${ORDER_WAS_PAID_SQL}`

interface WaiverRow {
  /** The club's own (the Sauna & Cold Plunge Disclaimer), or an event's. */
  waiver: 'club' | 'event'
  /** The session or event it was signed for; null: with the account. */
  name: string | null
  starts_at: string | null
  version: string | null
  signed_at: string | null
}

/** Every waiver they signed: with their account, and for their own place at each session and event, oldest first. */
const WAIVERS_SQL = `
SELECT w.waiver, w.name, w.starts_at, w.version, ${londonIsoOfMoment('w.at')} AS signed_at
  FROM (
    SELECT 'club' AS waiver, NULL::text AS name, NULL::text AS starts_at, c.waiver_version AS version, c.waiver_accepted_at AS at, 0 AS sort
      FROM customers c WHERE c.id = $1::uuid AND c.waiver_accepted
    UNION ALL
    SELECT 'club', ${SESSION_NAME_SQL}, ${londonIso('s.start_time')}, bg.waiver_version, bg.waiver_accepted_at, 1
      FROM bookings b
      JOIN booking_guests bg ON bg.booking_id = b.id AND bg.guest_type = 'account_holder' AND bg.waiver_accepted
      JOIN sessions s ON s.id = b.session_id
      JOIN service_types st ON st.id = s.service_type_id
     WHERE b.customer_id = $1::uuid AND ${BOOKING_NOT_UNPAID_SQL}
    UNION ALL
    SELECT signed.waiver, e.name, ${londonIso('e.starts_at')}, signed.version, signed.at, signed.sort
      FROM event_bookings eb
      JOIN event_attendees ea ON ea.event_booking_id = eb.id AND ea.attendee_type = 'account_holder'
      JOIN events e ON e.id = eb.event_id
      CROSS JOIN LATERAL (
        SELECT 'club' AS waiver, ea.waiver_version AS version, ea.waiver_accepted_at AS at, 2 AS sort WHERE ea.waiver_accepted
        UNION ALL
        SELECT 'event', ea.event_waiver_version, ea.event_waiver_accepted_at, 3 WHERE ea.event_waiver_accepted
      ) signed
     WHERE eb.customer_id = $1::uuid AND ${EVENT_BOOKING_NOT_UNPAID_SQL}
  ) w
 ORDER BY w.at NULLS FIRST, w.sort, w.starts_at`

interface ContactMessageRow {
  sent_at: string
  subject: string
  order_number: string | null
  message: string
}

/**
 * W103 (WQ313): the messages sent with the website's contact form from this account's email, in any capitals, oldest first
 * (each is kept 12 months: migration 051). The form asks nobody to sign in, so the email is all that says whose one is.
 */
const CONTACT_MESSAGES_SQL = `
SELECT ${londonIsoOfMoment('m.created_at')} AS sent_at, m.subject, ${given('m.order_number')} AS order_number, m.message
  FROM contact_messages m
  JOIN customers c ON lower(btrim(m.email)) = lower(btrim(c.email))
 WHERE c.id = $1::uuid
 ORDER BY m.created_at, m.id`

const bookingOf = (b: CustomerBooking) => ({
  name: b.name,
  startsAt: b.startsAt,
  endsAt: b.endsAt,
  minutes: b.minutes,
  type: b.type,
  band: b.band,
  people: b.people,
  status: b.tag,
  payBy: b.payBy,
  addOns: b.addons.map((a) => ({ name: a.name, quantity: a.quantity, price: a.price, paidWithCredit: a.credit })),
  paid: { money: b.paid.money, credits: b.paid.credits },
})

const eventOf = (e: CustomerEventBooking) => ({ name: e.name, startsAt: e.startsAt, endsAt: e.endsAt, places: e.places, status: e.tag, paid: e.paid })

const membershipOf = (m: CustomerMembership) => ({
  name: m.name,
  level: m.level,
  billing: m.billing,
  // W96 (W111): a member from Wix with no card yet had no payment tried, so none failed: "Card needed", as their Membership card says.
  status: m.status === 'payment_failed' && m.waitingForCard ? ('card_needed' as const) : m.status,
  startedOn: m.startedOn,
  endsOn: m.endsOn,
  nextPayment: m.nextPayment && { on: m.nextPayment.on, amount: m.nextPayment.amount },
  sessionCredits: m.sessionCredits.map((c) => ({ from: c.from, until: c.until, unlimited: c.unlimited, given: c.credits, left: c.left, used: c.used.map((u) => ({ on: u.on, name: u.name })) })),
  addOnCredits: m.addOnCredits && { left: m.addOnCredits.left, bonus: m.addOnCredits.bonus ?? 0 },
  inTheHerd: m.herd?.member ?? false,
})

const passOf = (p: CustomerPass) => ({ name: p.name, level: p.level, boughtOn: p.boughtOn, expiresOn: p.expiresOn, sessions: p.sessions, sessionsLeft: p.sessionsLeft, usedUpOn: p.usedUpOn, status: p.state })

/** Only the parts of an address or a card named here, whatever else the order's record holds. */
const deliveryOf = (held: Delivery | null) =>
  held?.line1?.trim() ? { name: held.name ?? null, line1: held.line1, line2: held.line2 ?? null, city: held.city ?? null, postcode: held.postcode ?? null, country: held.country ?? null } : null
const cardOf = (held: Card | null) => (held && (held.brand || held.last4 || held.wallet) ? { brand: held.brand ?? null, last4: held.last4 ?? null, wallet: held.wallet ?? null } : null)

const orderOf = (o: CustomerOrder, facts: OrderFactsRow | undefined) => ({
  orderNumber: o.orderNumber,
  placedOn: o.placedOn,
  boughtAt: o.channel,
  status: o.status,
  items: o.items.map((i) => ({ kind: i.kind, name: i.name, count: i.count, amount: i.amount, billing: i.billing })),
  totalPaid: o.totalPaid,
  promoCode: facts?.promo_code ?? null,
  deliveredTo: deliveryOf(facts?.delivery ?? null),
  card: cardOf(facts?.card ?? null),
})

const noStripe = (): never => {
  throw new Error('A copy of their data asks Stripe nothing.')
}

/**
 * What the club holds about the customer, as the JSON file has it. Days are London's, moments ISO with London's offset,
 * money text in pounds and pence. `askedAt`: the moment they asked (the email's own), so a second try dates it the same.
 */
export async function dataHeldOn(db: Queryable, customerId: string, askedAt: string) {
  const [record] = await db.query<RecordRow>(RECORD_SQL, [customerId, askedAt])
  if (!record) throw new Error(`The customer ${customerId} was not found.`)
  // Stripe isn't asked: all it would add is when it next tries a payment that failed.
  const { memberships } = await listCustomerMemberships(db, customerId, { stripe: noStripe, startedAt: Date.now() })
  const { passes } = await listCustomerPasses(db, customerId)
  const storeCredit = await readCustomerStoreCredit(db, customerId)
  const bookings = await listCustomerBookings(db, customerId)
  const events = await listCustomerEventBookings(db, customerId)
  const { orders } = await listCustomerOrders(db, customerId)
  const orderFacts = new Map((await db.query<OrderFactsRow>(ORDER_FACTS_SQL, [customerId])).map((row) => [row.id, row]))
  const waivers = await db.query<WaiverRow>(WAIVERS_SQL, [customerId])
  const contactMessages = await db.query<ContactMessageRow>(CONTACT_MESSAGES_SQL, [customerId])
  const { line1, line2, city, postcode, country } = record
  return {
    askedAt: record.asked_at,
    details: {
      firstName: record.first_name,
      lastName: record.last_name,
      email: record.email,
      phone: record.phone,
      dateOfBirth: record.date_of_birth,
      address: line1 || line2 || city || postcode ? { line1, line2, city, postcode, country } : null,
      savedCard: record.card_last4 ? { brand: record.card_brand, last4: record.card_last4, expiryMonth: record.card_exp_month, expiryYear: record.card_exp_year } : null,
      accountMadeOn: record.made_on,
    },
    preferences: {
      emailNews: record.email_news,
      textNews: record.text_news_since !== null,
      textNewsSince: record.text_news_since,
      birthdayTreat: record.birthday_treat,
      bookingReminders: record.booking_reminders,
    },
    memberships: memberships.map(membershipOf),
    passes: passes.map(passOf),
    storeCredit: {
      balance: storeCredit.balance,
      history: storeCredit.movements.map((m) => ({
        on: m.on,
        amount: m.amount,
        kind: m.kind,
        orderNumber: m.orderNumber,
        booking: m.booking && { kind: m.booking.kind, name: m.booking.name, on: m.booking.on },
        giftCardLast4: m.giftCardLast4,
      })),
    },
    bookings: [...bookings.upcoming, ...bookings.past].map(bookingOf),
    events: [...events.upcoming, ...events.past].map(eventOf),
    orders: orders.map((order) => orderOf(order, orderFacts.get(order.orderId))),
    waivers: waivers.map((w) => ({ waiver: w.waiver, signedFor: w.name === null ? null : { name: w.name, startsAt: w.starts_at }, version: w.version, signedAt: w.signed_at })),
    contactMessages: contactMessages.map((m) => ({ sentAt: m.sent_at, subject: contactSubjectLabel(m.subject) ?? m.subject, orderNumber: m.order_number, message: m.message })),
  }
}
export type HeldData = Awaited<ReturnType<typeof dataHeldOn>>

// --- The file to read: the same data, in the account pages' own words wherever they have them

const MEMBERSHIP_STATUS = { active: MEMBERSHIP.active, payment_failed: MEMBERSHIP.paymentFailed, card_needed: MEMBERSHIP.cardNeeded, cancelling: MEMBERSHIP.active, ended: MEMBERSHIP.ended } as const
const BOOKING_STATUS = { upcoming: BOOKINGS.upcoming, past: BOOKINGS.past, cancelled: BOOKINGS.cancelled, payment_needed: BOOKINGS.paymentNeeded } as const

/** "08:00 - Thursday 12 November 2026": a moment as the site writes one, with its year (a copy is read years on). */
function momentWords(moment: string | null): string | null {
  const at = moment ? inLondon(moment) : null
  const day = moment ? londonDay(moment) : null
  return at && day ? `${at.time} - ${orderDayLine(day)}` : null
}
const dayWords = (day: string | null): string | null => (day ? yearDayLine(day) : null)
const together = (parts: ReadonlyArray<string | null | undefined>): string | null => parts.filter((part) => part?.trim()).join(', ') || null
const yesNo = (is: boolean): string => (is ? WORDS.yes : WORDS.no)

type Fact = readonly [label: string, value: string | null]
/** One entry: the facts that have a value, in order. */
const entry = (title: string | null, facts: readonly Fact[]): DataFileEntry => ({
  ...(title ? { title } : {}),
  rows: facts.flatMap(([label, value]) => (value ? [{ label, value }] : [])),
})

const detailsEntry = ({ details }: HeldData): DataFileEntry => {
  const { address, savedCard: card } = details
  return entry(null, [
    [WORDS.name, `${details.firstName} ${details.lastName}`.trim()],
    [DETAILS.email, details.email],
    [DETAILS.mobile, details.phone],
    [WORDS.dateOfBirth, dayWords(details.dateOfBirth)],
    [DETAILS.deliveryAddress, address && together([address.line1, address.line2, address.city, address.postcode])],
    [DETAILS.savedCard, card && together([cardWords({ brand: card.brand, last4: card.last4 }), card.expiryMonth && card.expiryYear ? DETAILS.expires(card.expiryMonth, card.expiryYear) : null])],
    [WORDS.accountMade, dayWords(details.accountMadeOn)],
  ])
}

const preferencesEntry = ({ preferences }: HeldData): DataFileEntry => {
  const since = momentWords(preferences.textNewsSince)
  return entry(null, [
    [DETAILS.emailNews, yesNo(preferences.emailNews)],
    [DETAILS.textNews, since ? WORDS.yesSince(since) : yesNo(preferences.textNews)],
    [DETAILS.birthdayTreat, yesNo(preferences.birthdayTreat)],
    [DETAILS.reminderTheDayBefore, yesNo(preferences.bookingReminders)],
  ])
}

const membershipEntry = (m: HeldData['memberships'][number]): DataFileEntry =>
  entry(membershipTitle(m), [
    [WORDS.status, MEMBERSHIP_STATUS[m.status]],
    [MEMBERSHIP.memberFrom, dayWords(m.startedOn)],
    [m.status === 'ended' ? MEMBERSHIP.membershipEnded : MEMBERSHIP.membershipEnds, dayWords(m.endsOn)],
    [MEMBERSHIP.nextPayment, m.nextPayment && MEMBERSHIP.paymentOn(pounds(m.nextPayment.amount), yearDayLine(m.nextPayment.on))],
    ...m.sessionCredits.flatMap((c): Fact[] => [
      [MEMBERSHIP.sessionCredits, `${c.unlimited || c.given === null || c.left === null ? MEMBERSHIP.unlimited : MEMBERSHIP.left(c.left, c.given)} (${MEMBERSHIP.period(yearDayLine(c.from), yearDayLine(c.until))})`],
      ...c.used.map((use): Fact => [MEMBERSHIP.used(yearDayLine(use.on)), use.name]),
    ]),
    [MEMBERSHIP.addOnCredits, m.addOnCredits && (m.addOnCredits.bonus > 0 ? MEMBERSHIP.plusBonus(MEMBERSHIP.credits(m.addOnCredits.left), m.addOnCredits.bonus) : MEMBERSHIP.credits(m.addOnCredits.left))],
    [MEMBERSHIP.herdStatus, m.inTheHerd ? MEMBERSHIP.inHerd : null],
  ])

const passEntry = (p: HeldData['passes'][number]): DataFileEntry =>
  entry(p.name, [
    [WORDS.sessions, MONEY.left(p.sessionsLeft, p.sessions)],
    [WORDS.bought, dayWords(p.boughtOn)],
    [WORDS.expires, dayWords(p.expiresOn)],
    [WORDS.usedUp, dayWords(p.usedUpOn)],
  ])

const bookingEntry = (b: HeldData['bookings'][number]): DataFileEntry =>
  entry(b.name, [
    [WORDS.when, momentWords(b.startsAt)],
    [WORDS.session, sessionKindLine(b)],
    [BOOKINGS.people, String(b.people)],
    [BOOKINGS.addOns, together(b.addOns.map((a) => `${a.name} × ${a.quantity}`))],
    [BOOKINGS.paid, paidWords(b.paid)],
    [BOOKINGS.payBy, momentWords(b.payBy)],
    [WORDS.status, BOOKING_STATUS[b.status]],
  ])

const eventEntry = (e: HeldData['events'][number]): DataFileEntry =>
  entry(e.name, [
    [WORDS.when, momentWords(e.startsAt)],
    [BOOKINGS.people, String(e.places)],
    [BOOKINGS.paid, pounds(e.paid)],
    [WORDS.status, BOOKING_STATUS[e.status]],
  ])

const orderEntry = (o: HeldData['orders'][number]): DataFileEntry => {
  const to = o.deliveredTo
  return entry(ORDERS.orderTitle(o.orderNumber), [
    [WORDS.placed, `${orderDayLine(o.placedOn)} - ${o.boughtAt === 'online' ? ORDERS.online : ORDERS.atThePaddock}`],
    [WORDS.items, together(o.items.map(orderItemLine))],
    [WORDS.promoCode, o.promoCode],
    [WORDS.totalPaid, pounds(o.totalPaid)],
    [WORDS.card, cardWords(o.card)],
    [WORDS.deliveredTo, to && together([to.name, to.line1, to.line2, to.city, to.postcode, to.country])],
    [WORDS.status, ORDERS.status[o.status]],
  ])
}

const waiverEntry = (w: HeldData['waivers'][number]): DataFileEntry =>
  entry(w.waiver === 'event' ? WORDS.eventWaiver(w.signedFor?.name ?? '') : CHECKOUT_COPY.safetyLink, [
    [WORDS.signedFor, w.signedFor ? together([w.signedFor.name, momentWords(w.signedFor.startsAt)]) : WORDS.yourAccount],
    [WORDS.signed, momentWords(w.signedAt)],
    [WORDS.version, w.version],
  ])

const contactMessageEntry = (m: HeldData['contactMessages'][number]): DataFileEntry =>
  entry(m.subject, [
    [WORDS.sent, momentWords(m.sentAt)],
    [WORDS.orderNumber, m.orderNumber],
    [WORDS.message, m.message],
  ])

export function dataFileOf(held: HeldData): DataFileProps {
  const { storeCredit } = held
  return {
    title: WORDS.title,
    intro: [WORDS.intro(dayWords(londonDay(held.askedAt)) ?? '')],
    sections: [
      { title: WORDS.details, none: '', entries: [detailsEntry(held)] },
      { title: WORDS.preferences, none: '', entries: [preferencesEntry(held)] },
      { title: WORDS.memberships, none: WORDS.noMemberships, entries: held.memberships.map(membershipEntry) },
      { title: MONEY.passesTitle, none: WORDS.noPasses, entries: held.passes.map(passEntry) },
      {
        title: MONEY.storeCreditTitle,
        none: '',
        entries: [entry(null, [[MONEY.balance, pounds(storeCredit.balance)], ...storeCredit.history.map((m): Fact => [yearDayLine(m.on), `${signedPounds(m.amount)} - ${storeCreditWords(m)}`])])],
      },
      { title: WORDS.bookings, none: WORDS.noBookings, entries: held.bookings.map(bookingEntry) },
      { title: WORDS.events, none: WORDS.noEvents, entries: held.events.map(eventEntry) },
      { title: ORDERS.ordersTitle, none: WORDS.noOrders, entries: held.orders.map(orderEntry) },
      { title: WORDS.waivers, none: WORDS.noWaivers, entries: held.waivers.map(waiverEntry) },
      { title: WORDS.contactMessages, none: WORDS.noContactMessages, entries: held.contactMessages.map(contactMessageEntry) },
    ],
    notes: { title: WORDS.leftOut, lines: [WORDS.leftOutGuests, WORDS.leftOutGiftCards, WORDS.leftOutCard, WORDS.leftOutNotes, WORDS.askUs] },
  }
}
