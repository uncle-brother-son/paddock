import type { BookView } from '@/lib/book/book'
import { CONTACT_SUBJECT_PARAM, contactSubjectFrom } from '@/lib/contact/subjects'
import { sectionAddress } from '@/lib/modules/section'

import type { Link } from './schemas'

/** The gift card's page (WQ19): the site's own address, with no slug to pick. */
export const GIFT_CARD_ADDRESS = '/shop/gift-card'

/** The events list and the blog (W95, WQ267): the site's own addresses, as the Shop's. */
export const EVENTS_ADDRESS = '/events'
export const BLOG_ADDRESS = '/blog'

/**
 * The booking panel's link (docs/url-map.md: /book?date=&view=). The panel opens over whatever page the visitor is
 * on: every link to it inside the site asks for the panel first (components/ui/SiteLink.tsx). Followed (a new tab, a
 * link from outside), it is the home page with the panel open (W77: app/book/page.tsx). W132 (WQ481): `?view=private`
 * opens it on the Private view, either way. The address's ?date= is not read yet: the panel opens on the first day with
 * a session to book.
 */
export const BOOK_ADDRESS = '/book'

/** W132: what the address is asked for the panel's view, and the address that opens it on Private. */
export const BOOK_VIEW_PARAM = 'view'
export const BOOK_PRIVATE_ADDRESS = `${BOOK_ADDRESS}?${BOOK_VIEW_PARAM}=private`

/** The view the panel opens on for what an address or a link asked: Private only for "private", and Public for anything else. */
export const bookViewFrom = (asked: unknown): BookView => (asked === 'private' ? 'private' : 'public')

/** The view an address asks the panel to open on. */
export const bookViewOf = (href: string): BookView => bookViewFrom(new URLSearchParams(href.split('#')[0]?.split('?')[1] ?? '').get(BOOK_VIEW_PARAM))

/**
 * W106: the address of a "Cookie settings" link: no place on a page, but the cookie banner's Manage preferences, which
 * components/ui/SiteLink.tsx opens over the page the visitor is on (lib/consent/consent.ts).
 */
export const COOKIE_SETTINGS_ADDRESS = '#cookie-settings'

/** Whether an address is the booking panel's, with or without what to open it on (?date=, ?view=). */
export const isBookAddress = (href: string): boolean => href === BOOK_ADDRESS || href.startsWith(`${BOOK_ADDRESS}?`)

/**
 * The address a link goes to, or null for a link the site hides: its page, event or blog post isn't published (WQ24). W80
 * (WQ83): a link to a section of the page it is on is `#` and the section's id ("#memberships"), which
 * components/ui/SiteLink.tsx scrolls to; one whose id is not an id is hidden. W102: a link to the Contact page with a
 * subject picked carries it ("/contact?subject=exclusive-hire"), and its form opens on that subject; one the form doesn't
 * have is left off. W132: a link to the booking panel's Private view carries that.
 */
export function linkHref(link: Link): string | null {
  switch (link.destination) {
    case 'shop':
      return '/shop'
    case 'giftCard':
      return GIFT_CARD_ADDRESS
    case 'events':
      return EVENTS_ADDRESS
    case 'blog':
      return BLOG_ADDRESS
    case 'book':
      return bookViewFrom(link.bookView) === 'private' ? BOOK_PRIVATE_ADDRESS : BOOK_ADDRESS
    case 'cookieSettings':
      return COOKIE_SETTINGS_ADDRESS
    case 'external':
      return link.url
    case 'section':
      return sectionAddress(link.sectionId)
    case 'page':
    case 'event':
    case 'blogPost': {
      const linked = link.document
      if (!linked) return null
      if (linked.type === 'event') return `/events/${linked.slug}`
      if (linked.type === 'blogPost') return `${BLOG_ADDRESS}/${linked.slug}`
      if (linked.type === 'infoPage') return `/info/${linked.slug}`
      const subject = link.destination === 'page' ? contactSubjectFrom(link.subject) : null
      return `${linked.isHome ? '/' : `/${linked.slug}`}${subject ? `?${CONTACT_SUBJECT_PARAM}=${subject}` : ''}`
    }
  }
}
