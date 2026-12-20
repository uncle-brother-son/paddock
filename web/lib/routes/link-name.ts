import { BOOK_ADDRESS, EVENTS_ADDRESS, GIFT_CARD_ADDRESS, isBookAddress } from '@/lib/sanity/links'
import { SHOP_ADDRESS } from '@/lib/shop/listing'

import { insideAddress } from './outside'

// W132 (WQ481): a link whose words alone don't say where it goes ("Find out more", "Read more") says so to a screen
// reader, after its words and unseen: "Read more about Muck In". The words on screen stay first, so the link's name
// starts with what is seen (WCAG 2.5.3). SiteLink draws it (`about`); this says when, and what.

/** The words that say nothing on their own, in lower case. Any other words are the link's own name, and are left alone. */
const SAYS_NOTHING = new Set([
  'find out more',
  'find out',
  'more info',
  'more information',
  'more details',
  'more',
  'info',
  'details',
  'read more',
  'read on',
  'learn more',
  'discover more',
  'discover',
  'see more',
  'see all',
  'see details',
  'view',
  'view more',
  'view all',
  'view details',
  'show more',
  'explore',
  'explore more',
  'go',
  'here',
  'click here',
  'this page',
  'continue',
])

/** Whether a link's words, whatever their capitals and the mark or arrow they end in, leave a reader asking "about what?". */
export const saysNothing = (words: string): boolean => {
  const plain = words.toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, ' ').replace(/\s+/g, ' ').trim()
  return SAYS_NOTHING.has(plain)
}

/** The pages whose address is not their name as it is said. */
const CALLED: Readonly<Record<string, string>> = { '/': 'the club', [SHOP_ADDRESS]: 'the shop', [EVENTS_ADDRESS]: 'our events', [GIFT_CARD_ADDRESS]: 'the gift card', [BOOK_ADDRESS]: 'booking' }

/** What an address is called, for a link with nothing nearer to be about: "/the-experience" is "the experience", "#our-story" "our story". */
export function addressName(given: string): string {
  const href = insideAddress(given)
  if (isBookAddress(href)) return CALLED[BOOK_ADDRESS]!
  if (/^(mailto:|tel:)/i.test(href)) return href.replace(/^[a-z]+:/i, '').split('?')[0]!
  const outside = /^(?:https?:)?\/\/(?:www\.)?([^/?#]+)/i.exec(href)
  if (outside) return outside[1]!
  const [path = '', section] = href.split('#')
  const page = path.split('?')[0]!.replace(/(.)\/+$/, '$1')
  if (!section && CALLED[page]) return CALLED[page]
  const name = (section || page.split('/').at(-1) || '').replaceAll('-', ' ').trim()
  return name || CALLED['/']!
}

/**
 * What a link is about, for SiteLink's `about`: null when its words say it themselves. `subject` is the nearest name it
 * has (its card's, its module's heading); with none, it is the page the link goes to.
 */
export function linkAbout(words: string, subject: string | null | undefined, href: string): string | null {
  if (!saysNothing(words)) return null
  return subject?.trim() || addressName(href)
}
