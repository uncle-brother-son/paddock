import { readFileSync } from 'node:fs'
import { glob } from 'node:fs/promises'
import path from 'node:path'
import { resolveSitemap } from 'next/dist/build/webpack/loaders/metadata/resolve-route-data'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import sitemap from '@/app/sitemap'
import answers from '@/lib/sanity/sample-answers.json'
import { BLOG_ADDRESS, EVENTS_ADDRESS, GIFT_CARD_ADDRESS } from '@/lib/sanity/links'
import { reads } from '@/lib/sanity/read'
import type { SitemapDocument } from '@/lib/sanity/schemas'
import { SHOP_ADDRESS } from '@/lib/shop/listing'
import { SITE_URL } from '@/lib/site'

import { oldAddressRedirect } from './old-addresses'
import { sitemapOf, type SitemapContent } from './sitemap'

// Brief W111, item 2: what sitemap.xml lists, and what it never does.

const read = vi.hoisted(() => ({ sanity: [] as unknown, shop: { items: [] as unknown[] }, giftCard: null as unknown, events: { items: [] as unknown[] } }))
vi.mock('@/lib/sanity/read', async (original) => ({ ...(await original<object>()), readSanity: async (name: string) => (name === 'sitemap' ? read.sanity : Promise.reject(new Error(`not expected: ${name}`))) }))
vi.mock('@/lib/shop/pages', () => ({ readShopCatalogue: async () => read.shop, findGiftCardPage: async () => read.giftCard }))
vi.mock('@/lib/events/pages', () => ({ readEventsCatalogue: async () => read.events }))

const doc = (type: SitemapDocument['type'], id: string, slug: string | null, updatedAt: string, isHome = false): SitemapDocument => ({ id, type, slug, isHome, updatedAt: `${updatedAt}T09:00:00Z` })

const DOCUMENTS: SitemapDocument[] = [
  doc('contentPage', 'p-home', 'home', '2026-12-16', true),
  doc('contentPage', 'p-exp', 'the-experience', '2026-12-15'),
  doc('contentPage', 'p-about', 'about', '2026-12-01'),
  doc('contentPage', 'p-shop', 'shop', '2026-12-02'),
  doc('contentPage', 'p-none', null, '2026-12-02'),
  doc('infoPage', 'i-terms', 'terms-and-conditions', '2026-12-03'),
  doc('product', 'hoodie', 'paddock-hoodie-black', '2026-12-04'),
  doc('product', 'old-tee', 'paddock-t-shirt-white', '2026-12-17'),
  doc('giftCardType', 'gift', null, '2026-12-06'),
  doc('shopSettings', 'shopSettings', null, '2026-12-05'),
  doc('event', 'aufguss', 'aufguss-session-with-henry', '2026-12-08'),
  doc('event', 'last-month', 'whisking', '2026-12-17'),
  doc('eventsSettings', 'eventsSettings', null, '2026-12-07'),
  doc('blogPost', 'b1', 'slow-weekends-in-hebden-bridge', '2026-12-10'),
  doc('blogSettings', 'blogSettings', null, '2026-12-09'),
]
const CONTENT: SitemapContent = { documents: DOCUMENTS, products: ['hoodie', 'gift'], giftCard: 'gift', events: ['aufguss'] }

const listed = (content: SitemapContent) => sitemapOf(content).map((one) => [one.url.replace(SITE_URL, ''), one.lastModified === undefined ? null : String(one.lastModified).slice(0, 10)])

describe('what sitemap.xml lists (W111)', () => {
  it('every public page, each with the day it last changed; a listing with the latest of what it shows', () => {
    expect(listed(CONTENT)).toEqual([
      ['/', '2026-12-16'],
      ['/about', '2026-12-01'],
      ['/the-experience', '2026-12-15'],
      ['/shop', '2026-12-06'],
      ['/shop/gift-card', '2026-12-06'],
      ['/shop/paddock-hoodie-black', '2026-12-04'],
      ['/events', '2026-12-08'],
      ['/events/aufguss-session-with-henry', '2026-12-08'],
      ['/blog', '2026-12-10'],
      ['/blog/slow-weekends-in-hebden-bridge', '2026-12-10'],
      ['/info/terms-and-conditions', '2026-12-03'],
    ])
  })

  it('a product, an event or a gift card that is not on sale has no page, so it is not listed', () => {
    const paths = listed({ ...CONTENT, products: [], giftCard: null, events: [] }).map(([address]) => address)
    expect(paths).toEqual(['/', '/about', '/the-experience', '/shop', '/events', '/blog', '/blog/slow-weekends-in-hebden-bridge', '/info/terms-and-conditions'])
  })

  it('with nothing in Sanity yet: the pages that are always there, with no date made up', () => {
    expect(listed({ documents: [], products: [], giftCard: null, events: [] })).toEqual([['/', null], ['/shop', null], ['/events', null], ['/blog', null]])
  })

  it('every address is under the live domain, once, and is no old address; nothing private is there', () => {
    const urls = sitemapOf(CONTENT).map((one) => one.url)
    expect(new Set(urls).size).toBe(urls.length)
    for (const url of urls) {
      expect(url.startsWith('https://thepaddockwellnessclub.co.uk/'), url).toBe(true)
      expect(url).not.toMatch(/\/(account|checkout|waiver|reminders|auth|api|book)(\/|$)/)
      expect(oldAddressRedirect(new Request(url)), url).toBeNull()
    }
  })
})

