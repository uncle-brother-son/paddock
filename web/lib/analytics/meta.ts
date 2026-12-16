import { allows } from '@/lib/consent/consent'
import { META_PIXEL_ID } from '@/lib/site'

import { deleteCookies } from './cookies'
import type { AnalyticsItem, EventName } from './events'

// Brief W109: the Meta Pixel in the browser. Nothing of Meta's is loaded, and nothing is sent, until the visitor has
// allowed advertising cookies (lib/consent/consent.ts); turned off again, it stops at once and its cookies are deleted.
// This file is the only one that speaks to Meta, and only ./ga.ts calls it: every event here is made from the Google
// Analytics event sent at the same moment (`metaEventOf`), after that event's own cleaning, so the two can't drift apart.

/** The calls the site makes; Meta's own function, once its script is there, or the list it reads when it comes. */
type Fbq = {
  (...call: unknown[]): void
  callMethod?: (...call: unknown[]) => void
  queue: unknown[][]
  push: Fbq
  loaded: boolean
  version: string
  disablePushState: boolean
  allowDuplicatePageViews: boolean
}
type MetaWindow = Window & { fbq?: Fbq; _fbq?: Fbq }
const metaWindow = (): MetaWindow => window as unknown as MetaWindow

/** The club's Pixel, in a production build only: `next dev`, the tests and the stories send Meta nothing. */
const pixelId = (): string | null => (process.env.NODE_ENV === 'production' ? META_PIXEL_ID : null)

// --- Which event each one is.

export type MetaEventName = 'PageView' | 'ViewContent' | 'AddToCart' | 'InitiateCheckout' | 'AddPaymentInfo' | 'Purchase' | 'Lead' | 'CompleteRegistration'
export type MetaEvent = { name: MetaEventName; params: Record<string, unknown> }

/** What Google Analytics is sent (`cleanEvent`): only what may be sent at all, and nothing that looks personal. */
type Sent = Readonly<Record<string, unknown>>

const itemsIn = (sent: Sent): Partial<AnalyticsItem>[] => (Array.isArray(sent.items) ? (sent.items as Partial<AnalyticsItem>[]) : [])
const idsOf = (items: Partial<AnalyticsItem>[]): string[] => [...new Set(items.flatMap((item) => (item.item_id ? [item.item_id] : [])))]
const countOf = (items: Partial<AnalyticsItem>[]): number => items.reduce((sum, item) => sum + (item.quantity ?? 1), 0)

const money = (value: unknown) => (typeof value === 'number' ? { value, currency: 'GBP' } : {})

/** What is being looked at or added: its ids, its name (the first item's, unless it has one of its own) and its value. */
function content(items: Partial<AnalyticsItem>[], value: unknown, name: unknown = items[0]?.item_name) {
  return { content_ids: idsOf(items), content_type: 'product', ...(typeof name === 'string' ? { content_name: name } : {}), ...money(value) }
}

/** The lowest price in a list, which is what its cards say "from". */
function lowestOf(items: Partial<AnalyticsItem>[]): number | undefined {
  const prices = items.flatMap((item) => (item.price === undefined ? [] : [item.price]))
  return prices.length > 0 ? Math.min(...prices) : undefined
}

/**
 * Meta's own event for one of Google Analytics', or null for one Meta isn't told of. docs/analytics.md has the table.
 */
