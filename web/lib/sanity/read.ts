import { createClient } from '@sanity/client'
import { z } from 'zod'
import {
  ADDONS_QUERY,
  BLOG_POST_QUERY,
  BLOG_POSTS_QUERY,
  BLOG_SETTINGS_QUERY,
  CONTENT_PAGE_QUERY,
  EVENT_CARDS_QUERY,
  EVENT_QUERY,
  EVENTS_SETTINGS_QUERY,
  GIFT_CARD_QUERY,
  HOME_PAGE_QUERY,
  INFO_MENU_QUERY,
  INFO_PAGE_QUERY,
  MEMBERSHIP_CARDS_QUERY,
  MEMBERSHIPS_PAGE_QUERY,
  MOVED_SLUG_QUERY,
  NAVIGATION_QUERY,
  PASS_TYPE_PICTURES_QUERY,
  PLAN_PICTURES_QUERY,
  PASSES_PAGE_QUERY,
  PRODUCT_CARDS_QUERY,
  PRODUCT_QUERY,
  SERVICE_TYPE_PICTURES_QUERY,
  SESSION_PASS_CARDS_QUERY,
  SHOP_SETTINGS_QUERY,
  SITE_SETTINGS_QUERY,
  SITEMAP_QUERY,
} from './queries'
import {
  addonsSchema,
  blogPostSchema,
  blogPostsSchema,
  blogSettingsSchema,
  contentPageSchema,
  eventCardsSchema,
  eventSchema,
  eventsSettingsSchema,
  firstPicturesSchema,
  giftCardSchema,
  infoMenuSchema,
  infoPageSchema,
  membershipCardsSchema,
  membershipsPageSchema,
  movedSlugSchema,
  navigationSchema,
  passesPageSchema,
  productCardsSchema,
  productSchema,
  sessionPassCardsSchema,
  shopSettingsSchema,
  sitemapSchema,
  siteSettingsSchema,
} from './schemas'

// Every read of Sanity the site makes (W72): a query and the schema its answer must fit. A document that isn't there
// (or isn't published) is null.

type Read<Schema extends z.ZodType> = { query: string; schema: Schema }

const read = <Schema extends z.ZodType>(query: string, schema: Schema): Read<Schema> => ({ query, schema })

export const reads = {
  siteSettings: read(SITE_SETTINGS_QUERY, siteSettingsSchema.nullable()),
  navigation: read(NAVIGATION_QUERY, navigationSchema.nullable()),
  homePage: read(HOME_PAGE_QUERY, contentPageSchema.nullable()),
  contentPage: read(CONTENT_PAGE_QUERY, contentPageSchema.nullable()),
  // W90c2: also the waiver (the Health & Safety page), with its Last updated date in the same answer as its words.
  infoPage: read(INFO_PAGE_QUERY, infoPageSchema.nullable()),
  infoMenu: read(INFO_MENU_QUERY, infoMenuSchema),
  productCards: read(PRODUCT_CARDS_QUERY, productCardsSchema),
  product: read(PRODUCT_QUERY, productSchema.nullable()),
  shopSettings: read(SHOP_SETTINGS_QUERY, shopSettingsSchema.nullable()),
  eventCards: read(EVENT_CARDS_QUERY, eventCardsSchema),
  event: read(EVENT_QUERY, eventSchema.nullable()),
  eventsSettings: read(EVENTS_SETTINGS_QUERY, eventsSettingsSchema.nullable()),
  // W95: the blog's list, a post at /blog/[slug], and the list's own title, intro and SEO.
  blogPosts: read(BLOG_POSTS_QUERY, blogPostsSchema),
  blogPost: read(BLOG_POST_QUERY, blogPostSchema.nullable()),
  blogSettings: read(BLOG_SETTINGS_QUERY, blogSettingsSchema.nullable()),
  // W92b: where the account's "Buy a pass" goes.
  passesPage: read(PASSES_PAGE_QUERY, passesPageSchema.nullable()),
  // W92c: where the account's "Rejoin" goes.
  membershipsPage: read(MEMBERSHIPS_PAGE_QUERY, membershipsPageSchema.nullable()),
  giftCard: read(GIFT_CARD_QUERY, giftCardSchema.nullable()),
  addons: read(ADDONS_QUERY, addonsSchema),
  // W90d4 (WQ183): a session type's and a pass type's first picture, for their lines' picture boxes.
  serviceTypePictures: read(SERVICE_TYPE_PICTURES_QUERY, firstPicturesSchema),
  passTypePictures: read(PASS_TYPE_PICTURES_QUERY, firstPicturesSchema),
  // W126: and a membership plan's.
  planPictures: read(PLAN_PICTURES_QUERY, firstPicturesSchema),
  membershipCards: read(MEMBERSHIP_CARDS_QUERY, membershipCardsSchema),
  sessionPassCards: read(SESSION_PASS_CARDS_QUERY, sessionPassCardsSchema),
  movedSlug: read(MOVED_SLUG_QUERY, movedSlugSchema.nullable()),
  // W111: what sitemap.xml lists.
  sitemap: read(SITEMAP_QUERY, sitemapSchema),
} as const

type Reads = typeof reads

/** The reads of one document by its address, which take its slug. */
type BySlug = 'contentPage' | 'infoPage' | 'product' | 'event' | 'blogPost'

/** W72a: the read of where an old slug went takes the slug and the document type it was a slug of. */
type ByOldSlug = 'movedSlug'

/**
 * Reads one of them, published documents only. The client is made here, not at load: a build may have no settings.
 * It reads through Sanity's CDN (`useCdn`), which keeps each query's answer until the dataset next changes.
 */
export async function readSanity<Name extends keyof Reads>(
  name: Name,
  ...[slug, type]: Name extends BySlug ? [slug: string] : Name extends ByOldSlug ? [slug: string, type: string] : []
): Promise<z.output<Reads[Name]['schema']>> {
  const client = createClient({
    projectId: process.env.NEXT_PUBLIC_SANITY_PROJECT_ID!,
    dataset: process.env.NEXT_PUBLIC_SANITY_DATASET!,
    apiVersion: '2025-02-19',
    useCdn: true,
    perspective: 'published',
  })
  const { query, schema } = reads[name]
  const params: Record<string, string> = {}
  if (slug !== undefined) params.slug = slug
  if (type !== undefined) params.type = type
  const answer: unknown = await client.fetch(query, params)
  return schema.parse(answer) as z.output<Reads[Name]['schema']>
}
