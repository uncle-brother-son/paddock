import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GIFT_CARD_ORDER, GUEST_ORDER, MEMBER_ORDER, MERCH_ORDER, PASS_ORDER } from '@/components/checkout/sample-confirmation'
import { choiceValue, choiceOf, COOKIE_CHOICE, COOKIE_CHOICE_VERSION } from '@/lib/consent/choice'
import { allows, askIfNeeded, choose, consentStore, readChoice } from '@/lib/consent/consent'
import { ORDER_TOKEN_MARK } from '@/lib/confirmation/link'
import { META_PIXEL_ID } from '@/lib/site'

import { EVENT_PARAMS, type EventName } from './events'
import { forgetAnalytics, startAnalytics, stopAnalytics, track, viewPage } from './ga'
import { orderItems } from './items'
import { forgetMeta, holdsSecret, metaEventOf, sendToMeta, stopMeta } from './meta'
import { noteOrder, PURCHASES_KEY, reportPurchase } from './purchase'

// Brief W109: the Meta Pixel's rules. What each part of the site sends from a page is
// components/analytics/Analytics.stories.tsx; Meta's real script, in a real browser, is in docs/analytics.md.

const ORIGIN = 'https://thepaddockwellnessclub.co.uk'
const SCRIPT = 'https://connect.facebook.net/en_US/fbevents.js'
const ADS = { performance: false, advertising: true }
const STATS = { performance: true, advertising: false }
const BOTH = { performance: true, advertising: true }
const NO = { performance: false, advertising: false }
const ORDER_ID = '0b8f6a52-6c1e-4a3b-9d2f-1f5c7e9a0b11'
const NUMBER = 'PAD-10482'

type Script = { src: string; async: boolean }
type Fbq = { (...call: unknown[]): void; queue: unknown[][]; callMethod?: (...call: unknown[]) => void; disablePushState: boolean; allowDuplicatePageViews?: boolean }