export function metaEventOf(name: EventName, sent: Sent): MetaEvent | null {
  const items = itemsIn(sent)
  switch (name) {
    case 'page_view':
      return { name: 'PageView', params: {} }
    case 'view_item':
      return { name: 'ViewContent', params: content(items, sent.value) }
    case 'view_item_list':
      // The memberships and the passes have no page each: their list is what is looked at. Shops' and events' lists are not told.
      return sent.journey === 'membership' || sent.journey === 'pass' ? { name: 'ViewContent', params: content(items, lowestOf(items), sent.item_list_name) } : null
    case 'book_open':
      // No session is chosen yet, so there is no id and no price to give.
      return { name: 'ViewContent', params: { content_type: 'product', content_name: 'Book a session' } }
    case 'add_to_cart':
      return { name: 'AddToCart', params: content(items, sent.value) }
    case 'membership_offer_taken':
      // The checkout's own offer, put in the bag there.
      return { name: 'AddToCart', params: content(items, lowestOf(items)) }
    case 'begin_checkout':
      return { name: 'InitiateCheckout', params: { ...money(sent.value), num_items: countOf(items), content_ids: idsOf(items) } }
    case 'add_payment_info':
      return { name: 'AddPaymentInfo', params: money(sent.value) }
    case 'purchase':
      return {
        name: 'Purchase',
        params: {
          ...money(sent.value),
          content_type: 'product',
          content_ids: idsOf(items),
          contents: items.map((item) => ({ id: item.item_id, quantity: item.quantity ?? 1, ...(item.price === undefined ? {} : { item_price: item.price }) })),
          num_items: countOf(items),
        },
      }
    case 'generate_lead':
      return { name: 'Lead', params: { content_name: 'contact' } }
    case 'sign_up':
      return { name: 'Lead', params: { content_name: 'newsletter' } }
    case 'account_created':
      return { name: 'CompleteRegistration', params: {} }
    default:
      return null
  }
}

// --- The address. Meta's script sends the window's whole address, and the page before it, with every event, and gives
// no way to send another. So nothing is sent from a page whose address holds a link's token or an email address: an
// order's, a waiver's or a reminder's link (until the page has taken its token off the address), and the sign-in link.

