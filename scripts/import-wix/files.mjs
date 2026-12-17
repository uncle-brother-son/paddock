// Brief W110: reads the Wix files the import is given. They hold real customer data: nothing here prints a value.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

export const FILES = {
  customers: 'customers-all-v1.csv',
  plans: 'wix-current-plans.csv',
  bookings: 'wix-future-bookings.csv',
  /** Wayne's, with the full codes; until it comes, the lead's, which has only the last four characters. */
  giftCards: 'wix-giftcards.csv',
  giftCardsNoCodes: 'wix-giftcards-live.csv',
}

/** The only addresses a rehearsal's files may hold. */
const REHEARSAL_EMAIL = /^wayne\+wix\d+@unclebrotherson\.com$/

/** A CSV file's rows, each by its column's name, trimmed. Quoted cells may hold commas, quotes and line ends. */
export function parseCsv(text) {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const rows = []
  let row = []
  let cell = ''
  let quoted = false
  const endRow = () => {
    row.push(cell)
    cell = ''
    if (row.length > 1 || row[0] !== '') rows.push(row)
    row = []
  }
  for (let i = 0; i < source.length; i += 1) {
    const c = source[i]
    if (quoted) {
      if (c !== '"') cell += c
      else if (source[i + 1] === '"') {
        cell += '"'
        i += 1
      } else quoted = false
    } else if (c === '"') quoted = true
    else if (c === ',') {
      row.push(cell)
      cell = ''
    } else if (c === '\n') endRow()
    else if (c !== '\r') cell += c
  }
  if (quoted) throw new Error('A quoted cell is never closed: the file is cut short.')
  if (cell !== '' || row.length > 0) endRow()
  const head = (rows.shift() ?? []).map((name) => name.trim())
  rows.forEach((one, i) => {
    if (one.length !== head.length) throw new Error(`Row ${i + 2} has ${one.length} cells, not ${head.length}.`)
  })
  return { head, rows: rows.map((one) => Object.fromEntries(head.map((name, i) => [name, one[i].trim()]))) }
}

export const emailOf = (text) => (text ?? '').trim().toLowerCase()
export const sha256 = (text) => createHash('sha256').update(text).digest('hex')

/** A code as it is compared: capitals, no spaces or dashes (the Worker's `codeKey`, orders/checkout-quote.ts). */
export const codeKey = (code) => code.replace(/[\s\p{Pd}]/gu, '').toUpperCase()

function need(name, head, columns) {
  const missing = columns.filter((column) => !head.includes(column))
  if (missing.length > 0) throw new Error(`${name} has no column ${missing.join(', ')}.`)
}
/** The first of `names` the file has a column for, whatever its capitals, spaces and underscores. */
function columnNamed(head, names) {
  const plain = (text) => text.toLowerCase().replace(/[^a-z0-9]/g, '')
  for (const name of names) {
    const found = head.find((column) => plain(column) === plain(name))
    if (found) return found
  }
  return null
}
const from = (row, column) => (column ? row[column] : '') || ''

/**
 * Wayne's gift card file. Its columns aren't known yet, so each is found by the names it could have; a file without a
 * code, a balance and an expiry column is refused, with the names it does have.
 */
function giftCardsWithCodes(file) {
  const { head, rows } = file
  const at = {
    id: columnNamed(head, ['id', 'gift card id']),
    code: columnNamed(head, ['code', 'gift card code', 'full code']),
    balance: columnNamed(head, ['balance', 'current balance', 'remaining balance', 'remaining']),
    initial: columnNamed(head, ['initial', 'initial value', 'initial balance', 'original value', 'amount', 'value']),
    expires: columnNamed(head, ['expires', 'expiry', 'expiry date', 'expiration date', 'expiration']),
    created: columnNamed(head, ['created', 'created date', 'date created', 'issued', 'purchase date']),
    recipientEmail: columnNamed(head, ['recipient email', 'recipient']),
    recipientName: columnNamed(head, ['recipient name']),
    buyerEmail: columnNamed(head, ['buyer email', 'purchaser email', 'sender email', 'buyer']),
  }
  if (!at.code || !at.balance || !at.expires) throw new Error(`${FILES.giftCards} needs a code, a balance and an expiry column. It has: ${head.join(', ')}.`)
  return rows.map((row, i) => ({
    id: from(row, at.id),
    row: i + 2,
    code: from(row, at.code),
    balance: from(row, at.balance),
    initial: from(row, at.initial),
    expires: from(row, at.expires),
    created: from(row, at.created),
    recipientEmail: emailOf(from(row, at.recipientEmail)),
    recipientName: from(row, at.recipientName),
    buyerEmail: emailOf(from(row, at.buyerEmail)),
  }))
}

/**
 * The lead's list of the same cards. It has no full codes, but it has each card's Wix id and, for those sent to somebody,
 * who to and who from, in `notification`.
 */
