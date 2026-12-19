import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { linkHref } from './links'
import { reads, readSanity } from './read'
import answers from './sample-answers.json'
import madeFrom from './sample-queries.json'
import type { Link } from './schemas'

// Brief W72, item 11. sample-answers.json is what ./queries.ts answered, run by Sanity's own GROQ engine (groq-js, from
// the Studio's packages) over sample documents of every type: one published, one a draft, one link to a page that isn't
// published, a video, a decorative picture, an image with no file, a product with no address.
// W72a: the product's, the event's and the gift card's samples were made again the same way, with galleries of pictures
// and videos (a video first, a picture with no file, a video with no poster), a product in a category, one whose
// category is not published, and a page with old slugs.

const fetched = vi.hoisted(() => vi.fn())
const created = vi.hoisted(() => vi.fn())
vi.mock('@sanity/client', () => ({
  createClient: (config: unknown) => {
    created(config)
    return { fetch: fetched }
  },
}))

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SANITY_PROJECT_ID', 'project')
  vi.stubEnv('NEXT_PUBLIC_SANITY_DATASET', 'production')
})
afterEach(() => {
  vi.unstubAllEnvs()
  fetched.mockReset()
  created.mockReset()
})

const names = Object.keys(reads) as (keyof typeof reads)[]

describe('each read', () => {
  it('has a sample answer, and no other', () => {
    expect(Object.keys(answers).sort()).toEqual([...names].sort())
  })

  it.each(names)('%s: its sample fits its type, with nothing left over', (name) => {
    expect(reads[name].schema.parse(answers[name])).toEqual(answers[name])
  })

  it.each(names)('%s: a document that is not there', (name) => {
    const isList = Array.isArray(answers[name])
    expect(reads[name].schema.safeParse(null).success).toBe(!isList)
    expect(reads[name].schema.safeParse([]).success).toBe(isList)
  })

  it('one whose answer does not fit is refused, not passed on', () => {
    expect(reads.siteSettings.schema.safeParse({ ...answers.siteSettings, siteName: null }).success).toBe(false)
    expect(reads.contentPage.schema.safeParse({ ...answers.contentPage, modules: [{ type: 'unknown', key: 'k' }] }).success).toBe(false)
  })
})

describe('readSanity', () => {
  it('asks for published documents and parses the answer', async () => {
    fetched.mockResolvedValue(answers.navigation)
    expect(await readSanity('navigation')).toEqual(answers.navigation)
    expect(created).toHaveBeenCalledWith({ projectId: 'project', dataset: 'production', apiVersion: '2025-02-19', useCdn: true, perspective: 'published' })
    expect(fetched).toHaveBeenCalledWith(reads.navigation.query, {})
  })

  it('a page by its slug: sent as a parameter, never in the query', async () => {
    fetched.mockResolvedValue(null)
    expect(await readSanity('contentPage', 'exclusive-hire')).toBeNull()
    expect(fetched).toHaveBeenCalledWith(reads.contentPage.query, { slug: 'exclusive-hire' })
  })

  it('an answer that does not fit throws', async () => {
    fetched.mockResolvedValue({ menuLinks: 'no' })
    await expect(readSanity('navigation')).rejects.toThrow()
  })

  it('W72a: where an old slug went takes the slug and the type, both as parameters', async () => {
    fetched.mockResolvedValue(answers.movedSlug)
    expect(await readSanity('movedSlug', 'private-hire', 'contentPage')).toEqual({ slug: 'exclusive-hire', isHome: false })
    expect(fetched).toHaveBeenCalledWith(reads.movedSlug.query, { slug: 'private-hire', type: 'contentPage' })
  })
})

