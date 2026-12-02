// Brief W89f2 item 2 (WQ146) and item 5 (WQ147): the pictures on an email's cards, read from Sanity's published content
// when the email is made, as the shop shows them: a product's colour's gallery, an event's gallery, the gift card's
// gallery for its format (Digital or Physical, as the bag shows it), and a membership plan's first image (none today:
// Sanity's plans have no image yet, and its membership cards no picture field). A gallery's first item stands for it (a
// video by its poster). A membership (the welcome's card, and since Wayne's follow-up of 30 Nov the confirmation's too)
// shows its plan's picture. W90d4 (WQ183): a session shows its session type's first image and a pass its pass type's,
// as the bag, the checkout and the confirmation page do; with none in Sanity they keep Figma's empty box.
//
// Best-effort: one read for the whole email, with its own time limit (PICTURE_TIMEOUT_MS). Sanity not answering in
// time, not configured, or answering in a shape it shouldn't: no pictures, never an error, and the email is sent with
// the boxes empty. Each picture is Sanity's image address at twice the box's size, cropped round the editor's hotspot,
// as a JPEG (mail clients don't all show WebP or AVIF), with alt text: the editor's, else the card's title.
//
// One plain request to Sanity's query API (its CDN, published documents) and plain shape checks, not Sanity's client
// or zod: the 5-minute schedule bundles this file on its own (wrangler.jsonc), and those two added about 1 MB to it.
import 'server-only'
import { createImageUrlBuilder } from '@sanity/image-url'
import { galleryAt, pictureAt, PUBLISHED } from '@/lib/sanity/queries'

/** Where Sanity's content is: the site's own project and dataset (NEXT_PUBLIC_SANITY_PROJECT_ID, _DATASET). */
export interface SanityPlace {
  projectId: string
  dataset: string
}

/** A card's picture: Sanity's address for it, sized for the box, and its alt text ("" until the card's title is known). */
export interface EmailPicture {
  src: string
  alt: string
}

/**
 * What one email asks for, by Sanity document id. `giftCard`: whether the shop's one gift card's galleries are wanted.
 * W90d4 (WQ183): `serviceTypes` and `passTypes`, a session's and a pass's (missing: none).
 */
export interface PictureAsk {
  products: string[]
  events: string[]
  plans: string[]
  serviceTypes?: string[]
  passTypes?: string[]
  giftCard: boolean
}

export interface PictureAnswer {
  products: ReadonlyMap<string, EmailPicture>
  events: ReadonlyMap<string, EmailPicture>
  plans: ReadonlyMap<string, EmailPicture>
  /** W90d4 (WQ183): a session's picture, by its session type's Sanity id; a pass's by its pass type's. */
  serviceTypes: ReadonlyMap<string, EmailPicture>
  passTypes: ReadonlyMap<string, EmailPicture>
  giftCard: { digital: EmailPicture | null; physical: EmailPicture | null }
}

