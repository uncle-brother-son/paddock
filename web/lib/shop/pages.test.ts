import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { reads } from '@/lib/sanity/read'
import answers from '@/lib/sanity/sample-answers.json'

import type { Shop, ShopGiftCardPage, ShopProduct } from './read'

// Brief W74, item 5: what /shop and /shop/[slug] answer. A product shows only when it is published in Sanity and on
// sale in the database; an old slug is a permanent redirect (W72a), anything else a 404. Sanity is stood in for by
// the samples its own engine made (lib/sanity/sample-answers.json: the Herd Hoodie in Moss and in Sand, the gift
// card, Shop settings), the Worker's read by a shop made here. Brief W76, item 6: what /shop/gift-card answers.

const fetched = vi.hoisted(() => vi.fn())
const readShop = vi.hoisted(() => vi.fn())
const readShopGiftCard = vi.hoisted(() => vi.fn())
const kept =vi.hoisted(() => ({ calls: [] as Array<{ keys: unknown; options: unknown }> }))
vi.mock('@sanity/client', () => ({ createClient: () => ({ fetch: fetched }) }))
// Outside a request there is nothing to wait for.
vi.mock('next/server', () => ({ connection: async () => undefined }))
// React's `cache` shares a read inside one request; here every call is its own.
vi.mock('react', async (original) => ({ ...(await original<typeof import('react')>()), cache: <T>(read: T) => read }))
// Next's data cache: here it keeps nothing, and says what it was asked to keep and for how long.
vi.mock('next/cache', () => ({
  unstable_cache: <T>(read: T, keys: unknown, options: unknown): T => {
    kept.calls.push({ keys, options })
    return read
  },
}))
vi.mock('@/server/rules/shop/reads', () => ({ readShop, readShopGiftCard }))
// W75: lib/shop/read.ts reads the events too; the shop's pages never ask for them.
vi.mock('@/server/rules/shop/events', () => ({ readShopEvents: vi.fn(), readShopEvent: vi.fn() }))
// W77: and the booking panel's add-ons, which the frame asks for (lib/book/read.ts).
vi.mock('@/server/rules/shop/booking', () => ({ readShopAddons: vi.fn() }))
// W81: and the memberships and passes, which their modules ask for (lib/memberships/pages.ts).
vi.mock('@/server/rules/shop/memberships', () => ({ readShopMemberships: vi.fn() }))

const { findGiftCardPage, findProductPage, readShopCatalogue } = await import('./pages')
const { SHOP_KEPT_SECONDS } = await import('./read')

const size = (name: string, available = true) => ({ size: name, available, price: '60.00', memberPrice: '54.00', priceBeforeSale: null, percentOff: null })
const onSale = (id: string, over: Partial<ShopProduct> = {}): ShopProduct => ({
  sanityId: id,
  category: 'cat-apparel',
  fulfilmentMethod: 'both',
  price: '60.00',
  from: false,
  memberPrice: '54.00',
  priceBeforeSale: null,
  percentOff: null,
  soldOut: false,
  sizes: [size('S'), size('M', false)],
  ...over,
})
const shopOf = (over: Partial<Shop> = {}): Shop => ({
  products: [onSale('prod-1'), onSale('prod-2', { category: null })],
  categories: [{ sanityId: 'cat-apparel', title: 'Apparel' }],
  giftCards: [{ sanityId: 'gift', lowestAmount: '15.00' }],
  ...over,
})

/** W76a's read of the gift card type, as it is live: five presets, Other from £1 to £1,000, six months. */
const giftCardOnSale = (over: Partial<ShopGiftCardPage> = {}): ShopGiftCardPage => ({
  sanityId: 'gift',
  amounts: ['15.00', '30.00', '60.00', '90.00', '150.00'],
  other: { lowest: '1.00', highest: '1000.00' },
  expiryMonths: 6,
  ...over,
})

/**
 * W90c6 (WQ168): the Shipping & Returns info page Site settings names, the info page sample's parts under its own
 * title and slug (as on live: Site settings' Shipping & Returns Page is "shipping-and-returns").
 */
const SHIPPING_PAGE = { ...answers.infoPage, id: 'info-shipping-and-returns', title: 'Shipping & Returns', slug: 'shipping-and-returns' }
const SITE_SETTINGS = { ...answers.siteSettings, shippingReturnsPage: { title: 'Shipping & Returns', slug: 'shipping-and-returns' } }

/**
 * Sanity, answering by the query it is sent. `giftCard`: what it publishes of the gift card (null: nothing).
 * `site`: Site settings; `infoPages`: the info pages it publishes, by slug.
 */
