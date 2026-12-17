import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import { LIVE_HOST, SITE_URL } from '@/lib/site'

import { OLD_ADDRESSES, oldAddressRedirect, withOldAddresses } from './old-addresses'

// Brief W111, item 1: the addresses Google has for the old Wix site, each answered with one permanent redirect (301) to
// its new page, and the www address answered in one hop by the bare domain (WQ237, WQ305).

const WEB = path.resolve(__dirname, '../..')
const TEST_COPY = 'https://paddock.paddock-55d.workers.dev'
const WWW = `https://www.${LIVE_HOST}`

/** Wayne's map (briefs/paddock-redirects.md), row by row, written out again here: the code's own table is not read. */
const MAP: [from: string, to: string][] = [
  ['/contrast-therapy', '/the-experience'],
  ['/about-2', '/the-experience'],
  ['/gallery', '/the-experience'],
  ['/book-online', '/book'],
  ['/pricing-plans/list', '/memberships-and-passes'],
  ['/plan-customization', '/memberships-and-passes'],
  ['/loyalty', '/memberships-and-passes'],
  ['/referral', '/memberships-and-passes'],
  ['/my-rewards', '/memberships-and-passes'],
  ['/safety', '/info/health-and-safety'],
  ['/gift-card', '/shop/gift-card'],
  ['/category/all-products', '/shop'],
  ['/product-page/paddock-tote-bag', '/shop'],
  ['/product-page/any-other-product', '/shop'],
  ['/post/more-than-hot-cold-how-a-traditional-whisking-ritual-changed-my-view-of-sauna-culture', '/blog/more-than-hot-and-cold'],
  ['/post/slow-weekends-in-hebden-bridge-a-guide-for-visitors', '/blog/slow-weekends-in-hebden-bridge'],
  ['/post/how-contrast-therapy-helps-the-nervous-system-reset', '/blog/how-contrast-therapy-helps-the-nervous-system-reset'],
  ['/post/the-benefits-of-contrast-therapy-for-recovery-wellness', '/blog/the-benefits-of-contrast-therapy-for-recovery-wellness'],
  ['/post/any-other-post', '/blog'],
  ['/blog/categories/wellness', '/blog'],
  ['/blog/page/2', '/blog'],
  ['/service-page/private-session', '/the-experience'],
  ['/service-page/private-session/more', '/the-experience'],
  ['/sms-privacy-policy', '/info/privacy-policy'],
  ['/sms-terms-and-conditions', '/info/terms-and-conditions'],
  ['/coming-soon-01', '/'],
  ['/optin-form', '/'],
  ['/payment-request-page', '/account'],
  ['/profile/sam/profile', '/account'],
  ['/account/my-bookings', '/account'],
  ['/account/my-account', '/account'],
  ['/account/my-wallet/cards', '/account'],
  ['/members-area/my/my-account', '/account'],
]

/** Addresses the new site answers itself, and ones no one has: never touched. */
const UNTOUCHED = [
  '/', '/shop', '/contact', '/blog', '/book', '/about', '/the-experience', '/memberships-and-passes', '/events', '/smoothies', '/exclusive-hire',
  '/shop/gift-card', '/shop/paddock-hoodie-black', '/blog/more-than-hot-and-cold', '/info/health-and-safety', '/info/privacy-policy',
  '/account', '/account/bookings', '/account/bookings/11111111-1111-4111-8111-111111111111/move', '/account/events', '/account/orders', '/account/membership', '/account/passes',
  '/account/store-credit', '/account/details', '/account/preferences', '/account/close', '/checkout', '/checkout/confirmation/1042', '/auth/confirm', '/waiver', '/reminders/stop',
  '/robots.txt', '/sitemap.xml', '/api/stripe/webhook', '/api/v1/staff/whoami',
  '/nothing-here', '/gallery-two', '/safety/more', '/account/mystery', '/post', '/product-page', '/blog/categories', '/blog/page', '/profile', '/members-area', '/profiles/sam', '/blog/pages/2',
]

const answer = (url: string, method = 'GET') => oldAddressRedirect(new Request(url, { method }))
const goes = (url: string): [number, string | null] | null => {
  const response = answer(url)
  return response && [response.status, response.headers.get('location')]
}

describe('the old site\'s addresses (W111)', () => {
  it.each(MAP)('%s goes to %s for good, on the live domain and on a test copy', (from, to) => {
    expect(goes(SITE_URL + from)).toEqual([301, SITE_URL + to])
    expect(goes(TEST_COPY + from)).toEqual([301, TEST_COPY + to])
  })

  it.each(MAP)('%s: in capitals, with a trailing slash and with a query, the same one hop and no query', (from, to) => {
    for (const typed of [from.toUpperCase(), `${from}/`, `${from}//`, `${from}?utm_source=google&lang=en`, `${from.toUpperCase()}/?a=1`]) expect(goes(SITE_URL + typed), typed).toEqual([301, SITE_URL + to])
  })

  it.each(UNTOUCHED)('%s is left to the site', (pathname) => {
    for (const site of [SITE_URL, TEST_COPY, 'http://localhost:3000']) {
      expect(goes(site + pathname), site).toBeNull()
      expect(goes(`${site}${pathname}?category=apparel`), site).toBeNull()
    }
  })

  it('no target is itself an old address: never a second hop, never a loop', () => {
    for (const [, to] of MAP) for (const site of [SITE_URL, TEST_COPY]) expect(goes(site + to), to).toBeNull()
  })

  it('the code\'s own table holds these rows and no other', () => {
    const rows = OLD_ADDRESSES.map(([from, to]) => [from, to])
    const covered = new Set(MAP.map(([from]) => rows.find(([row]) => (row!.endsWith('*') ? from.startsWith(row!.slice(0, -1)) && from !== row!.slice(0, -1) : row === from))?.[0]))
    expect([...covered].sort()).toEqual(rows.map(([from]) => from).sort())
    expect(new Set(rows.map(([from]) => from)).size).toBe(rows.length)
  })

  // A row that hides a page the app has would take it off the site: every route the app has is asked for here.
  it('no row catches a page of the app', async () => {
    const { glob } = await import('node:fs/promises')
    const routes: string[] = []
    for await (const file of glob('app/**/{page,route}.{ts,tsx}', { cwd: WEB })) routes.push(file)
    expect(routes.length).toBeGreaterThan(50)
    for (const file of routes) {
      const pathname = `/${file.replace(/^app\/?/, '').replace(/\/?(page|route)\.tsx?$/, '').replace(/\[+(?:\.\.\.)?([^\]]+)\]+/g, 'x')}`
      expect(goes(SITE_URL + pathname), pathname).toBeNull()
    }
  })
})