const EMAIL = /[^\s@/?&=]+@[^\s@/?&=]+/
/** What a section's own address puts after `#`; a token has dots or an equals sign in it. */
const SECTION = /^(#[\w-]*)?$/

/** Whether an address of this site holds something Meta must never be given. */
export function holdsSecret(address: string, origin: string): boolean {
  let url: URL
  try {
    url = new URL(address)
  } catch {
    return false
  }
  if (url.origin !== origin) return false
  if (url.pathname.startsWith('/auth/') || !SECTION.test(url.hash)) return true
  let path = url.pathname
  try {
    path = decodeURIComponent(path)
  } catch {
    // As it was typed.
  }
  return EMAIL.test(path) || [...url.searchParams].some(([name, value]) => /token|email/i.test(name) || EMAIL.test(value))
}

const mustWait = (): boolean => {
  const { origin, pathname, search, hash } = window.location
  return holdsSecret(`${origin}${pathname}${search}${hash}`, origin) || holdsSecret(document.referrer, origin)
}

// --- Loading, sending and stopping.

type Call = [name: MetaEventName, params: Record<string, unknown>, eventId?: string]
type Listener = (...call: Call) => void
/** Stories' own listener: it takes every event in Meta's place, and nothing of Meta's is loaded (`hearMeta`). */
let heard: Listener | null = null

let started = false
let stopped = false
/** The page last told of: a page view is sent once for each page the visitor comes to. */
let viewed: string | null = null
/** Events held while the address can't be sent, oldest first, and the next look at it. */
let held: Call[] = []
let nextLook: ReturnType<typeof setTimeout> | null = null
/** A page takes its token off the address once it knows who is signed in; after 10 seconds it isn't going to. */
const LOOK_EVERY_MS = 250
const MOST_LOOKS = 40

function letGo(): void {
  held = []
  if (nextLook !== null) clearTimeout(nextLook)
  nextLook = null
}

/** For the tests: as a page freshly loaded. */
export function forgetMeta(): void {
  letGo()
  started = false
  stopped = false
  viewed = null
}

/** For stories: what the page sends goes to `listener`, under the same rules, until it is called again with null. */
export function hearMeta(listener: Listener | null): void {
  forgetMeta()
  heard = listener
}

/** Takes every event still to be read out of Meta's list (the site's `track`, its script's own `trackCustom`), and leaves the set-up. Says whether a page's view was one. */
function dropUnread(fbq: Fbq): boolean {
  let view = false
  for (let at = fbq.queue.length - 1; at >= 0; at -= 1) {
    const [kind, name] = fbq.queue[at] ?? []
    if (!String(kind).startsWith('track')) continue
    view ||= name === 'PageView'
    fbq.queue.splice(at, 1)
  }
  return view
}

/** Meta's function with its script on the way: loaded once, at the first event there is to send. */
function ready(id: string): Fbq {
  const site = metaWindow()
  if (started && site.fbq) {
    if (stopped) {
      stopped = false
      // While the answer was no Meta's script keeps its own page views (a page back from the browser's memory): none is sent now.
      dropUnread(site.fbq)
      site.fbq('consent', 'grant')
    }
    return site.fbq
  }
  started = true
  const fbq = ((...call: unknown[]) => (fbq.callMethod ? fbq.callMethod(...call) : void fbq.queue.push(call))) as Fbq
  fbq.queue = []
  fbq.push = fbq
  fbq.loaded = true
  fbq.version = '2.0'
  // The site sends each page's view itself (`viewMetaPage`): Meta's own watch on the address would send it twice.
  fbq.disablePushState = true
  // Without this it takes one page view a load and drops every later one, whichever page it is for.
  fbq.allowDuplicatePageViews = true
  site.fbq = fbq
  site._fbq ??= fbq
  // Meta's automatic set-up is off, for this Pixel and for the page: it would read the buttons and forms.
  fbq('set', 'autoConfig', false, id)
  fbq('set', 'autoConfig', false)
  // The ID alone: no email, phone or name is ever given to match a visitor by.
  fbq('init', id)
  const script = document.createElement('script')
  script.async = true
  script.src = 'https://connect.facebook.net/en_US/fbevents.js'
  document.head.append(script)
  return fbq
}

function give([name, params, eventId]: Call): void {
  if (heard) return eventId === undefined ? heard(name, params) : heard(name, params, eventId)
  const id = pixelId()
  if (!id) return
  if (eventId === undefined) ready(id)('track', name, params)
  else ready(id)('track', name, params, { eventID: eventId })
}

function look(left: number): void {
  nextLook = setTimeout(() => {
    nextLook = null
    if (mustWait()) {
      if (left > 1) look(left - 1)
      else letGo()
      return
    }
    const now = held
    held = []
    if (allows('advertising')) now.forEach(give)
  }, LOOK_EVERY_MS)
}

const canSend = (): boolean => typeof window !== 'undefined' && (heard !== null || pixelId() !== null) && allows('advertising')

function send(call: Call): void {
  // In the order they came: one behind another that is held waits too.
  if (held.length === 0 && !mustWait()) return give(call)
  held.push(call)
  if (nextLook === null) look(MOST_LOOKS)
}

/**
 * Sends Meta's event for one of Google Analytics', if it has one and the visitor allows it: whether it did. `sent` is
 * that event as it is cleaned (./events.ts, `cleanEvent`). `eventId`: an order's number, with its purchase.
 */
export function sendToMeta(name: EventName, sent: Sent, eventId?: string): boolean {
  if (!canSend()) return false
  const event = metaEventOf(name, sent)
  if (!event) return false
  send(eventId === undefined ? [event.name, event.params] : [event.name, event.params, eventId])
  return true
}

/** A page the visitor has come to (./ga.ts, `viewPage`): its view is sent once, as soon as it is allowed. */
export function viewMetaPage(page: string): void {
  if (viewed === page) return
  if (!canSend()) {
    // Gone on without a yes: the page last told of is one to tell of again, if it is come back to and allowed there.
    viewed = null
    return
  }
  viewed = page
  // The page before went without its address ever being fit to send: its view isn't put down to this one.
  held = held.filter(([name]) => name !== 'PageView')
  sendToMeta('page_view', {})
}

/** What Meta's script keeps in this browser besides its cookies: which kind of site the visitor last came from. */
const META_STORAGE = ['lastExternalReferrer', 'lastExternalReferrerTime']

/** Stops sending and deletes Meta's cookies: called whenever advertising cookies are not allowed. */
export function stopMeta(): void {
  // A page's view that never went is still to send, if it is allowed again on that page.
  if (held.some(([name]) => name === 'PageView')) viewed = null
  letGo()
  const { fbq } = metaWindow()
  if (started && !stopped && fbq) {
    stopped = true
    if (dropUnread(fbq)) viewed = null
    fbq('consent', 'revoke')
  }
  deleteCookies(/^_fb[pc]$/)
  try {
    for (const key of META_STORAGE) window.localStorage.removeItem(key)
  } catch {
    // The browser keeps nothing.
  }
}