/** A page in a browser, as far as Meta goes: its cookies, the scripts put in it, where it is, what it keeps. */
function browser({ at = '/', cookies = {}, referrer = '', kept = {} }: { at?: string; cookies?: Record<string, string>; referrer?: string; kept?: Record<string, string> } = {}) {
  const jar = new Map(Object.entries(cookies))
  const stored = new Map(Object.entries(kept))
  const scripts: Script[] = []
  const gone: string[] = []
  const where = (address: string) => {
    const { origin, pathname, search, hash, hostname, protocol } = new URL(`${ORIGIN}${address}`)
    return { origin, pathname, search, hash, hostname, protocol }
  }
  const location = where(at)
  const win: Record<string, unknown> & { fbq?: Fbq } = {
    location,
    localStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => void stored.set(key, value), removeItem: (key: string) => void stored.delete(key) },
  }
  vi.stubGlobal('window', win)
  vi.stubGlobal('document', {
    title: 'The Paddock Wellness Club',
    referrer,
    querySelector: () => null,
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
  /** Meta's list of calls not read yet, and, once `arrive` has run, every one its script was given. */
  const read: unknown[][] = []
  const calls = (): unknown[][] => [...read, ...(win.fbq?.queue ?? [])]
  const events = (): unknown[][] => calls().filter((call) => call[0] === 'track').map((call) => call.slice(1))
  /**
   * Meta's script comes: it reads the list, then takes each call as it is made. As fbevents.js does (found in a real
   * browser, 16 Dec), it takes one PageView a load, and drops the rest, unless the page has said they are wanted.
   */
  const arrive = () => {
    const { fbq } = win
    if (!fbq) throw new Error('Nothing of Meta is on the page')
    let seen = false
    fbq.callMethod = (...call) => {
      const view = call[0] === 'track' && call[1] === 'PageView'
      if (view && seen && fbq.allowDuplicatePageViews !== true) return
      seen ||= view
      read.push(call)
    }
    for (const call of fbq.queue.splice(0)) fbq.callMethod(...call)
  }
  return { win, jar, gone, scripts, stored, calls, events, arrive, go: (address: string) => void Object.assign(location, where(address)) }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('NEXT_PUBLIC_GA_ID', 'G-2LZ7LCVXWZ')
  forgetAnalytics()
  forgetMeta()
  consentStore.setState({ choice: null, view: 'shut', from: 'banner' })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const signUp = () => track('sign_up', { method: 'newsletter', journey: 'other' })
const ofMeta = (page: ReturnType<typeof browser>) => page.scripts.filter((script) => /facebook/.test(script.src))
const ofGoogle = (page: ReturnType<typeof browser>) => page.scripts.filter((script) => /google/.test(script.src))

describe('nothing of Meta before a yes to advertising', () => {
  const tryEverything = () => {
    viewPage('/', 'other')
    noteOrder(ORDER_ID)
    reportPurchase(ORDER_ID, NUMBER, GUEST_ORDER.order!, 'meta')
    track('account_created', { journey: 'other' })
    return sendToMeta('sign_up', { method: 'newsletter' })
  }

  it('no script, no function of its own and no event, with no choice made, after a "no", or with performance alone allowed', () => {
    for (const choice of [null, NO, STATS]) {
      const page = browser()
      if (choice) choose(choice)
      expect(tryEverything()).toBe(false)
      vi.advanceTimersByTime(60_000)
      expect([ofMeta(page), page.win.fbq, page.win._fbq]).toEqual([[], undefined, undefined])
    }
  })

  it('a yes given before there was an Advertising row is no yes: the visitor is asked again', () => {
    expect(COOKIE_CHOICE_VERSION).toBe(2)
    const page = browser({ cookies: { [COOKIE_CHOICE]: choiceValue({ ...choiceOf(BOTH, Date.now()), version: 1 }) } })
    readChoice()
    askIfNeeded()
    expect([allows('performance'), allows('advertising'), consentStore.getState().view]).toEqual([false, false, 'ask'])
    expect(tryEverything()).toBe(false)
    expect(page.scripts).toEqual([])
  })

  it('nor outside a production build', () => {
    for (const mode of ['development', 'test']) {
      vi.stubEnv('NODE_ENV', mode)
      const page = browser()
      choose(ADS)
      expect(tryEverything()).toBe(false)
      expect([page.scripts, page.win.fbq]).toEqual([[], undefined])
    }
  })
})

describe('once advertising cookies are allowed', () => {
  it('loads the club\'s Pixel once, with its automatic set-up off before it starts, and no detail of the visitor', () => {
    const page = browser()
    choose(ADS)
    viewPage('/', 'other')
    signUp()
    expect(page.scripts).toEqual([{ async: true, src: SCRIPT }])
    expect(META_PIXEL_ID).toBe('1232994682245352')
    expect(page.calls()).toEqual([
      ['set', 'autoConfig', false, META_PIXEL_ID],
      ['set', 'autoConfig', false],
      ['init', META_PIXEL_ID],
      ['track', 'PageView', {}],
      ['track', 'Lead', { content_name: 'newsletter' }],
    ])
    // Meta's own watch on the address is off: the site sends each page's view.
    expect(page.win.fbq?.disablePushState).toBe(true)
  })

  it('on the page the choice is made on, with no reload', () => {
    const page = browser()
    viewPage('/', 'other')
    expect(page.scripts).toEqual([])
    choose(ADS)
    viewPage('/', 'other')
    expect([page.scripts.length, page.events()]).toEqual([1, [['PageView', {}]]])
  })

  it('each service has its own yes: one alone is told, or both', () => {
    for (const [choice, google, meta] of [[STATS, 1, 0], [ADS, 0, 1], [BOTH, 1, 1]] as const) {
      forgetAnalytics()
      forgetMeta()
      const page = browser()
      choose(choice)
      expect(signUp()).toBe(true)
      expect([ofGoogle(page).length, ofMeta(page).length, page.events().length]).toEqual([google, meta, meta])
    }
  })

  it('a page\'s view once, each time a page is come to', () => {
    const page = browser()
    choose(ADS)
    viewPage('/', 'other')
    page.arrive()
    for (const at of ['/', '/shop', '/shop', '/']) {
      page.go(at)
      viewPage(at, 'other')
    }
    expect(page.events()).toEqual([['PageView', {}], ['PageView', {}], ['PageView', {}]])
  })
})

describe('turned off again', () => {
  it('nothing more is sent, what Meta had not read is dropped, and its cookies are deleted, and no other', () => {
    const page = browser({ cookies: { _fbp: 'fb.1.1', _fbc: 'fb.1.click', _fbother: 'kept', bag: 'kept' }, kept: { lastExternalReferrer: 'empty', lastExternalReferrerTime: '1', bag: 'kept' } })
    choose(ADS)
    viewPage('/', 'other')
    choose(NO)
    stopMeta()
    expect(page.events()).toEqual([])
    expect(page.calls().at(-1)).toEqual(['consent', 'revoke'])
    expect([...page.jar.keys()]).toEqual(['_fbother', 'bag', COOKIE_CHOICE])
    expect([...page.stored.keys()]).toEqual(['bag'])
    expect(page.gone.filter((line) => line.startsWith('_fbp='))).toEqual(['', '; Domain=thepaddockwellnessclub.co.uk', '; Domain=co.uk'].map((domain) => `_fbp=; Path=/; Max-Age=0${domain}`))
    expect(signUp()).toBe(false)
    viewPage('/shop', 'shop')
    expect(page.events()).toEqual([])
  })

  it('with Meta\'s script on the page too, and on again without loading it twice or sending what came between', () => {
    const page = browser()
    choose(ADS)
    viewPage('/', 'other')
    page.arrive()
    choose(NO)
    stopMeta()
    stopMeta()
    signUp()
    // What Meta's script does itself while it is refused: keeps its own page view for later.
    page.win.fbq?.queue.push(['trackCustom', 'PageView'], ['track', 'PageView'])
    choose(ADS)
    signUp()
    expect(page.calls().slice(3)).toEqual([['track', 'PageView', {}], ['consent', 'revoke'], ['consent', 'grant'], ['track', 'Lead', { content_name: 'newsletter' }]])
    expect(page.scripts).toHaveLength(1)
  })

  it('allowed again on the same page: its view isn\'t sent twice, but one that never went, or a page come back to, is sent', () => {
    const page = browser()
    choose(ADS)
    viewPage('/', 'other')
    // Not read by Meta yet when it was refused: never sent.
    choose(NO)
    stopMeta()
    choose(ADS)
    viewPage('/', 'other')
    expect(page.events()).toEqual([['PageView', {}]])
    page.arrive()
    for (const choice of [NO, ADS]) {
      choose(choice)
      if (choice === NO) stopMeta()
      viewPage('/', 'other')
    }
    expect(page.events()).toHaveLength(1)
    // Refused, on to another page and back, and allowed there.
    choose(NO)
    stopMeta()
    viewPage('/shop', 'shop')
    viewPage('/', 'other')
    choose(ADS)
    viewPage('/', 'other')
    expect(page.events()).toHaveLength(2)
  })

  it('a visitor who never allowed it has nothing of Meta\'s touched but a cookie left from before', () => {
    const page = browser({ cookies: { _fbp: 'fb.1.1' } })
    stopMeta()
    expect([page.win.fbq, page.scripts, [...page.jar.keys()]]).toEqual([undefined, [], []])
  })

  it('Google Analytics goes on when only advertising is turned off, and the other way about', () => {
    const page = browser({ cookies: { _ga: 'GA1', _fbp: 'fb.1.1' } })
    choose(BOTH)
    viewPage('/', 'other')
    choose(STATS)
    stopMeta()
    expect([...page.jar.keys()]).toEqual(['_ga', COOKIE_CHOICE])
    expect(track('sign_up', { method: 'newsletter', journey: 'other' }, 'google')).toBe(true)
    choose(ADS)
    stopAnalytics()
    expect([track('sign_up', { method: 'newsletter', journey: 'other' }, 'google'), track('sign_up', { method: 'newsletter', journey: 'other' }, 'meta')]).toEqual([false, true])
  })
})

// Meta's script sends the window's whole address with every event, and the address of the page before it.
describe('an address that holds a secret is never Meta\'s to send', () => {
  it.each([
    [`/checkout/confirmation/${ORDER_ID}${ORDER_TOKEN_MARK}abc`, true],
    ['/waiver#guest.5.v1.1797460081.c2ln', true],
    ['/reminders/stop#attendee.5.c2ln', true],
    ['/auth/confirm?token_hash=0123456789abcdef&type=email&next=%2F', true],
    ['/auth/confirm', true],
    ['/shop?email=x', true],
    ['/shop?who=bob%40gmail.com', true],
    ['/shop/bob%40gmail.com', true],
    ['/shop?access_token=x', true],
    ['/', false],
    ['/memberships-and-passes#memberships', false],
    ['/#main', false],
    ['/shop/%E0%A4%A', false],
    ['/shop?utm_source=facebook&utm_campaign=opening&fbclid=IwAR0abc.def_1-x', false],
    [`/checkout/confirmation/${ORDER_ID}`, false],
  ])('%s: %s', (address, secret) => {
    expect(holdsSecret(`${ORIGIN}${address}`, ORIGIN)).toBe(secret)
  })

  it('another site\'s address is its own business, and none is none', () => {
    expect([holdsSecret('https://mail.example.com/?email=x', ORIGIN), holdsSecret('', ORIGIN)]).toEqual([false, false])
  })

  it('an order opened by its link: nothing, not even the script, until its token is off the address; then each once, in order', () => {
    const page = browser({ at: `/checkout/confirmation/${ORDER_ID}${ORDER_TOKEN_MARK}secret` })
    choose(ADS)
    viewPage('/checkout/confirmation/x', 'other')
    vi.advanceTimersByTime(3000)
    expect([page.scripts, page.win.fbq]).toEqual([[], undefined])
    page.go(`/checkout/confirmation/${ORDER_ID}`)
    // One sent before the next look still waits its turn.
    signUp()
    expect(page.scripts).toEqual([])
    vi.advanceTimersByTime(250)
    expect(page.events()).toEqual([['PageView', {}], ['Lead', { content_name: 'newsletter' }]])
    vi.advanceTimersByTime(60_000)
    expect(page.events()).toHaveLength(2)
  })

  it('one that keeps its secret sends nothing, and its view is never put down to the next page', () => {
    const page = browser({ at: '/auth/confirm?token_hash=0123456789abcdef' })
    choose(ADS)
    viewPage('/auth/confirm', 'other')
    vi.advanceTimersByTime(1000)
    page.go('/account')
    viewPage('/account', 'other')
    vi.advanceTimersByTime(60_000)
    expect(page.events()).toEqual([['PageView', {}]])

    forgetMeta()
    const waiting = browser({ at: '/auth/confirm?token_hash=0123456789abcdef' })
    viewPage('/auth/confirm', 'other')
    vi.advanceTimersByTime(60_000)
    waiting.go('/account')
    vi.advanceTimersByTime(60_000)
    expect([waiting.scripts, waiting.win.fbq]).toEqual([[], undefined])
  })

  it('turned off while one waits: it never goes', () => {
    const page = browser({ at: `/checkout/confirmation/${ORDER_ID}${ORDER_TOKEN_MARK}secret` })
    choose(ADS)
    viewPage('/x', 'other')
    choose(NO)
    page.go('/')
    vi.advanceTimersByTime(60_000)
    expect(page.scripts).toEqual([])
  })

  it('and allowed again on the same page, with its address fit to send: its view goes then', () => {
    const page = browser({ at: `/checkout/confirmation/${ORDER_ID}${ORDER_TOKEN_MARK}secret` })
    choose(ADS)
    viewPage('/x', 'other')
    choose(NO)
    stopMeta()
    page.go(`/checkout/confirmation/${ORDER_ID}`)
    choose(ADS)
    viewPage('/x', 'other')
    vi.advanceTimersByTime(60_000)
    expect(page.events()).toEqual([['PageView', {}]])
  })

  it('nor the page before, where it was one of them', () => {
    const page = browser({ at: '/account', referrer: `${ORIGIN}/auth/confirm?token_hash=0123456789abcdef` })
    choose(ADS)
    viewPage('/account', 'other')
    vi.advanceTimersByTime(60_000)
    expect(page.scripts).toEqual([])
  })

  it('the pages opened by a link with a token say where they are to nobody', () => {
    const web = path.resolve(__dirname, '../..')
    for (const file of ['app/auth/confirm/page.tsx', 'app/checkout/confirmation/[order]/page.tsx', 'app/checkout/confirmation/[order]/receipt/page.tsx', 'app/waiver/page.tsx', 'app/reminders/stop/page.tsx']) {
      expect(readFileSync(path.join(web, file), 'utf8'), file).toContain("referrer: 'no-referrer'")
    }
  })
})

const TEE = { item_id: 'tee', item_name: 'The Paddock T-Shirt', item_category: 'shop' as const, price: 45, quantity: 2 }
const PLAN = { item_id: 'plan-foal', item_name: 'Foal', item_category: 'membership' as const, price: 60 }
const DEARER = { item_id: 'plan-mare', item_name: 'Mare', item_category: 'membership' as const, price: 90 }
const SOLD = { currency: 'GBP' as const, value: 90, items: [TEE], journey: 'shop' as const }

describe('each of Meta\'s events, from Google Analytics\' own', () => {
  /** What Meta is sent for an event tracked for both. */
  const sent = (send: () => unknown): unknown[][] => {
    forgetMeta()
    const page = browser()
    choose(BOTH)
    send()
    return page.events()
  }

  it('a page: PageView', () => {
    expect(sent(() => viewPage('/', 'other'))).toEqual([['PageView', {}]])
  })

  it('something to buy looked at: ViewContent, for a page of its own, the plans and the passes, and the booking panel', () => {
    expect(sent(() => track('view_item', SOLD))).toEqual([['ViewContent', { content_ids: ['tee'], content_type: 'product', content_name: 'The Paddock T-Shirt', value: 90, currency: 'GBP' }]])
    expect(sent(() => track('view_item_list', { item_list_name: 'Memberships', items: [DEARER, PLAN], journey: 'membership' }))).toEqual([['ViewContent', { content_ids: ['plan-mare', 'plan-foal'], content_type: 'product', content_name: 'Memberships', value: 60, currency: 'GBP' }]])
    expect(sent(() => track('view_item_list', { item_list_name: 'Session passes', items: [{ ...PLAN, item_category: 'pass' }], journey: 'pass' }))).toMatchObject([['ViewContent', { content_name: 'Session passes' }]])
    expect(sent(() => track('book_open', { opened_from: 'header', journey: 'session' }))).toEqual([['ViewContent', { content_type: 'product', content_name: 'Book a session' }]])
  })

  it('a list of products or events is no page about one: nothing', () => {
    for (const journey of ['shop', 'event'] as const) expect(sent(() => track('view_item_list', { item_list_name: 'Shop', items: [TEE], journey }))).toEqual([])
  })

  it('anything put in the bag: AddToCart; the checkout\'s own offer too, which no price comes with', () => {
    expect(sent(() => track('add_to_cart', SOLD))).toEqual([['AddToCart', { content_ids: ['tee'], content_type: 'product', content_name: 'The Paddock T-Shirt', value: 90, currency: 'GBP' }]])
    expect(sent(() => track('membership_offer_taken', { items: [{ item_id: 'plan-foal', item_name: 'Foal', item_category: 'membership', quantity: 1 }], journey: 'session' }))).toEqual([['AddToCart', { content_ids: ['plan-foal'], content_type: 'product', content_name: 'Foal' }]])
  })

  it('the checkout: InitiateCheckout, and AddPaymentInfo with the value alone', () => {
    expect(sent(() => track('begin_checkout', { ...SOLD, items: [TEE, PLAN] }))).toEqual([['InitiateCheckout', { value: 90, currency: 'GBP', num_items: 3, content_ids: ['tee', 'plan-foal'] }]])
    expect(sent(() => track('add_payment_info', { ...SOLD, payment_type: 'card' }))).toEqual([['AddPaymentInfo', { value: 90, currency: 'GBP' }]])
  })

  it('a message sent and a newsletter sign-up: Lead; an account: CompleteRegistration, from the one place that makes it', () => {
    expect(sent(() => track('generate_lead', { subject: 'exclusive-hire', journey: 'private_hire' }))).toEqual([['Lead', { content_name: 'contact' }]])
    expect(sent(signUp)).toEqual([['Lead', { content_name: 'newsletter' }]])
    expect(sent(() => track('account_created', { journey: 'other' }))).toEqual([['CompleteRegistration', {}]])
    const signIn = readFileSync(path.resolve(__dirname, '../../components/frame/SignInHost.tsx'), 'utf8')
    expect(signIn.match(/track\('account_created', \{ journey: 'other' \}\)/g)).toHaveLength(1)
  })

  it('and nothing for any other', () => {
    const told = (Object.keys(EVENT_PARAMS) as EventName[]).filter((name) => metaEventOf(name, { journey: 'membership' }) !== null)
    expect(told.sort()).toEqual(['account_created', 'add_payment_info', 'add_to_cart', 'begin_checkout', 'book_open', 'generate_lead', 'membership_offer_taken', 'page_view', 'purchase', 'sign_up', 'view_item', 'view_item_list'])
  })

  it('only what Google Analytics may be sent: nothing personal, wherever it was put', () => {
    const personal = { ...TEE, item_name: 'bob@gmail.com', item_variant: '07700 900123', email: 'bob@gmail.com' }
    const [event] = sent(() => track('add_to_cart', { ...SOLD, items: [personal] }))
    expect(event).toEqual(['AddToCart', { content_ids: ['tee'], content_type: 'product', value: 90, currency: 'GBP' }])
  })

  it('every place that sends once for what it shows tells the service it is asked to, and only this file speaks to Meta', () => {
    const web = path.resolve(__dirname, '../..')
    const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '--', 'app', 'components', 'features', 'lib', 'hooks'], { cwd: web, encoding: 'utf8' })
      .split('\n')
      .filter((file) => /\.(ts|tsx)$/.test(file) && !/\.(test|stories)\.tsx?$/.test(file))
    const source = files.map((file) => ({ file, text: readFileSync(path.join(web, file), 'utf8') }))
    const uses = source.flatMap(({ file, text }) => text.split('\n').filter((line) => /^\s*useTrackOnce\(/.test(line)).map((line) => ({ file, line })))
    expect(uses.length).toBeGreaterThanOrEqual(13)
    for (const { file, line } of uses) expect(line, file).toMatch(/\(to\) => .*\bto\)\)$/)
    // W111: lib/security/headers.ts lists the addresses the content security policy allows, and speaks to none of them.
    expect(source.filter(({ file, text }) => file !== 'lib/security/headers.ts' && /fbq|fbevents|connect\.facebook/.test(text)).map(({ file }) => file)).toEqual(['lib/analytics/meta.ts'])
  })
})