describe('the www address (W111; WQ237)', () => {
  it.each(UNTOUCHED)('www %s: one hop to the same page on the bare domain', (pathname) => {
    expect(goes(WWW + pathname)).toEqual([301, SITE_URL + pathname])
  })

  it.each(MAP)('www %s: one hop, straight to %s', (from, to) => {
    for (const typed of [from, `${from}/`, `${from}?a=1`, from.toUpperCase()]) expect(goes(WWW + typed), typed).toEqual([301, SITE_URL + to])
  })

  it('a page\'s own query goes with it (a shop filter, a sign-in link), and a trailing slash does not cost a second hop', () => {
    expect(goes(`${WWW}/shop?category=apparel&page=2`)).toEqual([301, `${SITE_URL}/shop?category=apparel&page=2`])
    expect(goes(`${WWW}/shop/?page=2`)).toEqual([301, `${SITE_URL}/shop?page=2`])
    expect(goes(`${WWW}/`)).toEqual([301, `${SITE_URL}/`])
  })

  it('over http, with a port and in capitals: straight to the https bare domain', () => {
    for (const site of [`http://www.${LIVE_HOST}`, `${WWW}:443`, WWW.toUpperCase()]) expect(goes(`${site}/gallery`), site).toEqual([301, `${SITE_URL}/the-experience`])
    expect(goes(`http://${LIVE_HOST}/gallery`)).toEqual([301, `${SITE_URL}/the-experience`])
  })

  it('it never sends anyone to another site', () => {
    expect(goes(`${WWW}//evil.example/shop`)).toEqual([301, `${SITE_URL}//evil.example/shop`])
    expect(goes(`${WWW}/@evil.example`)).toEqual([301, `${SITE_URL}/@evil.example`])
  })

  it('only the club\'s own www: a test copy and a host that only looks like it are left alone', () => {
    for (const site of [TEST_COPY, 'https://www.example.com', `https://www.${LIVE_HOST}.example.com`, `https://shop.${LIVE_HOST}`, SITE_URL]) expect(goes(`${site}/shop`), site).toBeNull()
  })
})

describe('what the redirect itself says', () => {
  it('on a test copy it is noindex, as every answer there is (W71); on the live domain and www it is not', () => {
    expect(answer(`${TEST_COPY}/gallery`)!.headers.get('x-robots-tag')).toBe('noindex, nofollow')
    for (const site of [SITE_URL, WWW]) expect(answer(`${site}/gallery`)!.headers.get('x-robots-tag')).toBeNull()
  })

  it('it keeps browsers on https from then on, www as well', () => {
    for (const site of [SITE_URL, WWW]) expect(answer(`${site}/gallery`)!.headers.get('strict-transport-security')).toBe('max-age=31536000')
  })
})

describe('where it runs: the Worker\'s entry point, before Next is reached', () => {
  const page = new Response('the page')
  const site = () => ({ fetch: vi.fn<(request: Request, env: never, ctx: never) => Promise<Response>>(async () => page), other: 1 })

  it('an old address is answered without the site being asked', async () => {
    const inner = site()
    const answered = await withOldAddresses(inner).fetch(new Request(`${WWW}/gallery`), {} as never, {} as never)
    expect([answered.status, answered.headers.get('location')]).toEqual([301, `${SITE_URL}/the-experience`])
    expect(inner.fetch).not.toHaveBeenCalled()
  })

  it('everything else is passed on as it came, with its bindings', async () => {
    const inner = site()
    const [request, env, ctx] = [new Request(`${SITE_URL}/shop`), { A: 1 } as never, { B: 2 } as never]
    expect(await withOldAddresses(inner).fetch(request, env, ctx)).toBe(page)
    expect(inner.fetch).toHaveBeenCalledWith(request, env, ctx)
    expect(withOldAddresses(inner).other).toBe(1)
  })

  it('custom-worker.ts wraps the site in it', () => {
    expect(readFileSync(path.join(WEB, 'custom-worker.ts'), 'utf8')).toContain('export default withScheduled(withOldAddresses(openNext))')
    expect(readFileSync(path.join(WEB, 'wrangler.jsonc'), 'utf8')).toContain('"main": "custom-worker.ts"')
    expect(existsSync(path.join(WEB, 'custom-worker.ts'))).toBe(true)
  })
})
