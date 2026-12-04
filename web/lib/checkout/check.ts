import type { BagCheckoutAnswer } from '@/contracts/bag'

// W90a (W89b report; backend log 17): what stops Pay, and where each problem is shown. The Worker's checkout quote
// names every field it can't go ahead without (`checkout.fields`, by its place in the request: "bookings.0.guests.1.
// email"); the page adds only what the quote doesn't see: a guest's email, the two halves of a name (the quote takes
// one name), and the ticks. Each problem has the id of the field it is about, so CheckoutNotice links to it and the
// field shows the same words beneath it.

/** A problem the page shows: its place (the quote's path, or the page's own), its words, and the field's id. */
export type Problem = { path: string; message: string; fieldId: string }

/** A field's id in the page, from its path: "bookings.0.guests.1.email" is "checkout-bookings-0-guests-1-email". */
export const fieldIdOf = (path: string): string => `checkout-${path.replace(/[^A-Za-z0-9]+/g, '-')}`

/**
 * Where a quote's path is shown: a person's one `name` under their First name (the page asks it in two fields); a
 * whole list missing ("bookings.0.guests") or a whole address ("delivery.address") at its first field.
 */
export function shownAt(path: string): string {
  if (/\.(guests|attendees)\.\d+\.name$/.test(path)) return path.replace(/\.name$/, '.firstName')
  if (/^(bookings|events)\.\d+\.(guests|attendees)$/.test(path)) return `${path}.0.firstName`
  if (path === 'delivery.address') return 'delivery.address.firstName'
  return path
}

/** The words for each of the page's own checks (lib/checkout/words.ts holds them; passed in so this stays plain). */
export type OwnWords = {
  emailRequired: string
  emailInvalid: string
  /** W90d8 (WQ191): a guest's email already has an account, and the code sent to it isn't typed yet. */
  codeOwed: string
  firstName: string
  lastName: string
  terms: string
  safety: string
  eventWaiver: string
  membership: string
}

/** What the page checks itself. Each list is in the order the sections stand on the page. */
export type OwnChecks = {
  /** A guest's email in Contact (signed in: none). */
  email: string | null
  /**
   * W90d8 (WQ191): a guest's email already has an account (Contact's State=email on file, WQ140): nothing is placed
   * until the code sent to it is typed. Shown at the first of the code's fields ("contact.code").
   */
  codeOwed?: boolean
  /** Every person whose name is asked: their place ("bookings.0.guests.1") and the two halves as typed. */
  names: { path: string; firstName: string; lastName: string }[]
  /** The ticks Confirm shows (and Payment's membership agreement), and whether each is ticked. */
  ticks: { path: 'agreed.terms' | 'agreed.safety' | 'agreed.eventWaiver' | 'agreed.membership'; ticked: boolean }[]
  /**
   * W90b: the card's own fields when a card is typed in ("card.cardNumber", "card.name"): each one that isn't ready,
   * with its words (Stripe's own for what is typed wrong, the page's for one left empty). Stripe's fields are only
   * ever checked by Stripe: the page hears whether each is whole, never what is in it.
   */
  card?: { path: string; message: string }[]
}

/** A field the Worker can't go ahead without: the quote's (`checkout.fields`), or a refused order's (W90b). */
export type NamedField = { path: string; reason: string; message: string }

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/**
 * Every problem that stops Pay, in the page's order: Contact's email (or the code it was sent) first, then the Worker's fields as it lists them
 * (a person's last name beside their first), then the ticks. A name the quote already names (an empty name) isn't
 * named twice.
 */
export function problemsOf(quoteFields: BagCheckoutAnswer['fields'] | readonly NamedField[], own: OwnChecks, words: OwnWords): Problem[] {
  const problems: Problem[] = []
  const add = (path: string, message: string) => {
    if (problems.some((problem) => problem.path === path)) return
    problems.push({ path, message, fieldId: fieldIdOf(path) })
  }
  if (own.email !== null) {
    const email = own.email.trim()
    if (email === '') add('contact.email', words.emailRequired)
    else if (!EMAIL.test(email)) add('contact.email', words.emailInvalid)
  }
  if (own.codeOwed) add('contact.code', words.codeOwed)
  const named = new Map(own.names.map((person) => [person.path, person]))
  for (const field of quoteFields) {
    const person = /^(.*)\.name$/.exec(field.path)?.[1]
    // The quote takes one name, the page asks it in two fields: a name missing is shown under First name in its words.
    add(shownAt(field.path), person && field.reason === 'required' ? words.firstName : field.message)
    if (person && named.get(person)?.lastName.trim() === '') add(`${person}.lastName`, words.lastName)
  }
  // A name with one half missing goes through the quote (one name is enough for it): the page asks for both.
  for (const person of own.names) {
    if (person.firstName.trim() === '' && person.lastName.trim() !== '') add(`${person.path}.firstName`, words.firstName)
    if (person.firstName.trim() !== '' && person.lastName.trim() === '') add(`${person.path}.lastName`, words.lastName)
  }
  for (const field of own.card ?? []) add(field.path, field.message)
  for (const tick of own.ticks) if (!tick.ticked) add(tick.path, words[tick.path.slice('agreed.'.length) as 'terms' | 'safety' | 'eventWaiver' | 'membership'])
  return problems.map((problem, index) => ({ problem, index })).sort((a, b) => rank(a.problem.path) - rank(b.problem.path) || a.index - b.index).map(({ problem }) => problem)
}

/** The page's sections from the top (Figma's order), so CheckoutNotice lists problems as they stand on the page. */
const ORDER: readonly RegExp[] = [
  /^contact\./,
  /^buyer\.(firstName|lastName)$/,
  // W90d7 (WQ182): the buyer's date of birth is Contact's too, under their name (it was the offer's, below Events).
  /^buyer\.dateOfBirth$/,
  /^delivery\./,
  /^bookings\./,
  /^events\./,
  /^storeCredit\./,
  // W90b: Payment's ways to pay (a refused order's `payWith`), then the card's fields, as they stand in Payment.
  /^payWith$/,
  /^card\./,
  /^agreed\.membership$/,
  /^agreed\.safety$/,
  /^agreed\.eventWaiver$/,
  /^agreed\.terms$/,
]

function rank(path: string): number {
  const found = ORDER.findIndex((pattern) => pattern.test(path))
  // A path the list doesn't name goes last, after the last section (ranks step by 1000).
  if (found < 0) return ORDER.length * 1000
  // Lines keep their own order: a booking's fields before the next booking's.
  const line = /^(bookings|events)\.(\d+)\./.exec(path)
  return found * 1000 + (line ? Number.parseInt(line[2] ?? '0', 10) : 0)
}

/** The words under one field: the first problem at its path. */
export const problemAt = (problems: readonly Problem[], path: string): string | null => problems.find((problem) => problem.path === path)?.message ?? null
