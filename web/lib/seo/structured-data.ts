import { WEEKDAYS } from '@/lib/dates'
import { sizedImage } from '@/lib/sanity/image'
import { GIFT_CARD_ADDRESS } from '@/lib/sanity/links'
import { stillOf } from '@/lib/sanity/media'
import type { BlogPost, Event, GiftCard, Picture, Product, SiteSettings } from '@/lib/sanity/schemas'
import { CARD_RATIO } from '@/lib/shop/cards'
import type { GiftCardView } from '@/lib/shop/gift-card'
import { plainText, productTitle } from '@/lib/shop/product'
import type { ShopEvent } from '@/lib/shop/read'
import { SITE_URL } from '@/lib/site'

// W132 (WQ481): what a page tells search engines about itself, as schema.org data (JSON-LD; docs/build-standards.md,
// section 4). Everything is Sanity's, and a price, the stock, and an event's times and places the Worker's: nothing is typed here, and what an
// editor left empty is left out, never sent empty. components/seo/JsonLd.tsx writes it into the page.

export type JsonLdObject = { [key: string]: JsonLdValue }
type JsonLdValue = string | JsonLdObject | JsonLdValue[]

const SCHEMA = 'https://schema.org'

const filled = (text: string | null | undefined): string | null => text?.trim() || null

/** An object of the fields that hold something: no null, no empty words, no empty list. */
function present(fields: Record<string, JsonLdValue | null | undefined>): JsonLdObject {
  const kept: JsonLdObject = {}
  for (const [name, value] of Object.entries(fields)) {
    if (value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0)) continue
    kept[name] = value
  }
  return kept
}

/** The size pages are shared at (lib/seo/metadata.ts). */
const shared = (picture: Picture): string => sizedImage(picture, 1200 / 630, [1200]).src

/** The club as the maker of a product or the writer of a post: its name in Site settings, or nothing without them. */
const club = (type: 'Brand' | 'Organization', settings: SiteSettings | null): JsonLdObject | null => {
  const name = filled(settings?.siteName)
  return name ? { '@type': type, name, ...(type === 'Organization' ? { url: SITE_URL } : {}) } : null
}

/** The club's address in Site settings, or null with none of it filled in. */
function postalAddress(settings: SiteSettings | null): JsonLdObject | null {
  const address = settings?.address
  const place = present({
    streetAddress: [filled(address?.line1), filled(address?.line2)].filter((line) => line !== null).join(', '),
    addressLocality: filled(address?.town),
    postalCode: filled(address?.postcode),
  })
  return Object.keys(place).length > 0 ? { '@type': 'PostalAddress', ...place, addressCountry: 'GB' } : null
}

/**
 * W134: Site settings' phone number with the UK's code, as search engines ask for it: "07484 754422" is "+44 7484 754422".
 * Only here: a visitor sees it as it was typed. One typed any other way than from its 0 is left as it is.
 */
function telephone(phone: string | null | undefined): string | null {
  const typed = filled(phone)?.replace(/[()]/g, '') ?? null
  return typed && /^0[1-9]/.test(typed) ? `+44 ${typed.slice(1)}` : filled(phone)
}

/** The club itself, on every page, from Site settings; null when they can't be read. */
export function healthClub(settings: SiteSettings | null): JsonLdObject | null {
  if (!settings) return null
  const { openingHours, socialLinks } = settings
  return present({
    '@context': SCHEMA,
    '@type': 'HealthClub',
    name: filled(settings.siteName),
    url: SITE_URL,
    telephone: telephone(settings.phone),
    email: filled(settings.email),
    address: postalAddress(settings),
    openingHoursSpecification: openingHours.flatMap(({ days, opens, closes }): JsonLdObject[] => {
      // The days of the week by their names, which are schema.org's own.
      const dayOfWeek = days.filter((day) => (WEEKDAYS as readonly string[]).includes(day))
      return dayOfWeek.length > 0 && filled(opens) && filled(closes) ? [{ '@type': 'OpeningHoursSpecification', dayOfWeek, opens: opens.trim(), closes: closes.trim() }] : []
    }),
    image: settings.defaultSeo?.shareImage ? shared(settings.defaultSeo.shareImage) : null,
    sameAs: [socialLinks?.instagram, socialLinks?.facebook, socialLinks?.tiktok].flatMap((link) => filled(link) ?? []),
  })
}

type ProductFacts = {
  product: Product
  /** The price the page shows before a size is picked, as the Worker gives it ("45.00"); null when only a member can buy it. */
  price: string | null
  soldOut: boolean
  settings: SiteSettings | null
}

