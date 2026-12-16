// W104: what every email's composer shares, moved out of compose.ts word for word so the emails W104 adds
// (compose-due.ts, compose-club.ts) can use it without importing compose.ts back: what a composer is given and
// answers, the HTML and its plain text, and the few words more than one email says the same way.
import 'server-only'
import type { ReactElement } from 'react'
import { render, toPlainText } from 'react-email'
import { whenLine } from '@/lib/dates'
import type { PictureFetch, SanityPlace } from './pictures'

/** What the emails need from outside the database: the site's address for links and pictures, and the Worker's settings. */
export interface EmailConfig {
  /** W89f2: where the cards' pictures are read (Sanity's project and dataset); null: every box empty. */
  sanity: SanityPlace | null
  /** W89f2, tests only: Sanity's answer for the pictures, in place of the real read; and its time limit. */
  pictureFetch?: PictureFetch
  pictureTimeoutMs?: number
  /** The site's origin, no trailing slash ("https://thepaddockwellnessclub.co.uk"; a test copy's own on the preview). */
  site: string
  /** LINK_SIGNING_SECRET: the order's and the waivers' links. Unset, no email with a link can be made (tried again). */
  linkSecret: string | null
  /** The club's address: replies go there, and Get help with this order writes to it (L23). */
  clubAddress: string | null
  /** Where the staff's "new order to fulfil" goes. */
  staffAddress: string | null
}

export interface Attachment {
  filename: string
  content: string
  contentType: string
}

export interface ComposedEmail {
  to: string
  subject: string
  html: string
  text: string
  attachments: Attachment[]
  /** W102: where replies go, when it isn't the club's address: a contact form message's sender. */
  replyTo?: string
}

/** The row's email, nothing to send (and why, kept on the row), or a fault to try again (`retry`) or to give up on. */
/**
 * `wait` (W92g): not yet, and not a failed try: what the email says isn't settled (a membership's change still with
 * Stripe). The drain lets the row go uncounted, and a later run makes it again.
 */
export type Composed =
  | { kind: 'email'; email: ComposedEmail }
  | { kind: 'skip'; reason: string }
  | { kind: 'fault'; error: string; retry: boolean }
  | { kind: 'wait'; why: string }

export const someMoney = (money: string): boolean => Number(money) > 0
export const titleCase = (word: string): string => (word ? word.charAt(0).toUpperCase() + word.slice(1) : word)
/** "Visa •••• 4242", "Apple Pay"; null when there is no card. */
export function cardWords(card: { brand: string | null; last4: string | null; wallet?: string | null } | null): string | null {
  if (!card) return null
  if (card.wallet === 'apple_pay') return 'Apple Pay'
  if (card.wallet === 'google_pay') return 'Google Pay'
  if (!card.last4) return card.brand ? titleCase(card.brand) : null
  return `${card.brand ? titleCase(card.brand) : 'Card'} •••• ${card.last4}`
}

/**
 * What html-to-text (which react-email's `toPlainText` is, and which ships no types) hands a formatter: the element, the
 * walk over its children, and the text being built.
 */
interface TextBuilder {
  /** Adds words to the line being built. White space alone adds one space before the next word, never two, never at a line's end. */
  addInline: (text: string) => void
  openBlock: (options: { leadingLineBreaks: number }) => void
  closeBlock: (options: { trailingLineBreaks: number }) => void
  /** Every formatter by its name, html-to-text's own among them (`anchor`: a link's words, then its address). */
  options: { formatters: { anchor: TextFormatter } }
}
type TextFormatter = (element: { children: unknown[] }, walk: (nodes: unknown[], builder: TextBuilder) => void, builder: TextBuilder, options: Record<string, unknown>) => void

/** Its words stand a space apart from what is before it and after it on the line. */
const apart: TextFormatter = (element, walk, builder) => {
  builder.addInline(' ')
  walk(element.children, builder)
  builder.addInline(' ')
}

/** A link on a line of its own, written as every link is (its words, then its address): the address ends the line. */
const linkOnItsOwnLine: TextFormatter = (element, walk, builder, options) => {
  builder.openBlock({ leadingLineBreaks: 1 })
  builder.options.formatters.anchor(element, walk, builder, options)
  builder.closeBlock({ trailingLineBreaks: 1 })
}

/**
 * W90d3 (W90d2 noticed 1): how the emails' HTML reads as plain text, for a mail client that shows no HTML. The emails
 * are laid out with tables (lib/email), and to the text version a table's rows and cells were nothing: a row's cells,
 * a table's rows and two buttons side by side all ran into one line ("Subtotal£145Standard UK Delivery£4.95",
 * "…#token=abcGet help with this order"). A client that makes its own links from the text then took the next words
 * into the address. So the text is told what those pieces are:
 *  - a table row is a line of its own, and its cells stand a space apart ("Subtotal £145", "• Arrive 10 minutes…");
 *  - a part of a cell that the HTML sets apart with padding of its own (the muted note beside a name) stands apart too;
 *  - a link that stands by itself in a cell (a button, the header's wordmark) is a line of its own, so nothing follows
 *    its address but the line's end.
 * A link inside a sentence stays in its sentence, as it was. The HTML is not changed, and no table is drawn as a grid.
 */
const PLAIN_TEXT = {
  formatters: { apart, linkOnItsOwnLine },
  selectors: [
    { selector: 'tr', format: 'block', options: { leadingLineBreaks: 1, trailingLineBreaks: 1 } },
    // A table's first row starts as far below what is above it as the table itself does (html-to-text's own 2 for a table), so every gap between two blocks is as it was.
    { selector: 'tr:first-child', format: 'block', options: { leadingLineBreaks: 2, trailingLineBreaks: 1 } },
    { selector: 'td', format: 'apart' },
    { selector: 'th', format: 'apart' },
    { selector: 'td > span', format: 'apart' },
    // As react-email writes every link (its `plainTextSelectors`): no brackets round the address, and no address after words that are the address.
    { selector: 'td > a', format: 'linkOnItsOwnLine', options: { linkBrackets: false, hideLinkHrefIfSameAsText: true } },
  ],
}

/** An email's plain-text version, from its HTML: what a mail client that shows no HTML shows. */
export function plainTextOf(html: string): string {
  return toPlainText(html, PLAIN_TEXT)
}

export async function rendered(element: ReactElement): Promise<{ html: string; text: string }> {
  const html = await render(element)
  return { html, text: plainTextOf(html) }
}

export const linkMissing: Composed = { kind: 'fault', error: 'LINK_SIGNING_SECRET is not set: the email has links that can’t be signed.', retry: true }

/** When a session or an event is, as the waiver emails say it: "08:00 - Thursday 12 November - 60 min". */
export const momentLine = (startsAt: string | null, minutes: number | null): string =>
  [startsAt ? whenLine(startsAt) : null, minutes ? `${minutes} min` : null].filter((part): part is string => Boolean(part)).join(' - ')

/** A first name to greet with: the first word of what is held, else "there" (as the gift card greets). */
export const greeting = (name: string | null): string => name?.trim().split(/\s+/)[0] || 'there'

/**
 * W94a (WQ257): a booking email's session (or event) name, as its section's `name`: drawn as the order confirmation's
 * booking card draws its title (generic-email.tsx). None when it has none, as a line with no words was left out before.
 */
export const sessionName = (title: string | null): { name?: string } => (title ? { name: title } : {})