function giftCardsWithoutCodes(file) {
  need(FILES.giftCardsNoCodes, file.head, ['id', 'last4', 'initial', 'balance', 'expires', 'created'])
  return file.rows.map((row, i) => {
    let sent = {}
    try {
      sent = row.notification ? JSON.parse(row.notification) : {}
    } catch {
      // One Wix cut short: the card comes across without its emails.
    }
    return {
      id: row.id,
      row: i + 2,
      last4: row.last4.toUpperCase(),
      code: '',
      balance: row.balance,
      initial: row.initial,
      expires: row.expires,
      created: row.created,
      recipientEmail: emailOf(sent.recipient?.email),
      recipientName: (sent.recipient?.name ?? '').trim(),
      buyerEmail: emailOf(sent.sender?.email),
    }
  })
}

/** Each card with its code, and whatever Wayne's file leaves out from the lead's, matched by the code's last four characters. */
function joined(withCodes, lead) {
  return withCodes.map((card) => {
    const same = lead.filter((one) => one.last4 === codeKey(card.code).slice(-4))
    if (card.code === '' || same.length !== 1) return card
    const [other] = same
    return Object.fromEntries(Object.entries(card).map(([key, value]) => [key, value === '' ? (other[key] ?? '') : value]))
  })
}

/** Everything in the folder, as the planner takes it. */
export function readFolder(folder) {
  const read = (name) => parseCsv(readFileSync(path.join(folder, name), 'utf8'))
  const customers = read(FILES.customers)
  need(FILES.customers, customers.head, ['First Name', 'Last Name', 'Email 1', 'Phone 1', 'Created At (UTC+0)', 'Email subscriber status', 'SMS subscriber status'])
  const plans = read(FILES.plans)
  need(FILES.plans, plans.head, ['orderId', 'plan', 'status', 'pay', 'created', 'start', 'end', 'nextPayment', 'autoRenewCanceled', 'recurring', 'email', 'sessionsLeft'])
  const bookings = read(FILES.bookings)
  need(FILES.bookings, bookings.head, ['status', 'pay', 'payOption', 'startUTC', 'title', 'people', 'email', 'created'])
  const idColumn = columnNamed(bookings.head, ['id', 'booking id', 'full id'])
  const shortIdColumn = columnNamed(bookings.head, ['id8'])
  if (!idColumn && !shortIdColumn) throw new Error(`${FILES.bookings} has no booking id column.`)
  const firstNameColumn = columnNamed(bookings.head, ['first name'])
  const lastNameColumn = columnNamed(bookings.head, ['last name'])
  const phoneColumn = columnNamed(bookings.head, ['phone', 'phone number'])
  const amountColumn = columnNamed(bookings.head, ['amount', 'price', 'total', 'amount paid', 'paid'])
  const withCodes = existsSync(path.join(folder, FILES.giftCards))
  const lead = existsSync(path.join(folder, FILES.giftCardsNoCodes)) ? giftCardsWithoutCodes(read(FILES.giftCardsNoCodes)) : []
  if (!withCodes && lead.length === 0) throw new Error(`There is no ${FILES.giftCards} or ${FILES.giftCardsNoCodes}.`)
  const giftCards = withCodes ? joined(giftCardsWithCodes(read(FILES.giftCards)), lead) : lead
  const files = {
    contacts: customers.rows.map((row) => ({
      firstName: row['First Name'],
      lastName: row['Last Name'],
      email: emailOf(row['Email 1']),
      phone: row['Phone 1'],
      created: row['Created At (UTC+0)'],
      news: row['Email subscriber status'],
      texts: row['SMS subscriber status'],
    })),
    orders: plans.rows.map((row) => ({ ...row, email: emailOf(row.email) })),
    bookings: bookings.rows.map((row) => ({
      // The first eight characters are the key whichever file it came from, so a full id and its short form are one booking.
      key: (from(row, idColumn) || from(row, shortIdColumn)).toLowerCase().slice(0, 8),
      id: (from(row, idColumn) || from(row, shortIdColumn)).toLowerCase(),
      status: row.status,
      pay: row.pay,
      payOption: row.payOption,
      startUTC: row.startUTC,
      title: row.title,
      people: row.people,
      email: emailOf(row.email),
      created: row.created,
      firstName: from(row, firstNameColumn),
      lastName: from(row, lastNameColumn),
      phone: from(row, phoneColumn),
      amount: from(row, amountColumn),
    })),
    giftCards,
    giftCardsHaveCodes: withCodes,
    bookingsHaveAmounts: amountColumn !== null,
  }
  return { ...files, source: sourceOf(files) }
}

/**
 * Whether these are the rehearsal's files or Wix's own: every address in them is one of the rehearsal's, or none is. A
 * mix is refused, so made-up people can never be imported among real ones.
 */
export function sourceOf(files) {
  const emails = [...[...files.contacts, ...files.orders, ...files.bookings].map((row) => row.email), ...files.giftCards.flatMap((card) => [card.recipientEmail, card.buyerEmail])].filter((email) => email !== '')
  const made = emails.filter((email) => REHEARSAL_EMAIL.test(email)).length
  if (made === 0) return 'wix'
  if (made === emails.length) return 'rehearsal'
  throw new Error('These files mix the rehearsal’s made-up people with others.')
}