const sanity = (
  products: Record<string, unknown>,
  moved: Record<string, { slug: string; isHome: boolean }> = {},
  giftCard: unknown = answers.giftCard,
  { site = SITE_SETTINGS as unknown, infoPages = { 'shipping-and-returns': SHIPPING_PAGE } as Record<string, unknown> } = {},
) => {
  fetched.mockImplementation(async (query: string, params: { slug?: string; type?: string }) => {
    if (query === reads.movedSlug.query) return moved[`${params.type} ${params.slug}`] ?? null
    if (query === reads.product.query) return products[params.slug ?? ''] ?? null
    if (query === reads.productCards.query) return answers.productCards
    if (query === reads.giftCard.query) return giftCard
    if (query === reads.shopSettings.query) return answers.shopSettings
    if (query === reads.siteSettings.query) return site
    if (query === reads.infoPage.query) return infoPages[params.slug ?? ''] ?? null
    throw new Error(`A read the shop's pages should not make: ${query.slice(0, 60)}`)
  })
}

/** How many times Sanity was sent a query. */
const asked = (query: string) => fetched.mock.calls.filter(([sent]) => sent === query).length

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SANITY_PROJECT_ID', 'project')
  vi.stubEnv('NEXT_PUBLIC_SANITY_DATASET', 'production')
  readShop.mockResolvedValue(shopOf())
  readShopGiftCard.mockResolvedValue(giftCardOnSale())
})
afterEach(() => {
  vi.unstubAllEnvs()
  fetched.mockReset()
  readShop.mockReset()
  readShopGiftCard.mockReset()
})

describe('the Shop, at /shop', () => {
  it("is Shop settings, every product that is published and on sale as its card, the gift card, and the Worker's categories", async () => {
    sanity({})
    const { settings, items, categories } = await readShopCatalogue()
    expect(settings?.title).toBe('Shop')
    // W124: each with its place in the Featured order, which only a dragged product has.
    expect(items.map((item) => item.rank)).toEqual([null, '0|100008:', null])
    // Sanity's order (newest first), then the gift card.
    expect(items.map((item) => [item.card.id, item.card.href, item.category])).toEqual([
      ['prod-2', '/shop/herd-hoodie-sand', null],
      ['prod-1', '/shop/herd-hoodie-moss', 'cat-apparel'],
      ['gift', '/shop/gift-card', 'cat-apparel'],
    ])
    expect(items.find((item) => item.card.id === 'gift')?.card.price).toEqual({ now: '£15', from: true, before: null })
    expect(categories).toEqual([{ id: 'cat-apparel', slug: 'apparel', title: 'Apparel' }])
  })
  it('a product published in Sanity but not on sale in the database is not listed', async () => {
    sanity({})
    readShop.mockResolvedValue(shopOf({ products: [onSale('prod-1')] }))
    expect((await readShopCatalogue()).items.map((item) => item.card.id)).toEqual(['prod-1', 'gift'])
  })
  it('a shop that could not be read is an error, never an empty shop', async () => {
    sanity({})
    readShop.mockRejectedValue(new Error('The database connection is not set up'))
    await expect(readShopCatalogue()).rejects.toThrow('The database connection is not set up')
  })
})

