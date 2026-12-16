import { CONTACT_SUBJECT_PARAM } from '@/lib/contact/subjects'
import { DEFAULT_SECTION_IDS } from '@/lib/modules/section'
import { BOOK_ADDRESS, EVENTS_ADDRESS, GIFT_CARD_ADDRESS } from '@/lib/sanity/links'

import { looksPersonal, type Journey } from './events'

// W106: a page's address as Google Analytics is told it. An address can hold an order's id, a booking's, a receipt's
// number, a sign-in link's token or an email address: none of them is ever sent, and nothing after `#` is even read.

/** The pages whose address names one order, booking or receipt, with what is sent in its place. */
const ONE_OF: readonly [RegExp, string][] = [
  [/^\/checkout\/confirmation\/[^/]+/, '/checkout/confirmation/[order]'],
  [/^\/account\/orders\/[^/]+/, '/account/orders/[order]'],
  [/^\/account\/bookings\/[^/]+/, '/account/bookings/[booking]'],
  [/^\/account\/events\/[^/]+/, '/account/events/[booking]'],
  [/^\/account\/membership\/receipts\/[^/]+/, '/account/membership/receipts/[receipt]'],
]

/** An id, or a long number, in any other address (a mistyped one). */
const ID_LIKE = /[0-9a-f]{8}-[0-9a-f-]{20,}|\d{6,}/gi

/** A path as it is sent: "/checkout/confirmation/[order]". */
export function cleanPath(pathname: string): string {
  let path = pathname
  try {
    path = decodeURIComponent(pathname)
  } catch {
    // As it was typed.
  }
  for (const [page, sent] of ONE_OF) path = path.replace(page, sent)
  path = path.replace(ID_LIKE, '[id]')
  return path
    .split('/')
    .map((part) => (looksPersonal(part) ? '[private]' : part))
    .join('/')
}

/** The only parts of a query that are sent: which campaign a visitor came from. */
const CAMPAIGN = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id'] as const

/** The page's address as it is sent: its origin, its clean path, and the campaign if it has one. */
export function pageLocation({ origin, pathname, search }: { origin: string; pathname: string; search: string }): string {
  const asked = new URLSearchParams(search)
  const campaign = new URLSearchParams()
  for (const name of CAMPAIGN) {
    const value = asked.get(name)
    if (value && !looksPersonal(value)) campaign.set(name, value)
  }
  const query = campaign.toString()
  return `${origin}${cleanPath(pathname)}${query ? `?${query}` : ''}`
}

/** Where the visitor came from: a page of this site as it is sent, another site by its origin alone. */
export function referrerOf(referrer: string, origin: string): string {
  if (!referrer) return ''
  try {
    const from = new URL(referrer)
    return from.origin === origin ? `${origin}${cleanPath(from.pathname)}` : `${from.origin}/`
  } catch {
    return ''
  }
}

/** The journey an address on this site belongs to, or null for a page that is of none. */
export function journeyOfAddress(address: string): Journey | null {
  const [beforeHash = '', hash = ''] = address.split('#')
  const [path = '', query = ''] = beforeHash.split('?')
  if (hash === DEFAULT_SECTION_IDS.memberships) return 'membership'
  if (hash === DEFAULT_SECTION_IDS.sessionPasses) return 'pass'
  if (path === BOOK_ADDRESS) return 'session'
  if (path === GIFT_CARD_ADDRESS) return 'gift_card'
  if (path === EVENTS_ADDRESS || path.startsWith(`${EVENTS_ADDRESS}/`)) return 'event'
  if (path === '/shop' || path.startsWith('/shop/')) return 'shop'
  const subject = new URLSearchParams(query).get(CONTACT_SUBJECT_PARAM)
  return subject ? journeyOfSubject(subject) : null
}

const SUBJECT_JOURNEYS: Readonly<Record<string, Journey>> = { bookings: 'session', 'memberships-passes': 'membership', 'exclusive-hire': 'private_hire', events: 'event', 'gift-cards-shop': 'shop' }

/** The journey a message to the club is about. */
export const journeyOfSubject = (subject: string): Journey => (Object.hasOwn(SUBJECT_JOURNEYS, subject) ? (SUBJECT_JOURNEYS[subject] ?? 'other') : 'other')
