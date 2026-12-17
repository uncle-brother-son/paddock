import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GIFT_CARD_ORDER, GUEST_ORDER, MEMBER_ORDER, MERCH_ORDER, PASS_ORDER } from '@/components/checkout/sample-confirmation'
import { ATTENTION_BAG, ATTENTION_QUOTE, MEMBER_BAG, MEMBER_QUOTE, NON_MEMBER_BAG, NON_MEMBER_QUOTE, PASS_BAG, PASS_QUOTE, WITH_MEMBERSHIP_BAG, WITH_MEMBERSHIP_QUOTE } from '@/components/modules/bag/sample-bag'
import { samplePrivate, samplePublic } from '@/components/modules/booking/sample-book'
import { choose, consentStore } from '@/lib/consent/consent'

import { cleanEvent, EVENT_PARAMS, looksPersonal, MOST_ITEMS, type EventName } from './events'
import { forgetAnalytics, measurementId, startAnalytics, stopAnalytics, track, viewPage } from './ga'
import { amountIn, bagItems, bookingItems, journeyOf, lineItems, orderItems } from './items'
import { cleanPath, journeyOfAddress, journeyOfSubject, pageLocation, referrerOf } from './page'
import { noteOrder, PURCHASES_KEY, reportPurchase } from './purchase'

// Brief W106, part 2: Google Analytics' rules. What each button and card sends from a page is
// components/analytics/Analytics.stories.tsx.

const ID = 'G-2LZ7LCVXWZ'
const ORIGIN = 'https://www.thepaddockwellnessclub.co.uk'
const YES = { performance: true, advertising: false }
const NO = { performance: false, advertising: false }

type Script = { src: string; async: boolean }

/** A page in a browser, as far as Google Analytics goes: its cookies, the scripts put in it, where it is, what it keeps. */
function browser({ at = '/', cookies = {}, referrer = '' }: { at?: string; cookies?: Record<string, string>; referrer?: string } = {}) {
  const jar = new Map(Object.entries(cookies))
  const scripts: Script[] = []
  const gone: string[] = []
  const kept = new Map<string, string>()
  const location = { ...new URLParts(`${ORIGIN}${at}`) }
  const win: Record<string, unknown> = {
    location,
    localStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) },
  }
  vi.stubGlobal('window', win)
  vi.stubGlobal('document', {
    title: 'The Paddock Wellness Club',
    referrer,
    get cookie() {
      return [...jar].map(([name, value]) => `${name}=${value}`).join('; ')
    },
    set cookie(line: string) {
      const name = line.slice(0, line.indexOf('='))
      if (line.includes('Max-Age=0')) {
        gone.push(line)
        jar.delete(name)
      } else jar.set(name, line.slice(name.length + 1).split('; ')[0] ?? '')
    },
    createElement: () => ({ src: '', async: false }),
    head: { append: (script: Script) => scripts.push(script) },
  })
  /** Each call to Google's own function, as it reads them. */
  const calls = (): unknown[][] => ((win.dataLayer ?? []) as ArrayLike<unknown>[]).map((one) => Array.from(one))
  const events = (name?: EventName): Record<string, unknown>[] => calls().filter((call) => call[0] === 'event' && (!name || call[1] === name)).map((call) => ({ name: call[1], ...(call[2] as Record<string, unknown>) }))
  const go = (address: string) => Object.assign(location, new URLParts(`${ORIGIN}${address}`))
  return { win, jar, gone, scripts, kept, calls, events, go }
}
/** A window's location, as plain fields (a real URL's are not its own). */
class URLParts {
  origin: string
  pathname: string
  search: string
  hash: string
  hostname: string
  protocol: string
  constructor(address: string) {
    const url = new URL(address)
    this.origin = url.origin
    this.pathname = url.pathname
    this.search = url.search
    this.hash = url.hash
    this.hostname = url.hostname
    this.protocol = url.protocol
  }
}