describe('a product, at /shop/[slug]', () => {
  it('published in Sanity and on sale in the database: its page, with its sizes, its family and Similar Merch', async () => {
    sanity({ 'herd-hoodie-moss': answers.product })
    const { page, movedTo } = await findProductPage('herd-hoodie-moss')
    expect(movedTo).toBeNull()
    expect([page?.product.slug, page?.view.id, page?.view.name, page?.view.colourName]).toEqual(['herd-hoodie-moss', 'prod-1', 'Herd Hoodie', 'Moss'])
    expect(page?.view.price).toEqual({ now: '£60', from: false, before: null, member: '£54' })
    expect(page?.view.sizes.map((one) => [one.size, one.available])).toEqual([
      ['S', true],
      ['M', false],
    ])
    // Its family: itself and the Sand one, which is on sale.
    expect(page?.view.colours.map((colour) => [colour.name, colour.current])).toEqual([
      ['Moss', true],
      ['Sand', false],
    ])
    // W90c6 (WQ169): Shop settings' own "both" line (the sample's editor typed one).
    expect(page?.view.fulfilment).toBe('Sent to you, or collected from the Paddock.')
    // W90c6 (WQ168): the Shipping & Returns info page Site settings names, its parts and its address; read once.
    expect([page?.view.shipping?.title, page?.view.shipping?.href, page?.view.shipping?.sections.length]).toEqual(['Shipping & Returns', '/info/shipping-and-returns', answers.infoPage.sections.length])
    expect(page?.view.shipping?.intro).toEqual(answers.infoPage.intro)
    expect([asked(reads.siteSettings.query), asked(reads.infoPage.query)]).toEqual([1, 1])
    expect(fetched).toHaveBeenCalledWith(reads.infoPage.query, { slug: 'shipping-and-returns' })
  })
  it('W90c6 (WQ169): a line Shop settings leaves empty shows the site’s own words, never a blank', async () => {
    sanity({ 'herd-hoodie-moss': answers.product })
    // The sample's "delivery only" is an empty string and its "collection only" was never set.
    readShop.mockResolvedValue(shopOf({ products: [onSale('prod-1', { fulfilmentMethod: 'shipping' }), onSale('prod-2', { fulfilmentMethod: 'pickup' })] }))
    expect((await findProductPage('herd-hoodie-moss')).page?.view.fulfilment).toBe('Delivery only.')
    sanity({ 'herd-hoodie-sand': { ...answers.product, id: 'prod-2', slug: 'herd-hoodie-sand' } })
    expect((await findProductPage('herd-hoodie-sand')).page?.view.fulfilment).toBe('Collection from the Paddock only.')
  })
  it('W90c6 (WQ168): no Shipping & returns tab when Site settings names no page, the page is not published, or it has no words', async () => {
    const shippingOf = async (options: Parameters<typeof sanity>[3]) => {
      sanity({ 'herd-hoodie-moss': answers.product }, {}, answers.giftCard, options)
      return (await findProductPage('herd-hoodie-moss')).page?.view.shipping
    }
    fetched.mockClear()
    await expect(shippingOf({ site: { ...SITE_SETTINGS, shippingReturnsPage: null } })).resolves.toBeNull()
    // No page named: the info page is not asked for.
    expect(asked(reads.infoPage.query)).toBe(0)
    await expect(shippingOf({ infoPages: {} })).resolves.toBeNull()
    await expect(shippingOf({ infoPages: { 'shipping-and-returns': { ...SHIPPING_PAGE, subHeading: null, intro: [], body: [], sections: [], closing: [] } } })).resolves.toBeNull()
    // Site settings that can't be read is none, as the frame takes it: the page still stands, without the tab.
    await expect(shippingOf({ site: null })).resolves.toBeNull()
    // The live page: only its older text.
    await expect(shippingOf({ infoPages: { 'shipping-and-returns': { ...SHIPPING_PAGE, subHeading: null, lastUpdated: null, intro: [], sections: [], closing: [] } } })).resolves.toMatchObject({ body: SHIPPING_PAGE.body })
  })
  it('published in Sanity but off sale in the database: nothing (a 404)', async () => {
    sanity({ 'herd-hoodie-moss': answers.product })
    readShop.mockResolvedValue(shopOf({ products: [onSale('prod-2')] }))
    expect(await findProductPage('herd-hoodie-moss')).toEqual({ page: null, movedTo: null })
  })
  it('a slug the product had before: where it is now (a 308), and the database is not asked', async () => {
    sanity({}, { 'product old-hoodie': { slug: 'herd-hoodie-moss', isHome: false } })
    expect(await findProductPage('old-hoodie')).toEqual({ page: null, movedTo: '/shop/herd-hoodie-moss' })
    expect(readShop).not.toHaveBeenCalled()
  })
  it('a slug no product has or had: nothing (a 404); the gift card\'s own address is not a product', async () => {
    sanity({})
    expect(await findProductPage('no-such-thing')).toEqual({ page: null, movedTo: null })
    expect(await findProductPage('gift-card')).toEqual({ page: null, movedTo: null })
    expect(readShop).not.toHaveBeenCalled()
  })
  it('a colour of its family that is off sale has no swatch', async () => {
    sanity({ 'herd-hoodie-moss': answers.product })
    readShop.mockResolvedValue(shopOf({ products: [onSale('prod-1')] }))
    const { page } = await findProductPage('herd-hoodie-moss')
    expect(page?.view.colours.map((colour) => colour.name)).toEqual(['Moss'])
  })
})

