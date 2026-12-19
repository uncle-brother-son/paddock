// Brief W110: what the import would write, worked out from the Wix files and from what the database holds now. Pure: it
// reads and writes nothing, so the dry run and the real run can't differ, and every mapping is tested on its own.
//
// `notes` is the report's list of everything a person should look at. It names Wix ids only: never a name, an address, a
// phone number or a gift card's code.
import { codeKey, sha256 } from './files.mjs'

/** Wix's monthly plans and packages, and ours (WQ345). `sessions` is how many a package was sold with. */
export const PLANS = {
  '4 Sessions (Monthly)': 'Foal - All-Access',
  '8 Sessions (Monthly)': 'Yearling - All-Access',
  'Unlimited Sessions (Monthly)': 'Champion - All-Access',
}
/** The 2 Session Package has no type of its own: a pass keeps its own count and expiry, so the 5-session type holds it. */
export const PASSES = {
  '2 Session Package': '5 Session - All-Access',
  '5 Session Package': '5 Session - All-Access',
  '10 Session Package': '10 Session - All-Access',
}

export const PAID_ON_WIX = 'Paid on Wix'
export const PAID_WITH_WIX_MEMBERSHIP = 'Paid on Wix with a membership'
export const FREE_ON_WIX = 'Nothing to pay on Wix'
export const NOT_PAID_ON_WIX = 'Not paid on Wix'
export const WIX_WAIVER = 'Wix'
/** gift_cards.expiry_date can't be empty: a card Wix gave no expiry is kept good. */
export const NO_EXPIRY = '2099-12-31'
const DAY = /^\d{4}-\d{2}-\d{2}$/

/**
 * W114 (WQ384 to WQ387): the only 90-minute bookings that come across, by what they are and when they start (London).
 *  - 'as sold': a session of 90 minutes of its own, the club's own sessions it runs into closed;
 *  - 'sixty': the club's ordinary 60-minute session at that time, with staff to give the difference as store credit.
 * Any other is left out, and listed. By time rather than by booking, so a place sold on one of them since still joins it.
 */
export const NINETY = new Map([
  ['public 2026-12-27T10:45', 'as sold'],
  ['private 2026-12-27T14:00', 'as sold'],
  ['private 2026-12-28T10:45', 'as sold'],
  ['public 2027-01-03T10:45', 'sixty'],
])
/** The rehearsal's own: on a day with ordinary sessions for it to close, which the three real ones have none of now. */
export const NINETY_IN_REHEARSAL = new Map([['private 2027-01-16T10:00', 'as sold']])
/** W114: 60-minute bookings at a time the new timetable doesn't have, moved with the client's yes: from, to (London). */
export const MOVES = new Map([
  ['2027-01-03T17:00', '2027-01-03T17:30'],
  ['2027-01-03T18:15', '2027-01-03T18:45'],
])
/**
 * W128 (WQ449): Wix goes on selling its old Sunday times after that, so a public booking at one of them moves on every Sunday
 * from 10 January to `lastDay`, the last day our sessions are made to. After it there is no session to move to: none moves.
 */
const FIRST_SUNDAY = '2027-01-10'
const SUNDAY_MOVES = [
  ['14:30', '15:00'],
  ['17:00', '17:30'],
  ['18:15', '18:45'],
]
export function sundayMoves(lastDay) {
  const moves = new Map()
  if (!lastDay) return moves
  for (let day = FIRST_SUNDAY; day <= lastDay; day = addDays(day, 7)) for (const [from, to] of SUNDAY_MOVES) moves.set(`${day}T${from}`, `${day}T${to}`)
  return moves
}
const NINETY_MINUTES = 90

/** A title in small letters, with straight apostrophes and single spaces, and none of the dots Wix starts some with. */
const plainTitle = (title) =>
  title
    .toLowerCase()
    .replace(/[‘’ʼ]/g, "'")
    .replace(/^[\s.]+/, '')
    .replace(/\s+/g, ' ')
    .trim()