describe('/sitemap.xml', () => {
  beforeEach(() => {
    read.sanity = DOCUMENTS
    read.shop = { items: [{ card: { id: 'hoodie' } }, { card: { id: 'gift' } }] }
    read.giftCard = { giftCard: { id: 'gift' } }
    read.events = { items: [{ card: { id: 'aufguss' } }] }
  })

  it('answers with the shop\'s and the events\' own lists of what is on sale', async () => {
    expect(await sitemap()).toEqual(sitemapOf(CONTENT))
    expect(resolveSitemap(await sitemap())).toContain(`<url>\n<loc>${SITE_URL}/the-experience</loc>\n<lastmod>2026-12-15T09:00:00Z</lastmod>\n</url>`)
  })

  it('a read that fails is an error, never a shorter sitemap', async () => {
    read.sanity = Promise.reject(new Error('Sanity is away'))
    await expect(sitemap()).rejects.toThrow('Sanity is away')
  })

  it('its Sanity read takes the sample the real engine made', () => {
    expect(reads.sitemap.schema.parse(answers.sitemap)).toEqual(answers.sitemap)
    expect(answers.sitemap.map((one) => [one.type, one.slug, one.isHome])).toEqual([
      ['contentPage', 'home', true],
      ['contentPage', 'the-experience', false],
      ['contentPage', null, false],
      ['product', 'paddock-hoodie-black', false],
      ['giftCardType', null, false],
      ['shopSettings', null, false],
    ])
  })
})

describe('canonical addresses: the live domain plus the page\'s path (W111)', () => {
  const WEB = path.resolve(__dirname, '../..')
  /** Every page a visitor can find, and the path it says is its own. */
  const PUBLIC: Record<string, string> = {
    'app/page.tsx': "path: '/'",
    'app/[slug]/page.tsx': 'path: `/${',
    'app/info/[slug]/page.tsx': 'path: `/info/${',
    'app/shop/page.tsx': 'path: SHOP_ADDRESS',
    'app/shop/[slug]/page.tsx': 'path: `/shop/${',
    'app/shop/gift-card/page.tsx': 'path: GIFT_CARD_ADDRESS',
    'app/events/page.tsx': 'path: EVENTS_ADDRESS',
    'app/events/[slug]/page.tsx': 'path: `/events/${',
    'app/blog/page.tsx': 'path: BLOG_ADDRESS',
    'app/blog/[slug]/page.tsx': 'path: `${BLOG_ADDRESS}/${',
  }
  const source = (file: string) => readFileSync(path.join(WEB, file), 'utf8')

  it.each(Object.entries(PUBLIC))('%s says its own path', (file, own) => {
    expect(source(file)).toContain(own)
  })

  it('/book is the home page with the panel open, so it has the home page\'s metadata', () => {
    expect(source('app/book/page.tsx')).toContain('export const generateMetadata = homeMetadata')
  })

  it('every other page is out of search, so a new page has to be put in one list or the other', async () => {
    const rest: string[] = []
    for await (const file of glob('app/**/page.tsx', { cwd: WEB })) if (!(file in PUBLIC) && file !== 'app/book/page.tsx') rest.push(file)
    for (const file of rest) expect(file.startsWith('app/account/') || source(file).includes('robots: { index: false, follow: false }'), file).toBe(true)
  })

  it('the listings\' and the gift card\'s paths', () => {
    expect([SHOP_ADDRESS, GIFT_CARD_ADDRESS, EVENTS_ADDRESS, BLOG_ADDRESS]).toEqual(['/shop', '/shop/gift-card', '/events', '/blog'])
  })

  it('the paths are made whole by the live domain, whichever host serves the page', () => {
    expect(source('app/layout.tsx')).toContain('metadataBase: new URL(SITE_URL)')
    expect(SITE_URL).toBe('https://thepaddockwellnessclub.co.uk')
  })
})