/** A product, under the title its page has ("Herd Hoodie - Moss": each colour is a page of its own). With no price to show it has no offer. */
export function productData({ product, price, soldOut, settings }: ProductFacts): JsonLdObject {
  return present({
    '@context': SCHEMA,
    '@type': 'Product',
    name: productTitle(product),
    description: plainText(product.description),
    image: product.gallery.map((media) => sizedImage(stillOf(media).wide, CARD_RATIO, [1200]).src),
    brand: club('Brand', settings),
    offers:
      price === null
        ? null
        : {
            '@type': 'Offer',
            price,
            priceCurrency: 'GBP',
            availability: `${SCHEMA}/${soldOut ? 'OutOfStock' : 'InStock'}`,
            url: `${SITE_URL}/shop/${product.slug}`,
          },
  })
}

type EventFacts = { event: Event; onSale: Pick<ShopEvent, 'startsAt' | 'endsAt' | 'state' | 'price'>; settings: SiteSettings | null }

/**
 * W134: an event, at the club. Its times are the Worker's, with the UK's own offset; one with no end set has none here. The
 * offer is the public price, and whether a place is left. It has none when the page sells no visitor a place: only a member
 * can book it (no public price, or not open to everyone yet), it has started, or it is cancelled.
 */
export function eventData({ event, onSale, settings }: EventFacts): JsonLdObject {
  const { state, price } = onSale
  const name = filled(settings?.siteName)
  const sold = price !== null && (state === 'open' || state === 'sold_out')
  return present({
    '@context': SCHEMA,
    '@type': 'Event',
    name: event.name,
    description: plainText(event.description),
    image: event.gallery.map((media) => sizedImage(stillOf(media).wide, CARD_RATIO, [1200]).src),
    startDate: onSale.startsAt,
    endDate: onSale.endsAt,
    eventStatus: `${SCHEMA}/${state === 'cancelled' ? 'EventCancelled' : 'EventScheduled'}`,
    location: name ? present({ '@type': 'Place', name, address: postalAddress(settings) }) : null,
    offers: sold
      ? {
          '@type': 'Offer',
          price,
          priceCurrency: 'GBP',
          availability: `${SCHEMA}/${state === 'sold_out' ? 'SoldOut' : 'InStock'}`,
          url: `${SITE_URL}/events/${event.slug}`,
        }
      : null,
  })
}

type GiftCardFacts = { giftCard: GiftCard; view: Pick<GiftCardView, 'amounts' | 'other'>; settings: SiteSettings | null }

/**
 * W134: the gift card, from its lowest amount to its highest: the amounts on its page's buttons, so the lowest is the
 * "From £15" the Shop shows. A card with no buttons, only Other, has Other's limits. Its pictures are the ones the page
 * opens on: the Digital card's, else the Physical one's.
 */
export function giftCardData({ giftCard, view, settings }: GiftCardFacts): JsonLdObject {
  const gallery = giftCard.digitalGallery.length > 0 ? giftCard.digitalGallery : giftCard.physicalGallery
  const lowest = view.amounts[0]?.amount ?? view.other?.lowest
  const highest = view.amounts.at(-1)?.amount ?? view.other?.highest
  return present({
    '@context': SCHEMA,
    '@type': 'Product',
    name: giftCard.name,
    description: plainText(giftCard.description),
    image: gallery.map((media) => sizedImage(stillOf(media).wide, CARD_RATIO, [1200]).src),
    brand: club('Brand', settings),
    offers:
      lowest === undefined || highest === undefined
        ? null
        : { '@type': 'AggregateOffer', lowPrice: lowest, highPrice: highest, priceCurrency: 'GBP', availability: `${SCHEMA}/InStock`, url: `${SITE_URL}${GIFT_CARD_ADDRESS}` },
  })
}

/** A blog post. `dateModified` only when it changed after it was published. */
export function blogPostingData({ post, settings }: { post: BlogPost; settings: SiteSettings | null }): JsonLdObject {
  const changed = Date.parse(post.updatedAt) > Date.parse(post.publishedAt)
  return present({
    '@context': SCHEMA,
    '@type': 'BlogPosting',
    headline: post.title,
    description: filled(post.excerpt),
    image: post.media ? shared(stillOf(post.media).wide) : null,
    datePublished: post.publishedAt,
    dateModified: changed ? post.updatedAt : null,
    author: club('Organization', settings),
    publisher: club('Organization', settings),
  })
}

/** The data as it is written in the page: with no `<` in it, nothing typed in Sanity can close its script tag. */
export const jsonLd = (data: JsonLdObject): string => JSON.stringify(data).replace(/</g, '\\u003c')
