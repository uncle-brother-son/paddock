'use server'

import { NO_PICTURES, type OrderPictures } from '@/lib/confirmation/pictures'
import { readSanity } from '@/lib/sanity/read'
import { cardPictures } from '@/lib/shop/cards'

// W90c: the pictures the confirmation's cards show (Figma PurchaseCard: a product's and an event's), asked by the
// page once it has read its order. The order read gives Sanity ids; this gives each one's first picture as a card
// draws it, and a product's colour ("Brown - Medium - × 1"). It reads only what any visitor of the shop is shown
// (published products and events, through the site's own reads), is told nothing of the order (never its link's
// token: lib/confirmation/link.ts), and never fails the page: no answer is no pictures.

/** A Sanity document id, as the order read gives it; anything else is not asked for. */
const LOOKS_LIKE_AN_ID = /^[A-Za-z0-9._-]{1,100}$/
const MOST = 50

const ids = (given: unknown): string[] => (Array.isArray(given) ? given.filter((id): id is string => typeof id === 'string' && LOOKS_LIKE_AN_ID.test(id)).slice(0, MOST) : [])

export async function readOrderPictures(ask: unknown): Promise<OrderPictures> {
  const asked = typeof ask === 'object' && ask !== null ? (ask as { products?: unknown; events?: unknown }) : {}
  const [products, events] = [ids(asked.products), ids(asked.events)]
  if (products.length === 0 && events.length === 0) return NO_PICTURES
  try {
    const [productCards, eventCards] = await Promise.all([products.length > 0 ? readSanity('productCards') : [], events.length > 0 ? readSanity('eventCards') : []])
    const answer: OrderPictures = { products: {}, events: {} }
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