/** The read itself: Sanity's answer (the query's result) to the query with its params (tests give their own). */
export type PictureFetch = (query: string, params: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>

/** How long an email waits for its pictures before it goes without them. */
export const PICTURE_TIMEOUT_MS = 2_000

/** Figma's picture box on a PurchaseCard, 96 by 120 (the shop's card ratio, 400 by 500); fetched at twice that. */
export const PICTURE_BOX = { width: 96, height: 120 } as const

/** Sanity's query API version, as the site's reads (lib/sanity/read.ts). */
export const SANITY_API_VERSION = '2025-02-19'

export const NO_PICTURES: PictureAnswer = { products: new Map(), events: new Map(), plans: new Map(), serviceTypes: new Map(), passTypes: new Map(), giftCard: { digital: null, physical: null } }

/** Ask for nothing: no read at all. */
export const asksNothing = (ask: PictureAsk): boolean =>
  ask.products.length === 0 && ask.events.length === 0 && ask.plans.length === 0 && (ask.serviceTypes ?? []).length === 0 && (ask.passTypes ?? []).length === 0 && !ask.giftCard

const firstOf = (gallery: string): string => `${galleryAt(gallery)}[0]`

/** One query for the whole email: each document asked for by id, its first picture or video, published only. */
export const EMAIL_PICTURES_QUERY = `{
  "products": *[_type == "product" && ${PUBLISHED} && _id in $products]{"id": _id, "first": ${firstOf('gallery')}},
  "events": *[_type == "event" && ${PUBLISHED} && _id in $events]{"id": _id, "first": ${firstOf('gallery')}},
  "plans": *[_type == "membershipPlan" && ${PUBLISHED} && _id in $plans]{"id": _id, "first": ${pictureAt('images[0]')}},
  "serviceTypes": *[_type == "serviceType" && ${PUBLISHED} && _id in $serviceTypes]{"id": _id, "first": ${pictureAt('images[0]')}},
  "passTypes": *[_type == "sessionPassType" && ${PUBLISHED} && _id in $passTypes]{"id": _id, "first": ${pictureAt('images[0]')}},
  "giftCard": select($giftCard => (*[_type == "giftCardType" && ${PUBLISHED}] | order(_createdAt asc))[0]{
    "digital": ${firstOf('digitalGallery')},
    "physical": ${firstOf('physicalGallery')}
  }, null)
}`

/** A picture as the query gives it (lib/sanity/queries.ts, PICTURE): its asset's reference, alt text, crop and hotspot. */
interface StillPicture {
  ref: string
  alt: string
  crop: { top: number; bottom: number; left: number; right: number } | null
  hotspot: { x: number; y: number; width: number; height: number } | null
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const numbers = (value: unknown, keys: string[]): boolean => isRecord(value) && keys.every((key) => typeof value[key] === 'number')

/** A picture's fields, or null when they aren't all there and of their kind. */
function stillPicture(value: unknown): StillPicture | null {
  if (!isRecord(value) || typeof value.ref !== 'string') return null
  const crop = value.crop ?? null
  const hotspot = value.hotspot ?? null
  if (crop !== null && !numbers(crop, ['top', 'bottom', 'left', 'right'])) return null
  if (hotspot !== null && !numbers(hotspot, ['x', 'y', 'width', 'height'])) return null
  return { ref: value.ref, alt: typeof value.alt === 'string' ? value.alt : '', crop: crop as StillPicture['crop'], hotspot: hotspot as StillPicture['hotspot'] }
}

/**
 * A gallery item's still picture and its words: an image's own alt text; a video's poster, described by the video's
 * description (WQ42, as lib/sanity/media.ts `stillOf`). Null for anything else.
 */
function stillOfItem(value: unknown): { picture: StillPicture; alt: string } | null {
  if (!isRecord(value)) return null
  if (value.kind === 'image') {
    const picture = stillPicture(value.image)
    return picture ? { picture, alt: picture.alt } : null
  }
  if (value.kind === 'video') {
    const picture = stillPicture(value.poster)
    return picture ? { picture, alt: typeof value.description === 'string' ? value.description : '' } : null
  }
  return null
}

/** Sanity's address for a picture, cropped to the box round its hotspot, at twice its size, as a JPEG. */
export function emailPictureSrc(place: SanityPlace, picture: Pick<StillPicture, 'ref' | 'crop' | 'hotspot'>): string {
  const builder = createImageUrlBuilder({ projectId: place.projectId, dataset: place.dataset })
  const source = { asset: { _ref: picture.ref }, ...(picture.crop ? { crop: picture.crop } : {}), ...(picture.hotspot ? { hotspot: picture.hotspot } : {}) }
  return builder
    .image(source)
    .width(PICTURE_BOX.width * 2)
    .height(PICTURE_BOX.height * 2)
    .fit('crop')
    .format('jpg')
    .quality(80)
    .url()
}

/** The picture's address and words, or none when its reference can't be made into an address. */
function made(place: SanityPlace, still: { picture: StillPicture; alt: string } | null): EmailPicture | null {
  if (!still) return null
  try {
    return { src: emailPictureSrc(place, still.picture), alt: still.alt.trim() }
  } catch {
    return null
  }
}

/** Each `{id, first}` whose picture can be made, by id; any other is left out (its card keeps the box). */
function byId(place: SanityPlace, items: unknown, still: (first: unknown) => { picture: StillPicture; alt: string } | null): Map<string, EmailPicture> {
  const found = new Map<string, EmailPicture>()
  for (const item of Array.isArray(items) ? items : []) {
    if (!isRecord(item) || typeof item.id !== 'string') continue
    const picture = made(place, still(item.first))
    if (picture) found.set(item.id, picture)
  }
  return found
}

/** Sanity's answer as the email's pictures. Anything not in the shape asked for is no picture. */
export function picturesFrom(place: SanityPlace, answer: unknown): PictureAnswer {
  if (!isRecord(answer)) return NO_PICTURES
  const card = isRecord(answer.giftCard) ? answer.giftCard : {}
  // A plan's, a session type's and a pass type's first picture is a plain image (picture-only: WQ90 amended).
  const plain = (first: unknown) => {
    const picture = stillPicture(first)
    return picture ? { picture, alt: picture.alt } : null
  }
  return {
    products: byId(place, answer.products, stillOfItem),
    events: byId(place, answer.events, stillOfItem),
    plans: byId(place, answer.plans, plain),
    serviceTypes: byId(place, answer.serviceTypes, plain),
    passTypes: byId(place, answer.passTypes, plain),
    giftCard: { digital: made(place, stillOfItem(card.digital)), physical: made(place, stillOfItem(card.physical)) },
  }
}

/** Sanity's query API for the site's published content, through its CDN, as one POST (the query is long for a GET). */
export const sanityQueryUrl = (place: SanityPlace): string =>
  `https://${place.projectId}.apicdn.sanity.io/v${SANITY_API_VERSION}/data/query/${encodeURIComponent(place.dataset)}?perspective=published`

/** The real read: POST the query and its params; the answer's `result`. Any other answer is a fault (no pictures). */
const sanityFetch =
  (place: SanityPlace): PictureFetch =>
  async (query, params, signal) => {
    const response = await fetch(sanityQueryUrl(place), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query, params }), signal })
    if (!response.ok) throw new Error(`Sanity answered ${response.status}`)
    const body: unknown = await response.json()
    return isRecord(body) ? body.result : null
  }