describe('W72a: galleries and categories', () => {
  const kinds = (gallery: Array<{ kind: string }>) => gallery.map((item) => item.kind)

  // sample-queries.json: the query each of these samples was made from. A query changed since has a stale sample:
  // make it again with the real engine (briefs/W72a-logs/tools and briefs/W73b-logs/tools, in the staff app repo),
  // and read what changes.
  it.each(Object.keys(madeFrom) as Array<keyof typeof madeFrom>)('%s: its sample was made by the query the site sends', (name) => {
    expect(madeFrom[name]).toBe(reads[name].query)
  })

  it('every read W72a and W73b changed has its query on record', () => {
    // W81: and the two reads of the Membership and Session Pass cards (briefs/W81-logs/tools/gen-page-samples.mjs).
    // W82: and the navigation and the info page (briefs/W82-logs/tools/gen-page-samples.mjs).
    // W90c6: and Shop settings, its four lines under the buy button (briefs/W90c6-logs/tools/gen-shop-settings-sample.mjs).
    // W90d4 (WQ183): and the session types' and the pass types' first pictures
    // (briefs/W90d4-logs/item3/tools/gen-line-picture-samples.mjs).
    // W92b: and the page that holds the Session Passes cards (briefs/W92b-logs/tools/gen-passes-page-sample.mjs).
    // W92c: and the page that holds the Membership cards (briefs/W92c-logs/tools/gen-memberships-page-sample.mjs).
    // W95: and the blog's three and Events settings (briefs/W95-logs/tools/gen-page-samples.mjs, over the pages' modules
    // too); the read of the page that holds the events list is gone, since the list has a page of its own (WQ267).
    expect(Object.keys(madeFrom).sort()).toEqual([
      'addons',
      'blogPost',
      'blogPosts',
      'blogSettings',
      'contentPage',
      'event',
      'eventCards',
      'eventsSettings',
      'giftCard',
      'homePage',
      'infoPage',
      'membershipCards',
      'membershipsPage',
      'movedSlug',
      'navigation',
      'passTypePictures',
      'passesPage',
      // W126: the membership plans' pictures (briefs/W126-logs/tools/gen-plan-picture-samples.mjs).
      'planPictures',
      'product',
      'productCards',
      'serviceTypePictures',
      'sessionPassCards',
      'shopSettings',
      // W102: an Email and a Maps Link (briefs/W102-logs/tools/gen-page-samples.mjs).
      'siteSettings',
      // W111: what sitemap.xml lists (briefs/W111-logs/tools/gen-sitemap-sample.mjs).
      'sitemap',
    ])
    // W90c2: W90c's read of its own for a guest's waiver page is gone: the info page's read carries the waiver's date.
    expect(Object.keys(reads)).not.toContain('waiverPage')
  })

  // W90c2 (WQ156, WQ157): an info page's parts, and the Health & Safety page as the waiver. Its sample was made by the
  // real engine (briefs/W90c2-logs/tools/gen-info-samples.mjs, in the staff app repo) over: Terms, published, with every
  // part and W82's thumbnail and text; a draft of it changed later, with another date; a page with none of the new
  // parts; and a content page with the same slug.
  const texts = (blocks: Array<{ style: string; listItem: string | null; children: Array<{ text: string }> }>) => blocks.map((block) => [block.style, block.listItem, block.children.map((span) => span.text).join('')])

  it("W90c2: an info page has its sub-heading, its Last updated date, its intro, its sections in order and its closing text", () => {
    const page = answers.infoPage
    expect([page.subHeading, page.lastUpdated]).toEqual(['The Paddock Wellness Club', '2026-10-20'])
    expect(texts(page.intro)).toEqual([
      ['normal', null, 'Welcome to The Paddock Wellness Club.'],
      ['normal', null, 'Please read these carefully before your visit.'],
    ])
    // A section with no heading is left out; one with no text yet has none; the numbers are the site's (lib/info/view.ts).
    expect(page.sections.map((section) => [section.key, section.heading])).toEqual([
      ['s1', 'Health & Medical Conditions'],
      ['s2', 'Bookings & Payments'],
      ['s3', 'Contact us'],
    ])
    expect(texts(page.sections[0]!.body)).toEqual([
      ['normal', 'bullet', 'You confirm that you are fit to take part.'],
      ['normal', 'bullet', 'You must not use the facilities under the influence of alcohol.'],
    ])
    // A sub-heading is the Studio's `h3`, one with no number its `h4` (W90c10: briefs/W90c10-logs/tools/gen-info-samples.mjs);
    // a style the site doesn't know is a paragraph.
    expect(texts(page.sections[1]!.body)).toEqual([
      ['h3', null, 'Making a booking'],
      ['normal', null, 'All standard sessions must be booked in advance.'],
      ['h4', null, 'Group bookings'],
      ['h3', null, 'Session pricing'],
      ['normal', null, 'Prices vary. See the shop'],
    ])
    expect(page.sections[2]!.body).toEqual([])
    expect(texts(page.closing)).toEqual([['normal', null, 'We look forward to welcoming you to The Paddock Wellness Club.']])
    // The older text is still read.
    expect(texts(page.body)).toEqual([
      ['normal', null, 'Soft and warm. See the terms or a page not published'],
      ['normal', 'bullet', 'A bullet'],
    ])
  })

  it('W90c2: the waiver is the info page: its words and its Last updated date are one document, in one answer', async () => {
    // The date is the published page's, not its draft's (2026-12-01), and never when the document was last saved.
    expect(answers.infoPage.lastUpdated).toBe('2026-10-20')
    expect(reads.infoPage.query).toMatch(/^\*\[_type == "infoPage" && !\(_id in path\("drafts\.\*\*"\)\) && slug\.current == \$slug\]\[0\]\{\n/)
    expect(reads.infoPage.query).toContain('\n  subHeading, lastUpdated,\n')
    expect(reads.infoPage.query).not.toContain('_updatedAt')
    fetched.mockResolvedValue(answers.infoPage)
    expect((await readSanity('infoPage', 'health-and-safety'))?.lastUpdated).toBe('2026-10-20')
    expect(fetched).toHaveBeenCalledWith(reads.infoPage.query, { slug: 'health-and-safety' })
    // A page with none of the new parts (as every live page is until its words are entered) reads each of them empty.
    const old = { ...answers.infoPage, subHeading: null, lastUpdated: null, intro: [], sections: [], closing: [] }
    expect(reads.infoPage.schema.parse(old)).toEqual(old)
  })

  // W77: each add-on's first picture, for the booking panel's cards. Its sample was made by the real engine
  // (briefs/W77-logs/tools/gen-samples.mjs, in the staff app repo) over six documents: an add-on with two pictures, one
  // whose picture has no alt text written, one with no pictures, one whose first picture has no file yet, a draft,
  // and a service type with a picture.
  it('W77: an add-on has its first picture, or none; drafts and other types are not read', () => {
    expect(answers.addons.map((addon) => [addon.id, addon.picture?.ref ?? null, addon.picture?.alt ?? null])).toEqual([
      ['addon-knoll', 'image-knoll-1200x1500-jpg', 'A bottle of High Brown Knoll'],
      ['addon-towel', 'image-towel-800x800-jpg', ''],
      ['addon-robe', null, null],
      ['addon-tea', null, null],
    ])
    expect(answers.addons[0]!.picture).toMatchObject({ width: 1200, height: 1500, crop: { top: 0.1, right: 0.05 }, hotspot: { x: 0.5, y: 0.4 } })
    expect(reads.addons.query).toContain('_type == "addon" && !(_id in path("drafts.**"))')
    expect(reads.addons.query).toContain('images[0]')
  })

  // W90d4 (WQ183): each session type's and each session pass type's first picture, for their lines' picture boxes. The
  // samples were made by the real engine (briefs/W90d4-logs/item3/tools/gen-line-picture-samples.mjs, in the staff app
  // repo) over, for each type: one with two pictures (a crop and a hotspot on the first), one whose picture has no alt
  // text written, one with no pictures, one whose first picture has no file yet, and a draft; and an add-on with a
  // picture, which is neither.
  it.each([
    ['serviceTypePictures', 'serviceType', [['service-contrast', 'image-sauna-1200x1500-jpg', 'The sauna, lit'], ['service-private-60', 'image-plunge-800x800-jpg', ''], ['service-private-120', null, null], ['service-soon', null, null]]],
    ['passTypePictures', 'sessionPassType', [['pass-5-core', 'image-pass-1000x1250-jpg', 'Five passes on a bench'], ['pass-5-all', 'image-plunge-800x800-jpg', ''], ['pass-10-core', null, null], ['pass-10-all', null, null]]],
    // W126: the membership plans, over the same kinds of document.
    ['planPictures', 'membershipPlan', [['plan-foal-core', 'image-foal-1200x1200-webp', 'A foal by a Land Rover'], ['plan-foal-all', 'image-plunge-800x800-jpg', ''], ['plan-champion-core', null, null], ['plan-soon', null, null]]],
  ] as const)('W90d4 (WQ183): %s: each %s has its first picture, or none; drafts and other types are not read', (name, type, rows) => {
    expect(answers[name].map((row) => [row.id, row.picture?.ref ?? null, row.picture?.alt ?? null])).toEqual(rows)
    // The first picture's own crop and hotspot come with it, as an add-on's.
    expect(answers[name][0]!.picture).toMatchObject({ crop: { top: expect.any(Number) }, hotspot: { x: expect.any(Number) } })
    expect(reads[name].query).toContain(`_type == "${type}" && !(_id in path("drafts.**"))`)
    expect(reads[name].query).toContain('images[0]')
  })

  // W95: the blog's samples were made over three published posts, one with a video and one with no category, a draft and
  // one with no address (briefs/W95-logs/tools/gen-page-samples.mjs, in the staff app repo).
  it('W95: the blog is the published posts that have an address, newest first, each with its category; a post has its modules', () => {
    expect(answers.blogPosts.map((post) => [post.slug, post.category?.title ?? null, post.media?.kind])).toEqual([
      ['more-than-hot-and-cold', 'Sauna', 'image'],
      ['muck-in', 'The Farm', 'video'],
      ['no-category', null, 'image'],
    ])
    expect(answers.blogPost.modules.map((module) => module.type)).toEqual(['articleHeader', 'articleCopy'])
    for (const name of ['blogPosts', 'blogPost'] as const) expect(reads[name].query).toContain('!(_id in path("drafts.**"))')
    expect(answers.blogSettings).toEqual({ title: 'Blog', intro: 'Stories from the farm.', seo: null })
  })

  // W92b: the page that holds the Session Passes cards, where the account's "Buy a pass" goes, found as the events
  // list's is. Its sample was made by the real engine (briefs/W92b-logs/tools/gen-passes-page-sample.mjs, in the staff
  // app repo) over six pages: the home page (none), a draft that holds them, a page with no address that holds them,
  // Memberships & Passes (two SessionPasses modules, the first with a Section ID), a newer page with one, and another.
  it('W92b: Buy a pass goes to the first-made published page that holds the Session Passes, by its first one\'s Section ID', () => {
    expect(answers.passesPage).toEqual({ slug: 'memberships-and-passes', isHome: false, sectionId: 'session-passes' })
    expect(reads.passesPage.query).toContain('modules[_type == "sessionPasses"]')
    expect(reads.passesPage.query).toContain('!(_id in path("drafts.**"))')
    expect(reads.passesPage.query).toContain('defined(slug.current)')
    expect(reads.passesPage.query).toContain('order(_createdAt asc)[0]')
  })

  // W92c: the page that holds the Membership cards, where the account's "Rejoin" goes, found as the Session Passes'
  // page is. Its sample was made by the real engine (briefs/W92c-logs/tools/gen-memberships-page-sample.mjs, in the
  // staff app repo) over six pages: the home page (none), a draft that holds them, a page with no address that holds
  // them, Memberships & Passes (two Memberships modules, the first with a Section ID), a newer page with one, and another.
  it("W92c: Rejoin goes to the first-made published page that holds the Membership cards, by its first one's Section ID", () => {
    expect(answers.membershipsPage).toEqual({ slug: 'memberships-and-passes', isHome: false, sectionId: 'join' })
    expect(reads.membershipsPage.query).toContain('modules[_type == "memberships"]')
    expect(reads.membershipsPage.query).toContain('!(_id in path("drafts.**"))')
    expect(reads.membershipsPage.query).toContain('defined(slug.current)')
    expect(reads.membershipsPage.query).toContain('order(_createdAt asc)[0]')
  })

  it("a gallery keeps its order, videos among the pictures; an item with no file is left out", () => {
    // The sample product's gallery: a video, a picture, a picture with no file, a decorative picture, a video with no poster.
    expect(kinds(answers.product.gallery)).toEqual(['video', 'image', 'image'])
    // W73c (WQ42): a video's poster has no alt of its own; its description ("Steam") is what describes it.
    expect(answers.product.gallery[0]).toMatchObject({ kind: 'video', url: 'https://cdn.sanity.io/files/p/d/vid.mp4', description: 'Steam', poster: { ref: 'image-hero-1600x900-jpg', alt: '' } })
    expect(answers.product.gallery[2]).toMatchObject({ kind: 'image', image: { alt: '' } })
    expect(answers.productCards.map((card) => kinds(card.gallery))).toEqual([['image'], ['video', 'image', 'image']])
    expect(kinds(answers.product.colours[0]!.gallery)).toEqual(['image'])
    expect(kinds(answers.event.gallery)).toEqual(['image'])
  })

  it('the gift card has its two galleries, each its own', () => {
    expect(kinds(answers.giftCard.physicalGallery)).toEqual(['image'])
    expect(kinds(answers.giftCard.digitalGallery)).toEqual(['video'])
  })

  it("a product carries its category's id, title, slug and order; one whose category is not published has none", () => {
    expect(answers.product.category).toEqual({ id: 'cat-apparel', title: 'Apparel', slug: 'apparel', order: 1 })
    expect(answers.giftCard.category).toEqual({ id: 'cat-apparel', title: 'Apparel', slug: 'apparel', order: 1 })
    expect(answers.productCards.map((card) => card.category?.title ?? null)).toEqual([null, 'Apparel'])
  })

  it('the old `images` and the category as a word are refused', () => {
    const { gallery, ...noGallery } = answers.product
    expect(reads.product.schema.safeParse({ ...noGallery, images: gallery }).success).toBe(false)
    expect(reads.product.schema.safeParse({ ...answers.product, category: 'apparel' }).success).toBe(false)
    expect(reads.giftCard.schema.safeParse({ ...answers.giftCard, physicalGallery: undefined }).success).toBe(false)
    for (const query of [reads.productCards.query, reads.product.query, reads.eventCards.query, reads.event.query, reads.giftCard.query]) expect(query).not.toContain('images')
  })
})

// W73 (Wayne, 24 Nov): the footer's columns are groups of links an editor fills. The navigation sample was made again
// by the real engine (the same sample documents; its menu links came out as W72's), with three groups: one holding a
// link with no destination yet, one of an outside address, one made and not filled.
/** The sample's footer links in one list. The JSON's own type is a different shape for each group, so it is said here. */
const footerLinks = (answers.navigation.footerGroups as Array<{ links: Array<{ key: string; label: string; link: unknown }> }>).flatMap((group) => group.links)

describe('W73: the footer groups', () => {
  it('each group keeps its place and its links; a link with no destination is left out; an empty group is an empty list', () => {
    expect(answers.navigation.footerGroups.map((group) => [group.key, group.links.map((link) => link.label)])).toEqual([
      ['g1', ['Terms']],
      ['g2', ['Outside']],
      ['g3', []],
    ])
  })

  it('the old single list of footer links is refused', () => {
    const { footerGroups, ...rest } = answers.navigation
    expect(footerGroups).toHaveLength(3)
    expect(reads.navigation.schema.safeParse({ ...rest, footerLinks }).success).toBe(false)
    expect(reads.navigation.query).not.toContain('footerLinks')
  })
})

// W73b (Wayne, 24 Nov): HeroMedia is a module of a page, not a field of every page. The two page samples were made
// again by the real engine (briefs/W73b-logs/tools/gen-samples.mjs) over a home page with one HeroMedia (a video, a button
// with no link) and a page with seven HeroMedia modules in every state among its other modules.
// W73b Level 3 (Wayne, 24 Nov): made again for a video's "Has Sound" switch and a link to the booking panel; and for
// WQ35: a video's file and poster for phones are in the media block itself, and HeroMedia's own "media for phones"
// is gone. The media query is the galleries' too, so their samples were made again with it (each video gained
// `hasSound`, `mobileUrl` and `mobilePoster`, nothing else changed).
describe('W73b: HeroMedia module', () => {
  type SamplePicture = { ref: string; alt: string; hotspot: { x: number; y: number } | null }
  type SampleMedia = { kind: string; hasSound?: boolean; url?: string; mobileUrl?: string | null; poster?: SamplePicture; mobilePoster?: SamplePicture | null }
  type SampleModule = { type: string; key: string; media?: SampleMedia | null; button?: { text: string; link: Link | null } | null; heading?: string | null }
  const homeModules = answers.homePage.modules as SampleModule[]
  // W80: the page sample gained the content modules after these nine, which keep their keys and their places
  // (lib/modules/content.test.ts holds the new ones).
  const modules = (answers.contentPage.modules as unknown as SampleModule[]).slice(0, 9)

  it("a page's modules keep their order, each with the fields of its own kind; a kind the site does not know is left out", () => {
    expect(modules.map((module) => [module.key, module.type])).toEqual([
      ['h1', 'heroMedia'],
      ['m', 'upcomingEvents'],
      ['h2', 'heroMedia'],
      ['h3', 'heroMedia'],
      ['h4', 'heroMedia'],
      ['h5', 'heroMedia'],
      ['h6', 'heroMedia'],
      ['h7', 'heroMedia'],
      ['m2', 'upcomingEvents'],
    ])
    for (const one of modules) expect(Object.keys(one).sort(), one.key).toEqual(one.type === 'heroMedia' ? ['button', 'key', 'media', 'sectionId', 'theme', 'type'] : ['heading', 'key', 'sectionId', 'theme', 'type'])
    expect(modules.filter((module) => module.type === 'upcomingEvents').map((module) => module.heading)).toEqual(['Upcoming', null])
  })

  it('a HeroMedia has its picture or its video; one with no file, or a video with no poster, has none', () => {
    expect(homeModules.map((module) => module.media?.kind)).toEqual(['video'])
    expect(homeModules[0]!.media).toMatchObject({ url: 'https://cdn.sanity.io/files/p/d/vid.mp4', description: 'Steam', poster: { ref: 'image-hero-1600x900-jpg' } })
    // h5: a video with no main poster is no video, whatever it has for phones.
    expect(modules.filter((module) => module.type === 'heroMedia').map((module) => module.media?.kind ?? null)).toEqual(['image', 'image', null, null, null, 'video', 'video'])
    // A decorative picture's alt is "".
    expect(modules[0]!.media).toMatchObject({ kind: 'image', image: { alt: '' } })
  })

  it('WQ35: a video is one film: a file and a poster for desktops, and for phones a file, a poster, both or neither', () => {
    const byKey = (key: string) => modules.find((module) => module.key === key)!.media!
    const forPhones = (media: SampleMedia) => [media.mobileUrl?.split('/').pop() ?? null, media.mobilePoster?.ref ?? null]
    // Home: both. h6: a file only. h7: a poster only. The main file and poster are always there.
    expect(forPhones(homeModules[0]!.media!)).toEqual(['tall.mp4', 'image-tall-900x1600-jpg'])
    expect(forPhones(byKey('h6'))).toEqual(['tall.mp4', null])
    expect(forPhones(byKey('h7'))).toEqual([null, 'image-tall-900x1600-jpg'])
    for (const media of [homeModules[0]!.media!, byKey('h6'), byKey('h7')]) expect([media.url, media.poster?.ref]).toEqual(['https://cdn.sanity.io/files/p/d/vid.mp4', 'image-hero-1600x900-jpg'])
    // The poster for phones keeps its hotspot. W73c (WQ42): neither poster has an alt of its own: the description
    // describes the film and its posters. The sample home hero's document still holds an alt and the decorative
    // switch under its poster (as the live Home did): neither is in the answer.
    expect(homeModules[0]!.media!.mobilePoster).toMatchObject({ alt: '', hotspot: { x: 0.5, y: 0.4 } })
    expect(homeModules[0]!.media!.poster!.alt).toBe('')
    expect(JSON.stringify(answers.homePage)).not.toMatch(/An old alt of its own|decorative/)
    for (const query of [reads.homePage.query, reads.product.query]) expect(query).toMatch(/"poster": poster\{[^}]*"alt": "",/)
    // One description, one captions file and one sound switch: nothing of them is said twice.
    expect(Object.keys(homeModules[0]!.media!).sort()).toEqual(['captionsUrl', 'description', 'hasSound', 'kind', 'mobilePoster', 'mobileUrl', 'poster', 'url'])
    // The galleries' videos have neither yet.
    const videos = [...answers.product.gallery, ...answers.giftCard.digitalGallery].filter((item) => item.kind === 'video') as SampleMedia[]
    expect(videos.map(forPhones)).toEqual([[null, null], [null, null]])
  })

  it("WQ35: a picture is one file, whatever is left in its block; and HeroMedia's own old media for phones is not asked for", () => {
    // The sample hero h2 is a picture whose document still holds a file and a poster for phones, and the module's old field.
    expect(Object.keys(modules[2]!.media!)).toEqual(['kind', 'image'])
    expect(JSON.stringify(answers.contentPage)).not.toContain('mobileMedia')
    for (const query of [reads.homePage.query, reads.contentPage.query]) expect(query).not.toContain('mobileMedia')
    expect(reads.contentPage.schema.safeParse({ ...answers.contentPage, modules: [{ ...modules[0], mobileMedia: null }] }).success).toBe(true)
    expect(reads.contentPage.schema.parse({ ...answers.contentPage, modules: [{ ...modules[0], mobileMedia: null }] })!.modules[0]).not.toHaveProperty('mobileMedia')
  })

  it('W73b Level 3: every video says whether it has sound: only one whose switch was turned on does', () => {
    expect(homeModules[0]!.media?.hasSound).toBe(true)
    expect(modules.find((module) => module.key === 'h6')!.media?.hasSound).toBe(false)
    // The galleries' videos too: the switch has never been touched there.
    const videos = [...answers.product.gallery, ...answers.giftCard.digitalGallery].filter((item) => item.kind === 'video') as SampleMedia[]
    expect(videos.map((item) => item.hasSound)).toEqual([false, false])
    const { hasSound, ...oldVideo } = homeModules[0]!.media as SampleMedia
    expect(hasSound).toBe(true)
    expect(reads.homePage.schema.safeParse({ ...answers.homePage, modules: [{ ...homeModules[0], media: oldVideo }] }).success).toBe(false)
    // Images have no such switch.
    expect(Object.keys(modules[0]!.media!)).toEqual(['kind', 'image'])
  })

  it('its button is there only when it is switched on and has words; with no link it opens the booking panel', () => {
    expect(homeModules[0]!.button).toEqual({ text: 'Book Your Experience', link: null })
    expect(modules.filter((module) => module.type === 'heroMedia').map((module) => module.button?.text ?? null)).toEqual(['Shop', 'Gift Cards', null, 'Not yet', null, 'Book', null])
  })

  it('a button can go to the gift card (/shop/gift-card) or the booking panel (/book); one to a page that is not published is hidden', () => {
    const hrefs = modules.filter((module) => module.button).map((module) => [module.button!.text, module.button!.link ? linkHref(module.button!.link) : 'the booking panel'])
    expect(hrefs).toEqual([
      ['Shop', '/shop'],
      ['Gift Cards', '/shop/gift-card'],
      ['Not yet', null],
      ['Book', '/book'],
    ])
    expect(modules.find((module) => module.key === 'h6')!.button!.link).toEqual({ destination: 'book', document: null, url: null, sectionId: null })
  })

  it('a page no longer has a `hero` of its own: the old field is not asked for, and an unknown destination is refused', () => {
    expect(Object.keys(answers.contentPage)).not.toContain('hero')
    expect(Object.keys(answers.homePage)).not.toContain('hero')
    for (const query of [reads.homePage.query, reads.contentPage.query]) {
      expect(query).not.toContain('"hero":')
      expect(query).not.toContain('hero.media')
      expect(query).toContain(
        'modules[_type in ["heroMedia", "upcomingEvents", "pageHeader", "galleryCarousel", "accordionList", "textMediaSticky", "textBlock", "sectionSpacer", "memberships", "sessionPasses", "galleryScroll", "textMediaSmoothie", "articleHeader", "articleCopy", "articleImage", "articleImagePair", "articleImageSplit", "facilities", "addOnFeature", "backgroundScroll", "featureGallery", "contactForm", "membershipFeature", "upSellRow", "address", "textList"]]',
      )
      // W83: the module's old name (`hero`, before W79) is no longer read: no document holds it.
      expect(query).toContain('"type": _type,')
      expect(query).not.toMatch(/"hero"/)
    }
    const withLink = (destination: string) => ({ ...answers.contentPage, modules: [{ ...modules[0], button: { text: 'Go', link: { destination, document: null, url: null, sectionId: null } } }] })
    expect(reads.contentPage.schema.safeParse(withLink('giftCard')).success).toBe(true)
    expect(reads.contentPage.schema.safeParse(withLink('somewhere')).success).toBe(false)
  })
})

// W82 (WQ90): a content page's and an info page's thumbnail is the media block, a picture or a video. The navigation
// and the info page samples were made by the real engine (briefs/W83-logs/tools: gen-samples-w72a.mjs and
// gen-page-samples.mjs) over Exclusive Hire's and Terms' thumbnails as media block pictures (Hire's with a crop), The
// Experience's a video, and Manage Cookies' the empty old default the live one held.
describe('W82: page thumbnails', () => {
  type Thumbnail = { kind: string; image?: { ref: string; crop: unknown }; url?: string; poster?: { ref: string }; description?: string } | null
  const thumbnailOf = (label: string): Thumbnail =>
    ((answers.navigation.menuLinks as Array<{ label: string; link: { document: { thumbnail: Thumbnail } | null } }>).find((link) => link.label === label)?.link.document?.thumbnail ?? null)

  it('a media block picture is read as a picture, its crop kept', () => {
    expect(thumbnailOf('Exclusive Hire')).toMatchObject({ kind: 'image', image: { ref: 'image-thumb-600x400-jpg', crop: { left: 0.1 } } })
    expect(answers.contentPage.thumbnail).toEqual(thumbnailOf('Exclusive Hire'))
  })

  it('a media block picture is a picture, and a video is its file, poster and description', () => {
    expect(answers.infoPage.thumbnail).toMatchObject({ kind: 'image', image: { ref: 'image-thumb-600x400-jpg', alt: 'Picture thumb' } })
    expect(thumbnailOf('The Experience')).toMatchObject({ kind: 'video', url: 'https://cdn.sanity.io/files/p/d/vid.mp4', poster: { ref: 'image-tall-900x1600-jpg', alt: '' }, description: 'Steam' })
  })

  it('the empty old default (no file), no thumbnail and an event are none', () => {
    expect(['Manage Cookies', 'Home', 'Solstice'].map(thumbnailOf)).toEqual([null, null, null])
  })

  it('the shape saved before W82 (a plain picture) is no longer read (W83): no thumbnail read names it', () => {
    for (const name of ['navigation', 'contentPage', 'infoPage'] as const) {
      expect(reads[name].query).toContain('"thumbnail": select(\n  defined(thumbnail) => thumbnail{"item": ')
      expect(reads[name].query).not.toContain('thumbnail.asset._ref')
    }
    expect(reads.contentPage.schema.safeParse({ ...answers.contentPage, thumbnail: { ref: 'image-thumb-600x400-jpg', width: 600, height: 400, alt: '', crop: null, hotspot: null } }).success).toBe(false)
  })
})

// W84 (WQ92): the menu's links to the shop and to the gift card are not pages, so each has a thumbnail of its own. The
// navigation sample was made again by the real engine (briefs/W84-logs/tools/gen-page-samples.mjs, in the staff app
// repo) over Shop Settings with a Thumbnail (a picture with a crop), the gift card with a Menu Thumbnail (a video) and
// other pictures in its galleries, a gift card made later and a draft of one made earlier, each with a picture.
describe('W84: the thumbnails of the shop and the gift card', () => {
  type Thumbnail = { kind: string; image?: { ref: string }; poster?: { ref: string } } | null
  const menuLinks = answers.navigation.menuLinks as Array<{ label: string; thumbnail: Thumbnail }>
  const own = (label: string): Thumbnail | undefined => menuLinks.find((link) => link.label === label)?.thumbnail

  it("a link to the shop has Shop Settings' Thumbnail", () => {
    expect(own('Shop')).toMatchObject({ kind: 'image', image: { ref: 'image-hero-1600x900-jpg', crop: { left: 0.25 } } })
    expect(reads.navigation.query).toContain('link.destination == "shop" => *[_id == "shopSettings"][0]{"thumbnail": select(\n  defined(thumbnail) => thumbnail{"item": ')
  })

  it("a link to the gift card has the Menu Thumbnail of the first-made published gift card, never a picture of its galleries", () => {
    // The gift card's galleries hold the thumb and hero pictures; the later one's and the draft's thumbnail is thumb.
    expect(own('Gift Cards')).toMatchObject({ kind: 'video', url: 'https://cdn.sanity.io/files/p/d/vid.mp4', poster: { ref: 'image-tall-900x1600-jpg' } })
    expect(reads.navigation.query).toContain(
      'link.destination == "giftCard" => (*[_type == "giftCardType" && !(_id in path("drafts.**"))] | order(_createdAt asc))[0]{"thumbnail": select(\n  defined(menuThumbnail) => menuThumbnail{"item": ',
    )
    expect(reads.navigation.query).not.toMatch(/Gallery/)
  })

  it('every other menu link has none of its own, and a footer link is not asked for one', () => {
    // W95b: and the events list and the blog, below.
    expect(menuLinks.filter((link) => link.thumbnail !== null).map((link) => link.label)).toEqual(['Shop', 'Gift Cards', 'Events', 'Blog'])
    for (const link of footerLinks) expect(link).not.toHaveProperty('thumbnail')
  })

  // W95b: made again (briefs/W95b-logs/tools/gen-page-samples.mjs) over Events Settings with a picture and Blog Settings with a video.
  it("W95b: a link to the events list has Events Settings' Thumbnail, and one to the blog Blog Settings'", () => {
    expect(own('Events')).toMatchObject({ kind: 'image', image: { ref: 'image-tall-900x1600-jpg' } })
    expect(own('Blog')).toMatchObject({ kind: 'video', url: 'https://cdn.sanity.io/files/p/d/vid.mp4', poster: { ref: 'image-hero-1600x900-jpg' } })
    for (const [destination, id] of [['events', 'eventsSettings'], ['blog', 'blogSettings']]) {
      expect(reads.navigation.query).toContain(`link.destination == "${destination}" => *[_id == "${id}"][0]{"thumbnail": select(\n  defined(thumbnail) => thumbnail{"item": `)
    }
  })

  it('a menu link without the field does not fit: the answer is refused', () => {
    const [first, ...rest] = answers.navigation.menuLinks
    const withoutIt = { key: first!.key, label: first!.label, link: first!.link }
    expect(reads.navigation.schema.safeParse({ ...answers.navigation, menuLinks: [withoutIt, ...rest] }).success).toBe(false)
  })
})

// W95b (WQ273): a content page's colour. The sample page was given Mud; the home page's was never chosen.
describe("W95b: a page's colour", () => {
  it('is Mud when an editor chose it, and Light when nothing was chosen; any other word is refused', () => {
    expect([answers.contentPage.colour, answers.homePage.colour]).toEqual(['mud', 'light'])
    for (const name of ['contentPage', 'homePage'] as const) expect(reads[name].query).toContain('"colour": select(pageColour == "mud" => "mud", "light")')
    expect(reads.contentPage.schema.safeParse({ ...answers.contentPage, colour: 'fjord' }).success).toBe(false)
    // A blog post has none.
    expect(reads.blogPost.query).not.toContain('pageColour')
  })
})

describe('linkHref', () => {
  const links = [...answers.navigation.menuLinks, ...footerLinks].map(({ label, link }) => [label, linkHref(link as Link)])

  it('each kind of link, and a link to a page that is not published is hidden', () => {
    expect(links).toEqual([
      ['Home', '/'],
      ['Exclusive Hire', '/exclusive-hire'],
      ['Shop', '/shop'],
      ['Solstice', '/events/solstice-2026'],
      ['Not published', null],
      ['The Experience', '/the-experience'],
      ['Manage Cookies', '/info/manage-cookies'],
      ['Gift Cards', '/shop/gift-card'],
      ['Events', '/events'],
      ['Blog', '/blog'],
      // W95b: a blog post, and one that is only a draft.
      ['Muck In', '/blog/muck-in'],
      ['A post not published', null],
      ['Terms', '/info/terms'],
      ['Outside', 'https://example.com'],
    ])
  })
})
