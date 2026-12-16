import { insideAddress, leavesTheSite } from '@/lib/routes/outside'

import type { Journey } from './events'
import { cleanPath, journeyOfAddress } from './page'

// W106: which button or card link was pressed, read off the page itself: every one a module draws from Sanity is a link
// inside its section (`data-module`), so no module has to say anything, and a new one is counted from its first day.

/**
 * Where the links that are counted stand: a module's section (components/modules/content/ModuleSection.tsx), and the lists
 * of cards that are pages or rows of their own, by the name each is sent under.
 */
const LISTS: readonly [selector: string, name: string][] = [
  ['[data-shop="listing"]', 'shop-listing'],
  ['[data-shop="similar"]', 'similar-merch'],
  ['[data-events="listing"]', 'events-listing'],
  ['[data-event="others"]', 'other-events'],
  ['[data-blog="listing"]', 'blog-listing'],
]
const MODULE = ['[data-module]', ...LISTS.map(([selector]) => selector)].join(', ')

const nameOf = (section: Element): string => section.getAttribute('data-module') ?? LISTS.find(([selector]) => section.matches(selector))?.[1] ?? 'page'

/** A link's words: its heading's when it is a card with one, else its first words (a card's name, a button's label). */
function wordsOf(link: Element): string {
  const named = link.getAttribute('aria-label')?.trim()
  if (named) return named
  const heading = link.querySelector('h1, h2, h3, h4, h5, h6')?.textContent?.trim()
  if (heading) return heading
  const words = link.ownerDocument.createTreeWalker(link, 4)
  for (let node = words.nextNode(); node; node = words.nextNode()) {
    const text = node.nodeValue?.trim()
    if (text) return text
  }
  return link.querySelector('img')?.getAttribute('alt')?.trim() ?? ''
}

/** Where a link goes as it is sent: a path of the site, another site's host and path, or only that it is an email or a phone link. */
function destinationOf(href: string): string {
  const address = insideAddress(href)
  if (/^mailto:/i.test(address)) return 'email'
  if (/^tel:/i.test(address)) return 'phone'
  if (address.startsWith('#')) return address
  if (leavesTheSite(address)) {
    try {
      const { host, pathname } = new URL(address, 'https://example.com')
      return `${host}${pathname === '/' ? '' : pathname}`
    } catch {
      return 'other site'
    }
  }
  const [path = '', hash = ''] = address.split('?')[0]?.split('#') ?? []
  return `${cleanPath(path)}${hash ? `#${hash}` : ''}`
}

export type Cta = { cta_text: string; cta_destination: string; module: string; page: string; position: number; journey: Journey | null }

/**
 * The press as `cta_click` sends it, or null for a link that isn't counted: one outside a module, one in the middle of
 * running text (a paragraph's), or a list's own page numbers. `position`: the module's place among the page's modules, 1 first.
 */
export function ctaOf(pressed: Element, pathname: string): Cta | null {
  const link = pressed.closest('a[href]')
  const section = link?.closest(MODULE)
  if (!link || !section || link.closest('p, nav')) return null
  const href = link.getAttribute('href') ?? ''
  const destination = destinationOf(href)
  const contact = destination === 'email' || destination === 'phone'
  return {
    // An email's or a phone link's words are the address itself.
    cta_text: contact ? (destination === 'email' ? 'Email' : 'Phone') : wordsOf(link),
    cta_destination: destination,
    module: nameOf(section),
    page: cleanPath(pathname),
    position: [...section.ownerDocument.querySelectorAll(MODULE)].indexOf(section) + 1,
    journey: contact ? null : journeyOfAddress(insideAddress(href)),
  }
}

// --- Where the booking panel was opened from.

/** Where on the page something pressed stands. */
export function placeOf(pressed: Element): string {
  const section = pressed.closest(MODULE)
  if (section) return nameOf(section)
  if (pressed.closest('[role="dialog"][aria-label="Menu"]')) return 'menu'
  if (pressed.closest('footer')) return 'footer'
  if (pressed.closest('header')) return 'header'
  return 'page'
}

let last: { place: string; at: number } | null = null
/** How long after a press what it opened is put down to it. */
const PRESS_MS = 1500

export function notePress(pressed: Element, now: number = Date.now()): void {
  last = { place: placeOf(pressed), at: now }
}

/** Where the last press was, if it has only just been made: otherwise the panel was opened by its address or by Forward. */
export const pressedFrom = (now: number = Date.now()): string => (last && now - last.at <= PRESS_MS ? last.place : 'address')