/** W114: which of our services a 90-minute title is; null when its words don't say. */
export function ninetyServiceOf(title) {
  const plain = plainTitle(title)
  if (/^private session\b/.test(plain)) return 'private'
  return /\bcontrast therapy\b/.test(plain) ? 'public' : null
}

/** Which of our services a Wix booking's title is, or why it is none. */
export function serviceOf(title) {
  const plain = plainTitle(title)
  if (/\b90\b/.test(plain)) return { none: 'ninety_minutes' }
  if (/^private session\b.*\b60\b/.test(plain)) return { service: 'private' }
  if (/^(weekday|friday-sunday|weekend) contrast therapy\b.*\b60\b/.test(plain)) return { service: 'public' }
  // Wix has the solstice misspelt ("Soltice").
  if (/^(xmas day|christmas day|boxing day|new year'?s day|winter sols?tice|women'?s only|silent session)\b/.test(plain)) return { service: 'public' }
  return { none: 'title_not_known' }
}

const addDays = (day, days) => {
  const date = new Date(`${day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}
/** The same day `months` earlier, or that month's last day. */
export const monthsBefore = (day, months) => {
  const [y, m, d] = day.split('-').map(Number)
  const first = new Date(Date.UTC(y, m - 1 - months, 1))
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate()
  first.setUTCDate(Math.min(d, last))
  return first.toISOString().slice(0, 10)
}
/** A moment as London's wall clock reads it, "2027-04-02T10:00:00.000Z": how sessions are stored. */
export function londonDigits(moment) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
      .formatToParts(moment)
      .map((part) => [part.type, part.value])
  )
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}.000Z`
}
/** Every time a booking in the files starts or is moved to, as londonDigits: what readFacts finds the band of. */
export const startsOf = (files, madeUpTo) => [
  ...new Set([
    ...files.bookings.map((row) => new Date(`${row.startUTC.replace(/(Z|\+00:00)$/, '')}Z`)).filter((at) => !Number.isNaN(at.getTime())).map(londonDigits),
    ...[...MOVES.values(), ...sundayMoves(madeUpTo).values()].map((to) => `${to}:00.000Z`),
  ]),
]
const minutesAfter = (start, minutes) => new Date(new Date(start).getTime() + minutes * 60_000).toISOString()
const overlapping = (a, b) => a.start_time < b.end_time && a.end_time > b.start_time

/** Money text as pence, or null when it isn't an amount. */
const penceOf = (text) => {
  const plain = text.replace(/[£,\s]/g, '')
  return /^\d+(\.\d{1,2})?$/.test(plain) ? Math.round(Number(plain) * 100) : null
}
const pounds = (pence) => (pence / 100).toFixed(2)
const wholeNumber = (text) => (/^\d+$/.test(text) ? Number(text) : null)

/** The key a customer is kept by: their address's hash, so the import's own table never holds an address. */
export const customerKey = (email) => sha256(`wix-contact:${email}`)

/**
 * `files` from readFolder, `facts` from readFacts (write.mjs), both as they are now. `newId()` makes a row's id.
 * Answers the rows to write and the report's numbers and notes.
 */
export function makePlan(files, facts, newId) {
  const notes = []
  const note = (kind, id, why, more = {}) => notes.push({ kind, id, why, ...more })
  const imported = (kind, id) => facts.imported.get(`${kind}:${id}`) ?? null
  const counts = {
    contacts: files.contacts.length,
    contactsWithNoEmail: 0,
    customersNew: 0,
    customersMatched: 0,
    customersAlreadyImported: 0,
    customersWithNoName: 0,
    newsTicks: 0,
    textTicks: 0,
    memberships: {},
    passes: {},
    bookings: {},
    giftCards: 0,
    giftCardsValue: 0,
    alreadyImported: { membership: 0, pass: 0, booking: 0, gift_card: 0 },
  }
  const tally = (into, key) => {
    into[key] = (into[key] ?? 0) + 1
  }

  // --- 1. Customers: one per address, by its newest row

  const contacts = new Map()
  for (const row of files.contacts) {
    if (row.email === '') {
      counts.contactsWithNoEmail += 1
      continue
    }
    contacts.set(row.email, [...(contacts.get(row.email) ?? []), row])
  }
  // Somebody with a plan, a booking or a gift card who isn't among the contacts is a customer all the same.
  const needed = [...files.orders.map((row) => row.email), ...files.bookings.map((row) => row.email)].filter((email) => email !== '' && !contacts.has(email))
  for (const email of new Set(needed)) {
    contacts.set(email, [{ firstName: '', lastName: '', email, phone: '', created: '', news: '', texts: '' }])
    note('customer', customerKey(email).slice(0, 12), 'not_a_contact')
  }

  const customers = []
  const matched = []
  /** Each address's customer, and whether this run makes them. */
  const people = new Map()
  for (const [email, rows] of contacts) {
    const key = customerKey(email)
    const before = imported('customer', key)
    if (before) {
      people.set(email, { id: before, made: false })
      counts.customersAlreadyImported += 1
      continue
    }
    const here = facts.customersByEmail.get(email)
    if (here) {
      people.set(email, { id: here.id, made: false })
      matched.push({ key, id: here.id })
      counts.customersMatched += 1
      continue
    }
    // The newest first; rows made in the same minute, the later in the file first.
    const newest = rows.map((row, i) => ({ row, i })).sort((a, b) => (a.row.created === b.row.created ? b.i - a.i : a.row.created < b.row.created ? 1 : -1)).map((one) => one.row)
    // Their bookings' names and phones after the contacts', for somebody the contacts have none for.
    const rowsOfTheirs = [...newest, ...files.bookings.filter((row) => row.email === email)]
    const named = rowsOfTheirs.find((row) => row.firstName || row.lastName)
    // Wix puts an apostrophe before a number that starts with +, so a spreadsheet reads it as text.
    const phone = (rowsOfTheirs.find((row) => row.phone)?.phone ?? '').replace(/^'+/, '').trim()
    const news = rows.some((row) => row.news === 'Subscribed') && !rows.some((row) => row.news === 'Unsubscribed')
    const texts = rows.some((row) => row.texts === 'Subscribed') && !rows.some((row) => row.texts === 'Unsubscribed')
    const id = newId()
    customers.push({ key, id, email, first_name: named?.firstName || '', last_name: named?.lastName || '', phone: phone || null, news, texts })
    people.set(email, { id, made: true })
    counts.customersNew += 1
    if (!named) counts.customersWithNoName += 1
    if (news) counts.newsTicks += 1
    if (texts) counts.textTicks += 1
  }

  // --- 2. Memberships

  const memberships = []
  const monthly = new Map()
  for (const order of files.orders) {
    if (PASSES[order.plan]) continue
    if (!PLANS[order.plan]) {
      note('membership', order.orderId, 'plan_not_known', { plan: order.plan })
      continue
    }
    if (order.status !== 'ACTIVE') {
      note('membership', order.orderId, order.status === 'PAUSED' ? 'paused' : 'status_not_known', { plan: order.plan, status: order.status })
      continue
    }
    if (order.email === '') {
      note('membership', order.orderId, 'no_email', { plan: order.plan })
      continue
    }
    monthly.set(order.email, [...(monthly.get(order.email) ?? []), order])
  }
  for (const [email, orders] of monthly) {
    // W110b: one membership each. The one imported before stays the one kept, whatever its payment says now; else a paid one
    // before one that isn't, and the earliest of two alike.
    const rank = (one) => (imported('membership', one.orderId) || facts.replacing?.has(one.orderId) ? 0 : one.pay === 'PAID' ? 1 : 2)
    const [order, ...others] = orders.sort((a, b) => rank(a) - rank(b) || (a.start === b.start ? (a.created < b.created ? -1 : 1) : a.start < b.start ? -1 : 1))
    for (const other of others) note('membership', other.orderId, 'second_membership', { plan: other.plan, pay: other.pay, nextPayment: other.nextPayment, kept: order.orderId, 'kept pay': order.pay })
    if (imported('membership', order.orderId)) {
      counts.alreadyImported.membership += 1
      continue
    }
    const person = people.get(email)
    if (facts.liveMembers.has(person.id)) {
      note('membership', order.orderId, 'has_a_membership_here', { plan: order.plan })
      continue
    }
    const plan = facts.plansByName.get(PLANS[order.plan])
    if (!plan) throw new Error(`The database has no plan called ${PLANS[order.plan]}.`)
    const cancelling = order.autoRenewCanceled === '1'
    const until = cancelling ? order.end : order.nextPayment
    if (!DAY.test(order.start) || !DAY.test(until)) {
      note('membership', order.orderId, 'date_missing', { plan: order.plan })
      continue
    }
    const left = plan.is_unlimited ? 0 : wholeNumber(order.sessionsLeft)
    if (left === null) {
      note('membership', order.orderId, 'sessions_left_missing', { plan: order.plan })
      continue
    }
    // A cancelled one is theirs to its Wix end date, that day too. Any other is paid for to the day before its next payment.
    const lastDay = cancelling ? order.end : addDays(order.nextPayment, -1)
    const renewal = addDays(lastDay, 1)
    if (cancelling && lastDay < facts.today) {
      note('membership', order.orderId, 'ended_already', { plan: order.plan, end: order.end })
      continue
    }
    // The month it is in: never from after today (a date Wix moved on), nor from before the membership.
    const monthStart = monthsBefore(renewal, 1)
    const latest = [facts.today, lastDay].sort()[0]
    const from = [order.start, monthStart < latest ? monthStart : latest].sort()[1]
    const periodStart = from <= lastDay ? from : lastDay
    const herd = order.start <= monthsBefore(facts.today, facts.herdWaitMonths)
    memberships.push({
      wix: order.orderId,
      id: newId(),
      period_id: newId(),
      customer_id: person.id,
      plan_id: plan.id,
      start_date: order.start,
      next_renewal_date: renewal,
      cancel_effective_date: cancelling ? lastDay : null,
      // A cancelling one's too, though it never gets there: counted from its start, the hourly job's month would run into
      // the one written here, and the job would then stop for everybody.
      credits_from: renewal,
      is_herd: herd,
      addon_credits_remaining: herd ? (plan.addons_included ?? 0) : 0,
      period_start: periodStart,
      period_end: lastDay,
      credits_allocated: left,
      is_unlimited: plan.is_unlimited,
    })
    tally(counts.memberships, plan.name)
    if (cancelling) note('membership', order.orderId, 'cancelling', { plan: order.plan, end: order.end })
    if (order.pay !== 'PAID') note('membership', order.orderId, 'payment_not_taken', { plan: order.plan, pay: order.pay, nextPayment: order.nextPayment })
    if (!cancelling && renewal <= facts.today) note('membership', order.orderId, 'renewal_date_passed', { plan: order.plan, nextPayment: order.nextPayment })
    if (!cancelling && Number(order.start.slice(8)) !== Number(order.nextPayment.slice(8))) note('membership', order.orderId, 'payment_day_moved', { start: order.start, nextPayment: order.nextPayment })
    if (!plan.is_unlimited && left > (plan.sessions_included ?? 0)) note('membership', order.orderId, 'more_sessions_than_the_plan', { plan: order.plan, sessionsLeft: left })
  }

  // --- 3. Passes

  const passes = []
  for (const order of files.orders) {
    const typeName = PASSES[order.plan]
    if (!typeName) continue
    if (imported('pass', order.orderId)) {
      counts.alreadyImported.pass += 1
      continue
    }
    const left = wholeNumber(order.sessionsLeft)
    const why = order.status !== 'ACTIVE' ? 'status_not_known' : order.email === '' ? 'no_email' : !DAY.test(order.end) || !DAY.test(order.created) ? 'date_missing' : left === null ? 'sessions_left_missing' : null
    if (why) {
      note('pass', order.orderId, why, { plan: order.plan, status: order.status })
      continue
    }
    const type = facts.passTypesByName.get(typeName)
    if (!type) throw new Error(`The database has no session pass called ${typeName}.`)
    passes.push({ wix: order.orderId, id: newId(), customer_id: people.get(order.email).id, pass_type_id: type.id, purchase_date: order.created, sessions_remaining: left, expiry_date: order.end })
    tally(counts.passes, order.plan)
    if (order.plan === '2 Session Package') note('pass', order.orderId, 'two_session_package', { type: typeName, sessionsLeft: left, expiry: order.end })
    if (order.pay !== 'PAID') note('pass', order.orderId, 'payment_not_taken', { plan: order.plan, pay: order.pay })
    if (left === 0) note('pass', order.orderId, 'no_sessions_left', { plan: order.plan })
    if (order.end < facts.today) note('pass', order.orderId, 'expired', { plan: order.plan, expiry: order.end })
  }

  // --- 4. Bookings

  const sessions = []
  const bookings = []
  /** W114: the sessions of 90 minutes this run makes, each with the row that asked for it. */
  const nineties = []
  /** Club sessions made longer, because a 90-minute one can't be added at the same time as one of its own type. */
  const lengthened = []
  const sundays = sundayMoves(facts.madeUpTo)
  const ninety = files.source === 'rehearsal' ? new Map([...NINETY, ...NINETY_IN_REHEARSAL]) : NINETY
  const inUse = new Set(facts.daySessions.filter((one) => one.in_use).map((one) => one.id))
  const taken = new Map(facts.sessions.map((session) => [session.id, session.total_booked]))
  const sessionAt = new Map(facts.sessions.map((session) => [`${session.service_type_id} ${session.start_time}`, session]))
  /** Every live booking from now on, ours and this run's: who, and when. */
  const live = [...facts.liveBookings]
  const seen = new Set()
  for (const row of [...files.bookings].sort((a, b) => (a.startUTC === b.startUTC ? (a.key < b.key ? -1 : 1) : a.startUTC < b.startUTC ? -1 : 1))) {
    if (!/^[0-9a-z]{8}$/.test(row.key)) throw new Error('A booking has no id of eight characters or more.')
    if (seen.has(row.key)) throw new Error(`Two bookings share the id ${row.key}.`)
    seen.add(row.key)
    const about = { title: row.title, start: row.startUTC, pay: row.pay, payOption: row.payOption }
    if (row.status !== 'CONFIRMED') {
      note('booking', row.key, row.status === 'CREATED' ? 'unfinished_checkout' : 'status_not_known', { ...about, status: row.status })
      continue
    }
    const moment = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(row.startUTC) ? new Date(`${row.startUTC.replace(/(Z|\+00:00)$/, '')}Z`) : null
    if (!moment || Number.isNaN(moment.getTime())) {
      note('booking', row.key, 'date_missing', about)
      continue
    }
    if (imported('booking', row.key)) {
      counts.alreadyImported.booking += 1
      continue
    }
    if (moment.getTime() <= facts.now) {
      note('booking', row.key, 'started_already', about)
      continue
    }
    const asked = londonDigits(moment)
    let mapped = serviceOf(row.title)
    /** 'as sold', 'sixty', or null for an ordinary booking. */
    let long = null
    if (mapped.none === 'ninety_minutes') {
      const service = ninetyServiceOf(row.title)
      long = (service && ninety.get(`${service} ${asked.slice(0, 16)}`)) ?? null
      if (long) mapped = { service }
    }
    const moved = long ? null : (MOVES.get(asked.slice(0, 16)) ?? (mapped.service === 'public' ? sundays.get(asked.slice(0, 16)) : null) ?? null)
    if (mapped.none) {
      note('booking', row.key, mapped.none, about)
      continue
    }
    if (row.email === '') {
      note('booking', row.key, 'no_email', about)
      continue
    }
    const paid = paymentOf(row)
    if (paid.none) {
      note('booking', row.key, paid.none, about)
      continue
    }
    const service = facts.services[mapped.service]
    const blank = row.people === ''
    const people_ = blank ? 1 : wholeNumber(row.people)
    if (!people_) {
      note('booking', row.key, 'party_size_not_known', about)
      continue
    }
    const start = moved ? `${moved}:00.000Z` : asked
    const at = `${service.id} ${start}`
    const end = minutesAfter(start, long === 'as sold' ? NINETY_MINUTES : service.duration)
    let session = sessionAt.get(at)
    if (session && long === 'as sold' && session.end_time !== end) {
      // The database has one session of a type at a time, so the club's own one there becomes the 90-minute one, unless
      // somebody is on it: then this booking joins them, and staff are told.
      if (inUse.has(session.id) || (taken.get(session.id) ?? 0) > 0) note('booking', row.key, 'ninety_in_a_sixty', about)
      else {
        const club = session
        session = { ...club, end_time: end, capacity: mapped.service === 'public' ? 0 : club.capacity, ninety: true }
        lengthened.push({ session, was: { end_time: club.end_time, capacity: club.capacity } })
        sessionAt.set(at, session)
        nineties.push({ session, key: row.key })
        note('session', row.key, 'session_lengthened', { service: service.name, start: start.slice(0, 16), to: end.slice(11, 16) })
      }
    }
    if (!session) {
      const own = long === 'as sold'
      // A public one of 90 minutes has room for the people on it and no more, so no place is ever sold on it.
      session = { id: newId(), service_type_id: service.id, start_time: start, end_time: end, capacity: own && mapped.service === 'public' ? 0 : service.capacity, total_booked: 0, status: 'open', band_id: facts.bandAt(start), type: mapped.service, made: true, ninety: own }
      sessions.push(session)
      if (own) nineties.push({ session, key: row.key })
      sessionAt.set(at, session)
      taken.set(session.id, 0)
      // The club's own sessions it runs into: the database lets nobody book those while a booking stands on this one.
      // W114: a 90-minute one has them closed instead, below.
      const across = own ? [] : facts.sessions.filter((one) => one.status === 'open' && one.start_time !== start && one.start_time < end && one.end_time > start)
      const runsInto = [...new Set(across.map((one) => one.start_time.slice(11, 16)))].sort().join(' and ')
      note('session', row.key, 'one_off_session_made', { service: service.name, start: start.slice(0, 16), ...(own ? { minutes: NINETY_MINUTES } : {}), ...(runsInto ? { 'runs into our sessions at': runsInto } : {}), ...(facts.closedDates.has(start.slice(0, 10)) ? { 'the club is closed that day': true } : {}) })
    }
    if (session.status === 'blocked') note('booking', row.key, 'session_is_blocked', about)
    if (long === 'sixty') note('booking', row.key, 'ninety_now_sixty', { ...about, people: blank ? 'not in the file' : people_, 'paid on Wix': penceOf(row.amount) === null ? 'not in the file, so look it up on Wix' : `£${pounds(penceOf(row.amount))}` })
    if (moved) note('booking', row.key, 'moved_to_a_new_time', { ...about, from: asked.slice(0, 16), to: moved })
    const person = people.get(row.email)
    const already = taken.get(session.id) ?? 0
    if (session.ninety && mapped.service === 'public') session.capacity += people_
    const room = session.ninety ? service.capacity : session.capacity
    const over = mapped.service === 'private' ? already > 0 || people_ > room : already + people_ > room
    if (over) note('booking', row.key, 'over_capacity', { ...about, capacity: room, booked: already, people: people_ })
    taken.set(session.id, mapped.service === 'private' ? Math.max(already, session.capacity) : already + people_)
    const day = start.slice(0, 10)
    if (live.some((one) => one.customer_id === person.id && one.start_time.slice(0, 10) === day)) note('booking', row.key, 'second_booking_that_day', about)
    const overlaps = live.some((one) => one.session_id !== session.id && one.start_time < session.end_time && one.end_time > session.start_time)
    if (overlaps) note('booking', row.key, 'overlaps_another_booking', about)

    const price = mapped.service === 'public' ? facts.bandPrice(session.band_id) : facts.privatePrice(session.band_id, people_)
    const wixPence = row.amount === '' ? null : penceOf(row.amount)
    const owing = paid.status === 'payment_needed'
    // What is owed: Wix's own figure, else our price for them all today. It sits on the booker's place, which is the one
    // Take payment charges (bookings/settle.ts).
    const owed = owing ? (wixPence ?? (price === null ? null : mapped.service === 'public' ? price * people_ : price)) : 0
    if (owing && owed === null) {
      note('booking', row.key, 'no_price', about)
      continue
    }
    const paidPence = paid.note === PAID_ON_WIX && wixPence !== null ? wixPence : 0
    if (paid.note === PAID_ON_WIX && wixPence === null) note('booking', row.key, 'paid_amount_not_known', about)
    if (owing) note('booking', row.key, 'owes_at_the_desk', { ...about, owed: pounds(owed), from: wixPence === null ? 'our price' : 'Wix' })
    if (paid.note === FREE_ON_WIX) note('booking', row.key, 'nothing_to_pay', about)
    if (blank) note('booking', row.key, mapped.service === 'private' ? 'group_size_to_confirm' : 'party_size_blank', about)

    // Each place's share, so removing a guest gives back theirs: the odd pennies on the first places.
    const share = (i) => Math.floor(paidPence / people_) + (i < paidPence % people_ ? 1 : 0)
    bookings.push({
      wix: row.key,
      id: newId(),
      session_id: session.id,
      customer_id: person.id,
      type: mapped.service,
      party_size: people_,
      status: paid.status,
      price_paid: pounds(paidPence),
      paid_elsewhere: paid.note,
      start_time: session.start_time,
      end_time: session.end_time,
      band_id: session.band_id,
      wix_overlap: overlaps,
      moved_from: moved ? asked.slice(0, 16) : null,
      signed_at: /^\d{4}-\d{2}-\d{2}/.test(row.created) ? row.created : null,
      seats: Array.from({ length: people_ }, (_, i) => ({
        no: i + 1,
        guest_type: i === 0 ? 'account_holder' : 'additional_guest',
        // The booker's own name is put in by the database, from their customer row.
        guest_name: i === 0 ? null : `Guest ${i}`,
        unit_price: owing ? pounds(i === 0 ? owed : 0) : mapped.service === 'private' ? null : pounds(share(i)),
      })),
    })
    live.push({ customer_id: person.id, session_id: session.id, start_time: session.start_time, end_time: session.end_time })
    tally(counts.bookings, service.name)
  }

  // W114: what each 90-minute session runs into that day, of any type and length, is closed, so nothing can be sold into
  // it. Worked out once every booking has its session: one with somebody on it, now or from this run, is never closed.
  const closing = []
  const filled = new Set([...inUse, ...bookings.map((one) => one.session_id)])
  const own = new Set(nineties.map(({ session }) => session.id))
  for (const { session, key } of nineties) {
    // No booking of it came across after all (a price we don't have): it closes nothing.
    if (!bookings.some((one) => one.session_id === session.id)) continue
    for (const one of facts.daySessions) {
      if (own.has(one.id) || one.status !== 'open' || !overlapping(one, session) || closing.some((shut) => shut.id === one.id)) continue
      const about = { service: one.service, start: one.start_time.slice(0, 16), 'for the one at': session.start_time.slice(11, 16) }
      if (filled.has(one.id)) {
        note('session', key, 'left_open_has_a_booking', about)
        continue
      }
      closing.push({ id: one.id, for_session: session.id, reason: `Wix 90-minute session, ${session.start_time.slice(11, 16)} to ${session.end_time.slice(11, 16)}` })
      note('session', key, 'session_closed', about)
    }
  }

  // --- 5. Gift cards

  const giftCards = []
  const codes = new Set()
  for (const card of files.giftCards) {
    const label = card.id || `row ${card.row}`
    const balance = penceOf(card.balance)
    if (balance === null) {
      note('gift_card', label, 'balance_missing')
      continue
    }
    if (card.code === '') {
      note('gift_card', label, 'code_to_come', { balance: pounds(balance), expiry: card.expires || 'none' })
      counts.giftCards += 1
      counts.giftCardsValue += balance
      continue
    }
    const key = codeKey(card.code)
    const wix = sha256(`wix-gift-card:${key}`)
    if (codes.has(key)) throw new Error(`Two gift cards have the same code (${label}).`)
    codes.add(key)
    if (imported('gift_card', wix)) {
      counts.alreadyImported.gift_card += 1
      continue
    }
    if (facts.codesHere.has(key)) {
      note('gift_card', label, 'code_is_ours_already')
      continue
    }
    const expires = card.expires === '' ? null : card.expires.slice(0, 10)
    if (expires !== null && !DAY.test(expires)) {
      note('gift_card', label, 'date_missing')
      continue
    }
    if (expires === null) note('gift_card', label, 'no_expiry', { expiry: NO_EXPIRY })
    else if (expires < facts.today) note('gift_card', label, 'expired', { expiry: expires })
    const buyer = card.buyerEmail ? (people.get(card.buyerEmail) ?? facts.customersByEmail.get(card.buyerEmail) ?? null) : null
    giftCards.push({
      wix,
      id: newId(),
      code: card.code.trim().toUpperCase(),
      original_value: pounds(penceOf(card.initial) ?? balance),
      remaining_balance: pounds(balance),
      purchaser_id: buyer?.id ?? null,
      recipient_name: card.recipientName || null,
      recipient_email: card.recipientEmail || (buyer ? null : card.buyerEmail || null),
      issue_date: DAY.test(card.created.slice(0, 10)) ? card.created.slice(0, 10) : facts.today,
      expiry_date: expires ?? NO_EXPIRY,
    })
    counts.giftCards += 1
    counts.giftCardsValue += balance
  }
  counts.giftCardsValue = pounds(counts.giftCardsValue)

  return { customers, matched, memberships, passes, sessions, lengthened, closing, bookings, giftCards, notes, counts }
}

/** How a Wix booking was paid for, as it stands here. */
export function paymentOf(row) {
  if (row.pay === 'PAID') {
    if (row.payOption === 'MEMBERSHIP') return { status: 'confirmed', note: PAID_WITH_WIX_MEMBERSHIP }
    if (row.payOption === 'ONLINE' || row.payOption === 'OFFLINE') return { status: 'confirmed', note: PAID_ON_WIX }
  }
  if (row.pay === 'NOT_PAID' && (row.payOption === 'OFFLINE' || row.payOption === 'MEMBERSHIP_OFFLINE')) return { status: 'payment_needed', note: NOT_PAID_ON_WIX }
  if (row.pay === 'EXEMPT') return { status: 'confirmed', note: FREE_ON_WIX }
  return { none: 'payment_not_known' }
}