describe('a purchase', () => {
  const order = GUEST_ORDER.order!
  const state = (page: ReturnType<typeof browser>) => (JSON.parse(page.stored.get(PURCHASES_KEY) ?? '[]') as [string, string][])[0]?.[1]

  it('the order\'s own items and Google Analytics\' figure, with the order\'s number as the event\'s id, and nobody\'s details', () => {
    const page = browser()
    choose(ADS)
    noteOrder(ORDER_ID)
    expect(reportPurchase(ORDER_ID, NUMBER, order, 'meta')).toBe(true)
    expect(page.events()).toEqual([
      [
        'Purchase',
        {
          value: 188,
          currency: 'GBP',
          content_type: 'product',
          content_ids: ['service-contrast', 'addon-towel', 'event-aufguss', 'gift-card', 'tee-brown'],
          contents: [
            { id: 'service-contrast', quantity: 2, item_price: 15 },
            { id: 'addon-towel', quantity: 1, item_price: 3 },
            { id: 'event-aufguss', quantity: 2, item_price: 25 },
            { id: 'gift-card', quantity: 1, item_price: 60 },
            { id: 'tee-brown', quantity: 1, item_price: 45 },
          ],
          num_items: 7,
        },
        { eventID: NUMBER },
      ],
    ])
    expect(JSON.stringify(page.events())).not.toMatch(/Bob|Jim|Sam|gmail|Market|1234/)
  })

  it.each([GUEST_ORDER, MEMBER_ORDER, MERCH_ORDER, PASS_ORDER, GIFT_CARD_ORDER].map((one) => one.order!))('the same value as Google Analytics is given (order %#)', (each) => {
    const { value } = orderItems(each)
    expect(metaEventOf('purchase', { transaction_id: ORDER_ID, ...orderItems(each) })?.params.value).toBe(value)
  })

  it('once for an order to each service: not again on a refresh, whichever was allowed first', () => {
    const page = browser()
    choose(ADS)
    noteOrder(ORDER_ID)
    expect([reportPurchase(ORDER_ID, NUMBER, order, 'google'), reportPurchase(ORDER_ID, NUMBER, order, 'meta'), state(page)]).toEqual([false, true, 'meta'])
    forgetAnalytics()
    forgetMeta()
    noteOrder(ORDER_ID)
    expect(reportPurchase(ORDER_ID, NUMBER, order, 'meta')).toBe(false)
    // Performance allowed as well, with the page still open: Google Analytics has it now, and Meta no second one.
    choose(BOTH)
    startAnalytics()
    expect([reportPurchase(ORDER_ID, NUMBER, order, 'google'), state(page)]).toEqual([true, 'sent'])
    expect([reportPurchase(ORDER_ID, NUMBER, order, 'google'), reportPurchase(ORDER_ID, NUMBER, order, 'meta')]).toEqual([false, false])
    expect(page.events()).toHaveLength(1)
    const google = (page.win.dataLayer as ArrayLike<unknown>[]).map((call) => Array.from(call))
    expect(google.filter((call) => call[1] === 'purchase')).toHaveLength(1)
    expect(JSON.stringify(google)).not.toContain(NUMBER)
  })

  it('never for one sent before there was a Meta Pixel, nor one this browser didn\'t place', () => {
    const page = browser({ kept: { [PURCHASES_KEY]: JSON.stringify([[ORDER_ID, 'sent']]) } })
    choose(BOTH)
    expect([reportPurchase(ORDER_ID, NUMBER, order, 'meta'), reportPurchase('another', NUMBER, order, 'meta')]).toEqual([false, false])
    expect(page.events()).toEqual([])
  })

  it('not allowed yet: still to send, on the same page, once it is', () => {
    const page = browser()
    choose(NO)
    noteOrder(ORDER_ID)
    expect([reportPurchase(ORDER_ID, NUMBER, order, 'meta'), state(page)]).toEqual([false, 'placed'])
    choose(ADS)
    expect([reportPurchase(ORDER_ID, NUMBER, order, 'meta'), state(page)]).toEqual([true, 'meta'])
  })
})
