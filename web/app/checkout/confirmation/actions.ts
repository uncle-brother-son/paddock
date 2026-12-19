'use server'

import { NO_PICTURES, type OrderPictures } from '@/lib/confirmation/pictures'
import { readSanity } from '@/lib/sanity/read'
import type { FirstPictures } from '@/lib/sanity/schemas'
import { cardPicture, cardPictures, type CardPicture } from '@/lib/shop/cards'

// W90c: the pictures the confirmation's cards show (Figma PurchaseCard: a product's and an event's), asked by the
// page once it has read its order. The order read gives Sanity ids; this gives each one's first picture as a card
// draws it, and a product's colour ("Brown - Medium - × 1"). It reads only what any visitor of the shop is shown
// (published products and events, through the site's own reads), is told nothing of the order (never its link's
// token: lib/confirmation/link.ts), and never fails the page: no answer is no pictures.
//
// W90d4 (WQ183): and a session's and a session pass's: the first image of the session type's, and of the pass type's,
// Sanity document, by the ids the order read gives (`sanityServiceTypeId`, `sanityPassTypeId`). The same two reads the
// booking panel and the Session Pass cards use, so a line shows one picture from the bag to the confirmation. W126: and
// a membership's, its plan's first image (`sanityPlanId`), by the read the Membership cards use.

/** A Sanity document id, as the order read gives it; anything else is not asked for. */
const LOOKS_LIKE_AN_ID = /^[A-Za-z0-9._-]{1,100}$/
const MOST = 50

const ids = (given: unknown): string[] => (Array.isArray(given) ? given.filter((id): id is string => typeof id === 'string' && LOOKS_LIKE_AN_ID.test(id)).slice(0, MOST) : [])

/** The documents asked for, each with its first picture as a card draws it (null: it has none). */
function asked(rows: FirstPictures, wanted: readonly string[]): Record<string, { picture: CardPicture | null }> {
  const found: Record<string, { picture: CardPicture | null }> = {}
  for (const row of rows) {
    if (wanted.includes(row.id)) found[row.id] = { picture: cardPicture(row.picture) }
  }
  return found
}

export async function readOrderPictures(ask: unknown): Promise<OrderPictures> {
  const given = typeof ask === 'object' && ask !== null ? (ask as { products?: unknown; events?: unknown; serviceTypes?: unknown; passTypes?: unknown; plans?: unknown }) : {}
  const [products, events, serviceTypes, passTypes, plans] = [ids(given.products), ids(given.events), ids(given.serviceTypes), ids(given.passTypes), ids(given.plans)]
  if (products.length === 0 && events.length === 0 && serviceTypes.length === 0 && passTypes.length === 0 && plans.length === 0) return NO_PICTURES
  try {
    // W90d4: the session types' and the pass types' pictures (W126: and the plans') are read apart from the products'
    // and the events': one of those that can't be read leaves its own cards plain and the others as they are.
    const none = (): FirstPictures => []
    const [productCards, eventCards, sessionPictures, passPictures, planPictures] = await Promise.all([
      products.length > 0 ? readSanity('productCards') : [],
      events.length > 0 ? readSanity('eventCards') : [],
      serviceTypes.length > 0 ? readSanity('serviceTypePictures').catch(none) : none(),
      passTypes.length > 0 ? readSanity('passTypePictures').catch(none) : none(),
      plans.length > 0 ? readSanity('planPictures').catch(none) : none(),
    ])
    const answer: OrderPictures = { products: {}, events: {}, serviceTypes: asked(sessionPictures, serviceTypes), passTypes: asked(passPictures, passTypes), plans: asked(planPictures, plans) }
    for (const card of productCards) {
      if (products.includes(card.id)) answer.products[card.id] = { picture: cardPictures(card.gallery).picture, colour: card.colourName?.trim() || null }
    }
    for (const card of eventCards) {
      if (events.includes(card.id)) answer.events[card.id] = { picture: cardPictures(card.gallery).picture }
    }
    return answer
  } catch {
    return NO_PICTURES
  }
}
