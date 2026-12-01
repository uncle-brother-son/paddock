import type { WebsiteOrderRefusalReason } from '@/contracts/website-order'

import type { Refusal } from './place-order'

// W90b (the brief's item 7; W89c, W89c2 and W89d's "What W90b must know"): what the page does with each reason the
// Worker refuses an order for. A reason the page knows is shown in the Worker's own words: in CheckoutNotice, or under
// the field, tick or code it names. Anything else arrives with the page's own words already (lib/checkout/place-order.ts,
// `readRefusal`). One reason is drawn Figma's way rather than as the Worker's sentence: `total_changed`, Figma's
// "total changed" notice with the new figure the card pays, which is the order summary's TOTAL (the Worker's sentence
// names the amount before store credit and gift cards, which the summary shows on other lines).

/** The lines the order sent, by their place in the page's quote input (the order sends only the lines the quote kept). */
export type Kept = { bookings: readonly number[]; events: readonly number[]; products: readonly number[]; giftCards: readonly number[] }

const LISTS = ['bookings', 'events', 'products', 'giftCards'] as const

/**
 * A field's path in a refusal counts the lines as the order sent them ("bookings.0.guests.1.email" is the first
 * booking sent); the page's fields are named by their place in the quote's input, which holds every line. This turns
 * the one into the other, so the words land under the right field.
 */
export function pagePath(path: string, kept: Kept): string {
  const parts = /^([A-Za-z]+)\.(\d+)(\..*)?$/.exec(path)
  const list = LISTS.find((name) => name === parts?.[1])
  if (!parts || !list) return path
  const place = kept[list][Number.parseInt(parts[2] ?? '', 10)]
  return place === undefined ? path : `${list}.${place}${parts[3] ?? ''}`
}

/** What the page shows above Pay for a refusal: its words, or Figma's "total changed" with the new total (money text). */
export type RefusalNotice = { type: 'words'; message: string } | { type: 'total changed'; total: string }

/** A refusal as the page shows it, and what the page does next. */
export type RefusalShown = {
  /** Above Pay (CheckoutNotice); null when the words are all under fields, or (an email on file) in Contact. */
  notice: RefusalNotice | null
  /** Under the fields and ticks it names, by the page's own paths (and listed above Pay, each a link to its field). */
  fields: { path: string; reason: string; message: string }[]
  /** Codes that can't be used, to let go of, each with its words (shown under the codes field). */
  codes: { code: string; message: string }[]
  /** `email_needs_code` (WQ140): the page sends the code to the email and asks for it in Contact. */
  sendCode: boolean
  /** The figures or the lines may have changed: the page asks the checkout quote again. */
  requote: boolean
}

/** The reasons after which what the page shows may be out of date. */
const REQUOTE: ReadonlySet<WebsiteOrderRefusalReason> = new Set(['total_changed', 'line_unavailable', 'code_problem', 'refresh_needed', 'details_needed', 'terms_needed'])

export function shownFor(refusal: Refusal, kept: Kept): RefusalShown {
  const words: RefusalNotice = { type: 'words', message: refusal.message }
  const shown: RefusalShown = { notice: words, fields: [], codes: [], sendCode: false, requote: refusal.reason !== null && REQUOTE.has(refusal.reason) }
  switch (refusal.reason) {
    case 'total_changed': {
      const total = refusal.toPay ?? refusal.amountDue
      return { ...shown, notice: total === null ? words : { type: 'total changed', total } }
    }
    case 'details_needed': {
      const fields = refusal.fields.map((field) => ({ ...field, path: pagePath(field.path, kept) }))
      // With fields named, they are the notice (each a link to its field); with none, the Worker's sentence.
      return { ...shown, fields, notice: fields.length > 0 ? null : words }
    }
    case 'terms_needed': {
      const fields = refusal.ticks.map((tick) => ({ path: `agreed.${tick}`, reason: 'not_confirmed', message: refusal.message }))
      return { ...shown, fields, notice: fields.length > 0 ? null : words }
    }
    case 'code_problem':
      return { ...shown, codes: refusal.codes }
    case 'email_needs_code':
      // Contact shows these words where the code is typed (the same sentence): not twice.
      return { ...shown, notice: null, sendCode: true }
    default:
      return shown
  }
}