beforeEach(() => {
  forgetAnalytics()
  consentStore.setState({ choice: null, view: 'shut', from: 'banner' })
  vi.stubEnv('NEXT_PUBLIC_GA_ID', ID)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('nothing of Google before a yes', () => {
  const tryEverything = () => {
    startAnalytics()
    viewPage('/', 'other')
    return track('sign_up', { method: 'newsletter', journey: 'other' })
  }

  it('loads nothing and sends nothing with no choice made', () => {
    const { scripts, win } = browser()
    expect(tryEverything()).toBe(false)
    expect([scripts, win.dataLayer]).toEqual([[], undefined])
  })

  it('nor after a "no", nor with only advertising allowed', () => {
    for (const choice of [NO, { performance: false, advertising: true }]) {
      const { scripts, win } = browser()
      choose(choice)
      expect(tryEverything()).toBe(false)
      expect([scripts, win.dataLayer]).toEqual([[], undefined])
    }
  })

  it('nor where the site has no measurement ID, or one that isn\'t one', () => {
    for (const id of ['', 'UA-1234', 'G-"><script>']) {
      vi.stubEnv('NEXT_PUBLIC_GA_ID', id)
      const { scripts, win } = browser()
      choose({ performance: true, advertising: true })
      expect(measurementId()).toBeNull()
      expect(tryEverything()).toBe(false)
      expect([scripts, win.dataLayer]).toEqual([[], undefined])
    }
  })
})

describe('once performance cookies are allowed', () => {
  it('refuses everything first, then grants analytics alone, and loads the tag once', () => {
    const { scripts, calls } = browser()
    choose({ performance: true, advertising: true })
    startAnalytics()
    startAnalytics()
    expect(scripts).toEqual([{ async: true, src: `https://www.googletagmanager.com/gtag/js?id=${ID}` }])
    const [first, second] = calls()
    expect(first).toEqual(['consent', 'default', { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'denied' }])
    expect(second).toEqual(['consent', 'update', { analytics_storage: 'granted' }])
    expect(JSON.stringify(calls()).match(/granted/g)).toHaveLength(2)
  })

  it('has no signals, no advertising features, and sends no page view by itself', () => {
    const { calls } = browser()
    choose(YES)
    startAnalytics()
    expect(calls().find((call) => call[0] === 'config')).toEqual([
      'config',
      ID,
      expect.objectContaining({ send_page_view: false, allow_google_signals: false, allow_ad_personalization_signals: false, allow_enhanced_conversions: false }),
    ])
  })

  it('stops at once when turned off: nothing more is sent, and its cookies are deleted, and no other', () => {
    const { win, jar, gone, events, calls } = browser({ cookies: { _ga: 'GA1.1.1', _ga_2LZ7LCVXWZ: 'GS2.1', _gallery: 'kept', bag: 'kept' } })
    choose(YES)
    startAnalytics()
    track('sign_up', { method: 'newsletter', journey: 'other' })
    expect(events()).toHaveLength(1)

    choose(NO)
    stopAnalytics()
    expect(win[`ga-disable-${ID}`]).toBe(true)
    expect(calls().at(-1)).toEqual(['consent', 'update', { analytics_storage: 'denied' }])
    expect([...jar.keys()]).toEqual(['_gallery', 'bag', 'paddock-cookie-choice'])
    // On each domain Google may have put it: the site's own, and the one above.
    expect(gone.filter((line) => line.startsWith('_ga='))).toEqual(
      ['', '; Domain=www.thepaddockwellnessclub.co.uk', '; Domain=thepaddockwellnessclub.co.uk', '; Domain=co.uk'].map((domain) => `_ga=; Path=/; Max-Age=0${domain}`),
    )
    track('sign_up', { method: 'newsletter', journey: 'other' })
    expect(events()).toHaveLength(1)
  })

  it('starts again without loading the tag a second time', () => {
    const { win, scripts, events } = browser()
    choose(YES)
    startAnalytics()
    choose(NO)
    stopAnalytics()
    choose(YES)
    startAnalytics()
    expect([scripts.length, win[`ga-disable-${ID}`]]).toEqual([1, false])
    track('sign_up', { method: 'newsletter', journey: 'other' })
    expect(events()).toHaveLength(1)
  })
})

describe('page views', () => {
  it('each page once: not again when it is drawn again, or the choice changed on it', () => {
    const { events, go } = browser()
    choose(YES)
    viewPage('/', 'other')
    viewPage('/', 'other')
    choose(YES)
    viewPage('/', 'other')
    expect(events('page_view')).toHaveLength(1)

    go('/shop')
    viewPage('/shop', 'shop')
    viewPage('/shop', 'shop')
    // And the first page again, come back to.
    go('/')
    viewPage('/', 'other')
    expect(events('page_view').map((one) => one.page_location)).toEqual([`${ORIGIN}/`, `${ORIGIN}/shop`, `${ORIGIN}/`])
  })

  it('a page already on show when the yes comes is sent then, once', () => {
    const { events } = browser()
    viewPage('/', 'other')
    choose(YES)
    viewPage('/', 'other')
    viewPage('/', 'other')
    expect(events('page_view')).toHaveLength(1)
  })

  it('says which page it came from, as that page was sent', () => {
    const { events, go } = browser({ at: '/account/orders/0b8f6a52-6c1e-4a3b-9d2f-1f5c7e9a0b11', referrer: 'https://www.google.com/search?q=bob%40gmail.com' })
    choose(YES)
    viewPage('/account/orders/x', 'other')
    go('/shop')
    viewPage('/shop', 'shop')
    expect(events('page_view').map((one) => one.page_referrer)).toEqual(['https://www.google.com/', `${ORIGIN}/account/orders/[order]`])
  })
})

// Found on the real site: Next puts a new page's title in a moment after the page itself, and it is empty until then.
describe('a page view waits for its page\'s own title', () => {
  let titleChanged: () => void
  let watching: number
  beforeEach(() => {
    vi.useFakeTimers()
    watching = 0
    vi.stubGlobal(
      'MutationObserver',
      class {
        constructor(told: () => void) {
          titleChanged = told
        }
        observe() {
          watching += 1
        }
        disconnect() {
          watching -= 1
        }
      }
    )
  })
  afterEach(() => void vi.useRealTimers())
  const titled = (title: string) => Object.assign(document, { title })
  const sent = (events: ReturnType<typeof browser>['events']) => events('page_view').map((one) => [one.page_location, one.page_title, one.page_referrer])

  it('and is sent with it, once', () => {
    const { events, go } = browser()
    choose(YES)
    viewPage('/', 'other')
    go('/shop')
    titled('')
    viewPage('/shop', 'shop')
    viewPage('/shop', 'shop')
    titleChanged()
    expect(events('page_view')).toHaveLength(1)
    titled('Shop | The Paddock')
    titleChanged()
    vi.advanceTimersByTime(5000)
    expect(sent(events)).toEqual([[`${ORIGIN}/`, 'The Paddock Wellness Club', ''], [`${ORIGIN}/shop`, 'Shop | The Paddock', `${ORIGIN}/`]])
    expect(watching).toBe(0)
  })

  it('or without one, when none comes in a second, or the visitor has gone on: each with its own address, and none lost', () => {
    const { events, go } = browser()
    choose(YES)
    titled('')
    viewPage('/', 'other')
    vi.advanceTimersByTime(1000)
    expect(sent(events)).toEqual([[`${ORIGIN}/`, undefined, '']])
    go('/shop')
    viewPage('/shop', 'shop')
    go('/events')
    titled('Events | The Paddock')
    viewPage('/events', 'event')
    vi.advanceTimersByTime(5000)
    expect(sent(events).slice(1)).toEqual([[`${ORIGIN}/shop`, undefined, `${ORIGIN}/`], [`${ORIGIN}/events`, 'Events | The Paddock', `${ORIGIN}/shop`]])
    expect(events('page_view').map((one) => one.journey)).toEqual(['other', 'shop', 'event'])
    expect(watching).toBe(0)
  })

  it('and never goes when the choice is changed to no while it waits', () => {
    const { events } = browser()
    choose(YES)
    titled('')
    viewPage('/', 'other')
    choose(NO)
    vi.advanceTimersByTime(5000)
    expect(events('page_view')).toEqual([])
    // Changed back on the same page: its view is still to send.
    choose(YES)
    titled('Shop | The Paddock')
    viewPage('/', 'other')
    expect(events('page_view')).toHaveLength(1)
  })
})

describe('an address as it is sent', () => {
  it.each([
    ['/checkout/confirmation/0b8f6a52-6c1e-4a3b-9d2f-1f5c7e9a0b11', '/checkout/confirmation/[order]'],
    ['/checkout/confirmation/0b8f6a52-6c1e-4a3b-9d2f-1f5c7e9a0b11/receipt', '/checkout/confirmation/[order]/receipt'],
    ['/account/bookings/0b8f6a52-6c1e-4a3b-9d2f-1f5c7e9a0b11', '/account/bookings/[booking]'],
    ['/account/membership/receipts/ABC-0001', '/account/membership/receipts/[receipt]'],
    ['/x/0b8f6a52-6c1e-4a3b-9d2f-1f5c7e9a0b11', '/x/[id]'],
    ['/bob%40gmail.com', '/[private]'],
    ['/shop/paddock-tee-brown', '/shop/paddock-tee-brown'],
    ['/%E0%A4%A', '/%E0%A4%A'],
  ])('%s', (given, sent) => {
    expect(cleanPath(given)).toBe(sent)
  })

  it('keeps a campaign and drops everything else that is asked, and all after #', () => {
    expect(pageLocation({ origin: ORIGIN, pathname: '/auth/confirm', search: '?token_hash=secret&email=bob%40gmail.com&utm_source=newsletter&utm_campaign=bob%40gmail.com' })).toBe(`${ORIGIN}/auth/confirm?utm_source=newsletter`)
    const { events } = browser({ at: '/checkout/confirmation/abc?x=1#token=secret' })
    choose(YES)
    viewPage('/c', 'other')
    expect(events()[0]?.page_location).toBe(`${ORIGIN}/checkout/confirmation/[order]`)
    expect(referrerOf('not an address', ORIGIN)).toBe('')
  })

  it('is never the window\'s own in anything given to Google', () => {
    const { calls } = browser({ at: '/waiver?guest=bob%40gmail.com#t=secret-token' })
    choose(YES)
    viewPage('/waiver', 'other')
    track('sign_up', { method: 'newsletter', journey: 'other' })
    expect(JSON.stringify(calls())).not.toMatch(/secret-token|gmail|guest=/)
    // Every event says where it was itself, so Google never reads the address bar for it.
    for (const call of calls().filter((one) => one[0] === 'event' || one[0] === 'config')) expect(call[2]).toMatchObject({ page_location: `${ORIGIN}/waiver` })
  })
})

describe('what an event carries', () => {
  const item = { item_id: 'tee', item_name: 'T-Shirt', item_category: 'shop', price: 45, quantity: 1 }
  /** Every parameter there is, each with something in it. */
  const FULL: Record<string, unknown> = {
    ...Object.fromEntries(Object.values(EVENT_PARAMS).flatMap((names) => names.map((name) => [name, 'a value']))),
    transaction_id: '0b8f6a52-6c1e-4a3b-9d2f-1f5c7e9a0b11',
    item_id: 'tee',
    items: [item],
    value: 45,
    journey: 'shop',
  }

  it.each(Object.keys(EVENT_PARAMS) as EventName[])('%s: its own parameters and the journey, and nothing else it is given', (name) => {
    const sent = cleanEvent(name, { ...FULL, email: 'bob@gmail.com', order_number: 'PAD-1', name: 'Bob' })
    expect(Object.keys(sent).sort()).toEqual([...EVENT_PARAMS[name], 'journey'].sort())
  })

  it('never an email address, a phone number or an order number, wherever it was put', () => {
    for (const personal of ['bob@gmail.com', 'Email bob@gmail.com now', '07700 900123', '+44 (0)1422 123456', 'PAD-10482', 'order PAD10482']) {
      expect(looksPersonal(personal)).toBe(true)
      expect(cleanEvent('cta_click', { cta_text: personal, cta_destination: personal, module: 'hero', page: '/', position: 1 })).toEqual({ module: 'hero', page: '/', position: 1, journey: 'other' })
      expect(cleanEvent('view_item', { items: [{ ...item, item_name: personal, item_variant: personal }] })).toEqual({ items: [{ item_id: 'tee', item_category: 'shop', price: 45, quantity: 1 }], journey: 'other' })
    }
    for (const plain of ['Contrast Therapy', '2 hours for 10 people, £210', '08:00 Thursday 12 November 2026', 'Core - 10 Session Pass', 'product-tee-brown']) expect(looksPersonal(plain)).toBe(false)
  })

  it('an id is only ever an id', () => {
    expect(cleanEvent('purchase', { transaction_id: 'bob@gmail.com' })).toEqual({ journey: 'other' })
    expect(cleanEvent('purchase', { transaction_id: '0b8f6a52-6c1e-4a3b-9d2f-1f5c7e9a0b11' })).toMatchObject({ transaction_id: '0b8f6a52-6c1e-4a3b-9d2f-1f5c7e9a0b11' })
  })

  it('no more items than Google takes, and a long text cut', () => {
    expect((cleanEvent('view_cart', { items: Array.from({ length: 99 }, () => item) }).items as unknown[]).length).toBe(MOST_ITEMS)
    expect(cleanEvent('generate_lead', { subject: 'x'.repeat(300) }).subject).toHaveLength(100)
  })

  it('every event is sent from somewhere, and only lib/analytics/ga.ts speaks to Google', () => {
    const web = path.resolve(__dirname, '../..')
    const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', 'app', 'components', 'features', 'lib', 'hooks'], { cwd: web, encoding: 'utf8' })
      .split('\n')
      .filter((file) => /\.(ts|tsx)$/.test(file) && !/\.(test|stories)\.tsx?$/.test(file))
    const source = files.map((file) => ({ file, text: readFileSync(path.join(web, file), 'utf8') }))
    const sent = new Set(source.flatMap(({ text }) => [...text.matchAll(/(?:track\(|sendFrom\(from, )'([a-z_]+)'/g)].map((match) => match[1])))
    expect([...sent].sort()).toEqual(Object.keys(EVENT_PARAMS).sort())
    // W111: lib/security/headers.ts lists the addresses the content security policy allows, and speaks to none of them.
    expect(source.filter(({ file, text }) => file !== 'lib/security/headers.ts' && /dataLayer|googletagmanager|\bgtag\(/.test(text)).map(({ file }) => file)).toEqual(['lib/analytics/ga.ts'])
  })
})

describe('the items', () => {
  it('reads the Worker\'s prices out of their words', () => {
    expect([amountIn('£45'), amountIn('1308.50'), amountIn('£1,308.50'), amountIn('From £15'), amountIn('Free'), amountIn(null)]).toEqual([45, 1308.5, 1308.5, 15, undefined, undefined])
  })

  it('a bag, priced by the quote: each kind with its own item, and the Worker\'s total', () => {
    expect(bagItems(NON_MEMBER_BAG, NON_MEMBER_QUOTE)).toEqual({
      currency: 'GBP',
      value: 153,
      journey: 'session',
      items: [
        { item_id: 'contrast-therapy', item_name: 'Contrast Therapy', item_category: 'session', item_variant: 'Off-Peak', price: 15, quantity: 1 },
        { item_id: 'towel-one', item_name: 'One Towel Hire', item_category: 'add_on', price: 3, quantity: 1 },
        { item_id: 'event-aufguss', item_name: 'Aufguss Session with Henry', item_category: 'event', price: 25, quantity: 1 },
        { item_id: 'product-tee-brown', item_name: 'The Paddock T-Shirt', item_category: 'shop', item_variant: 'Medium', price: 45, quantity: 1 },
        { item_id: 'gift-card', item_name: 'Gift Card', item_category: 'gift_card', item_variant: 'digital', price: 60, quantity: 1 },
      ],
    })
    expect(bagItems(MEMBER_BAG, MEMBER_QUOTE).value).toBe(213)
    expect(bagItems(WITH_MEMBERSHIP_BAG, WITH_MEMBERSHIP_QUOTE).items.at(-1)).toEqual({ item_id: 'plan-core-4', item_name: 'Core - 4 Session Membership', item_category: 'membership', item_variant: 'monthly', price: 45, quantity: 1 })
    expect(bagItems(PASS_BAG, PASS_QUOTE)).toMatchObject({ value: 80, journey: 'pass', items: [{ item_id: 'pass-5-core', price: 80 }] })
  })

  it('a line the Worker leaves out is no item, and a gift card\'s recipient is never in one', () => {
    expect(bagItems(ATTENTION_BAG, ATTENTION_QUOTE).items.map((one) => one.item_id)).toEqual(['product-tee-brown'])
    expect(JSON.stringify(NON_MEMBER_BAG.flatMap((line) => lineItems(line, null)))).not.toMatch(/Sam|gmail|birthday/)
  })

  it('the booking panel\'s choice: a public session by the person, a private hire as one', () => {
    const chosen = { people: 3, group: null, total: '45.00' }
    expect(bookingItems({ ...chosen, view: 'public', session: samplePublic('2026-11-12', '08:00') }, [{ id: 'towel-one', name: 'One Towel Hire', price: '3.00', quantity: 2 }])).toEqual([
      { item_id: 'service-contrast', item_name: 'Contrast Therapy', item_category: 'session', item_variant: 'Off-Peak', price: 15, quantity: 3 },
      { item_id: 'towel-one', item_name: 'One Towel Hire', item_category: 'add_on', price: 3, quantity: 2 },
    ])
    expect(bookingItems({ ...chosen, view: 'private', total: '105.00', session: samplePrivate('2026-11-12', '08:00', 60) }, [])).toEqual([{ item_id: 'contrast-therapy', item_name: 'Contrast Therapy', item_category: 'private_hire', item_variant: 'Off-Peak', price: 105, quantity: 1 }])
  })

  it('an order: what was sold, with the discount off and postage apart, and nobody\'s details', () => {
    const guest = orderItems(GUEST_ORDER.order!)
    expect(guest).toMatchObject({ value: 188, shipping: 5, currency: 'GBP', journey: 'session' })
    expect(guest.items.map(({ item_id, price, quantity }) => [item_id, price, quantity])).toEqual([
      ['service-contrast', 15, 2],
      ['addon-towel', 3, 1],
      ['event-aufguss', 25, 2],
      ['gift-card', 60, 1],
      ['tee-brown', 45, 1],
    ])
    expect(JSON.stringify(guest)).not.toMatch(/Bob|Jim|Sam|gmail|Market|PAD-|1234/)
    // A place on a credit brought nothing in; a discount is taken off; a gift card or store credit spent is not.
    expect(orderItems(MEMBER_ORDER.order!)).toMatchObject({ value: 63, journey: 'session' })
    expect(orderItems(MERCH_ORDER.order!)).toMatchObject({ value: 139.5, shipping: 0 })
    expect(orderItems(PASS_ORDER.order!)).toMatchObject({ value: 70, journey: 'pass' })
    expect(journeyOf(orderItems(GIFT_CARD_ORDER.order!).items)).toBe('gift_card')
  })
})

describe('the journey of an address', () => {
  it.each([
    ['/book', 'session'],
    ['/events/aufguss', 'event'],
    ['/events', 'event'],
    ['/shop', 'shop'],
    ['/shop/gift-card?format=physical', 'gift_card'],
    ['/shop/tee', 'shop'],
    ['/memberships-and-passes#memberships', 'membership'],
    ['/memberships-and-passes#passes', 'pass'],
    ['/contact?subject=exclusive-hire', 'private_hire'],
    ['/about', null],
    ['/shopping', null],
  ])('%s', (address, journey) => {
    expect(journeyOfAddress(address)).toBe(journey)
  })
  it('a message\'s, by its subject', () => {
    expect(['exclusive-hire', 'general', 'constructor'].map(journeyOfSubject)).toEqual(['private_hire', 'other', 'other'])
  })
})

describe('a purchase', () => {
  const ORDER_ID = '0b8f6a52-6c1e-4a3b-9d2f-1f5c7e9a0b11'
  /** To Google Analytics (to Meta: ./meta.test.ts). */
  const report = () => reportPurchase(ORDER_ID, 'PAD-10482', GUEST_ORDER.order!, 'google')

  it('once for an order placed here: not again on a refresh, or back from the bank', () => {
    const page = browser()
    choose(YES)
    noteOrder(ORDER_ID)
    expect(report()).toBe(true)
    expect(report()).toBe(false)
    // The page loaded again, the order noted again as it is settled on the way back.
    forgetAnalytics()
    noteOrder(ORDER_ID)
    expect(report()).toBe(false)
    expect(page.events('purchase')).toHaveLength(1)
    expect(page.events('purchase')[0]).toMatchObject({ transaction_id: ORDER_ID, value: 188, currency: 'GBP', shipping: 5, journey: 'session' })
    expect(JSON.stringify(page.calls())).not.toContain('PAD-10482')
  })

  it('not for an order this browser never placed (its email opened on another device)', () => {
    const page = browser()
    choose(YES)
    expect(report()).toBe(false)
    expect(page.events('purchase')).toEqual([])
  })

  it('with nothing allowed it isn\'t sent, and is still to send if the visitor then allows it', () => {
    const page = browser()
    choose(NO)
    noteOrder(ORDER_ID)
    expect(report()).toBe(false)
    expect(JSON.parse(page.kept.get(PURCHASES_KEY) ?? '')).toEqual([[ORDER_ID, 'placed']])
    choose(YES)
    expect(report()).toBe(true)
    expect(page.events('purchase')).toHaveLength(1)
  })

  it('never, rather than twice, where the browser keeps nothing', () => {
    const page = browser()
    choose(YES)
    noteOrder(ORDER_ID)
    page.win.localStorage = {
      getItem: () => JSON.stringify([[ORDER_ID, 'placed']]),
      setItem: () => {
        throw new Error('full')
      },
    }
    expect(report()).toBe(false)
    expect(page.events('purchase')).toEqual([])
  })
})