describe('the gift card, at /shop/gift-card (W76)', () => {
  it("published in Sanity and on sale in the database: its page, with W76a's amounts and limits, its two galleries and its terms filled", async () => {
    sanity({})
    const page = await findGiftCardPage()
    expect(readShopGiftCard).toHaveBeenCalledWith('gift')
    expect([page?.giftCard.id, page?.view.id, page?.view.name]).toEqual(['gift', 'gift', 'Gift Card'])
    expect(page?.view.amounts).toEqual([
      { amount: '15.00', label: '£15' },
      { amount: '30.00', label: '£30' },
      { amount: '60.00', label: '£60' },
      { amount: '90.00', label: '£90' },
      { amount: '150.00', label: '£150' },
    ])
    expect(page?.view.other).toEqual({ lowest: '1.00', highest: '1000.00' })
    // The sample's Digital gallery is a video and its Physical one a picture.
    expect([page?.view.galleries.digital.map((item) => item.video !== null), page?.view.galleries.physical.map((item) => item.video !== null)]).toEqual([[true], [false]])
    // Sanity's "Valid for {validity}." with the staff app's six months.
    expect(page?.view.terms.map((block) => block.children.map((span) => span.text).join(''))).toEqual(['Valid for 6 months.'])
    // W90c6: the same Shipping & Returns page as every product (Physical only: tabsForFormat), and Shop settings' lines.
    expect(page?.view.shipping?.href).toBe('/info/shipping-and-returns')
    expect(page?.view.lines).toEqual({ digital: 'Your gift card will be sent by email', physical: 'Sent to you, or collected from the Paddock.' })
    expect([asked(reads.siteSettings.query), asked(reads.infoPage.query)]).toEqual([1, 1])
    expect(page?.settings?.title).toBe('Shop')
  })
  it('published in Sanity but off sale in the database (or unknown there): nothing (a 404)', async () => {
    sanity({})
    readShopGiftCard.mockResolvedValue(null)
    expect(await findGiftCardPage()).toBeNull()
  })
  it('not published in Sanity: nothing (a 404), and the database is not asked', async () => {
    sanity({}, {}, null)
    expect(await findGiftCardPage()).toBeNull()
    expect(readShopGiftCard).not.toHaveBeenCalled()
  })
  it('a type with Other switched off has no limits, so the page draws no Other', async () => {
    sanity({})
    readShopGiftCard.mockResolvedValue(giftCardOnSale({ other: null }))
    expect((await findGiftCardPage())?.view.other).toBeNull()
  })
  it('a gift card that could not be read is an error, never a 404', async () => {
    sanity({})
    readShopGiftCard.mockRejectedValue(new Error('The database connection is not set up'))
    await expect(findGiftCardPage()).rejects.toThrow('The database connection is not set up')
  })
})

describe("the Worker's read of the shop", () => {
  it('is kept for at most 60 seconds, under one key; W75: the events list and each event under their own; W76: the gift card under its own; W77: the add-ons under theirs; W81: the memberships and passes under theirs', () => {
    expect(SHOP_KEPT_SECONDS).toBe(60)
    expect(kept.calls).toEqual([
      { keys: ['shop'], options: { revalidate: 60 } },
      { keys: ['shop-events'], options: { revalidate: 60 } },
      { keys: ['shop-event'], options: { revalidate: 60 } },
      { keys: ['shop-gift-card'], options: { revalidate: 60 } },
      { keys: ['shop-addons'], options: { revalidate: 60 } },
      { keys: ['shop-memberships'], options: { revalidate: 60 } },
    ])
  })

  const web = path.resolve(__dirname, '../..')
  const filesIn = (folder: string): string[] =>
    readdirSync(path.join(web, folder)).flatMap((name) => {
      const file = path.join(folder, name)
      return statSync(path.join(web, file)).isDirectory() ? filesIn(file) : /\.(ts|tsx)$/.test(name) && !/\.(test|stories)\./.test(name) ? [file] : []
    })

  const SHOP_COMPONENTS = ['components/shop', 'components/components/shop', 'components/components/cards', 'components/modules/shop']
  const SHOP_UI = ['components/ui/form-controls/SizeSelect.tsx', 'components/ui/navigation/Pagination.tsx']
  it('lib/shop/read.ts is the one file of the shop that reads through server code, and gift-card-amount.ts brings the Other rule (W76a): no page or component reads a table or works a price out', () => {
    // W79: the shop's components are in Figma's folders since (04 Components > Shop and Cards, 05 Modules > Shop), and
    // two of 03 UI's were the shop's (SizeSelect, Pagination).
    const users = [...['app/shop', ...SHOP_COMPONENTS, 'lib/shop'].flatMap(filesIn), ...SHOP_UI].filter((file) => /['"](@\/server|(\.\.\/)+server)[/'"]/.test(readFileSync(path.join(web, file), 'utf8')))
    expect(users).toEqual(['lib/shop/gift-card-amount.ts', 'lib/shop/read.ts'])
  })
  it('and nothing in the shop writes a price by arithmetic: every figure shown is one of W74a\'s, through pounds()', () => {
    const source = (file: string) => readFileSync(path.join(web, file), 'utf8')
    // The stories' sample shop (sample-shop.ts) is not the site.
    for (const file of [...[...SHOP_COMPONENTS, 'app/shop'].flatMap(filesIn), ...SHOP_UI].filter((one) => !path.basename(one).startsWith('sample-'))) {
      expect(source(file), file).not.toMatch(/toFixed|parseFloat|Number\(|inPence/)
    }
  })
})