/**
 * The pictures one email asks for, or none: never throws, never waits longer than `timeoutMs`. No Sanity settings
 * (`place` null) or nothing asked for: no read.
 */
export async function readEmailPictures(place: SanityPlace | null, ask: PictureAsk, options: { fetch?: PictureFetch; timeoutMs?: number } = {}): Promise<PictureAnswer> {
  if (!place || asksNothing(ask)) return NO_PICTURES
  // No test reads the real Sanity: a test gives its own fetch, or gets no pictures.
  if (!options.fetch && process.env.VITEST) return NO_PICTURES
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<'late'>((resolve) => {
    timer = setTimeout(() => {
      controller.abort()
      resolve('late')
    }, options.timeoutMs ?? PICTURE_TIMEOUT_MS)
  })
  try {
    const params = { products: ask.products, events: ask.events, plans: ask.plans, serviceTypes: ask.serviceTypes ?? [], passTypes: ask.passTypes ?? [], giftCard: ask.giftCard }
    const read = (options.fetch ?? sanityFetch(place))(EMAIL_PICTURES_QUERY, params, controller.signal)
    // A read that ends after the race is lost; its rejection must not go unhandled.
    read.catch(() => {})
    const answer = await Promise.race([read, late])
    return answer === 'late' ? NO_PICTURES : picturesFrom(place, answer)
  } catch {
    return NO_PICTURES
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}
