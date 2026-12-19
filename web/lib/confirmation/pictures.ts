import type { CardPicture } from '@/lib/shop/cards'

// W90c: the pictures the confirmation's cards show, as Figma draws them (PurchaseCard: a product's and an event's; a
// session, a membership and a gift card are the plain box). The Worker's order read gives each one's Sanity id; the
// page asks the site for their pictures once it has the order (app/checkout/confirmation/actions.ts), and is told a
// product's colour with it ("Brown - Medium - × 1": the order keeps the size, Sanity the colour).
//
// W90d4 (WQ183): and a session's and a session pass's, by the session type's and the pass type's Sanity ids: each
// one's first Sanity image, filling the same box (Figma draws those two plain; with no picture in Sanity they still are).
// W126: and a membership's, by its plan's Sanity id, the same way. A gift card is still the plain box.

/** What is asked: Sanity ids, as the order read gives them. Nothing of the order itself, and never its link. */
export type OrderPicturesAsk = { products: string[]; events: string[]; serviceTypes: string[]; passTypes: string[]; plans: string[] }

export type OrderPictures = {
  products: Record<string, { picture: CardPicture | null; colour: string | null }>
  events: Record<string, { picture: CardPicture | null }>
  /** W90d4 (WQ183): a session's picture, by its session type's Sanity id. Left out by an answer with none to give. */
  serviceTypes?: Record<string, { picture: CardPicture | null }>
  /** W90d4 (WQ183): a session pass's picture, by its pass type's Sanity id. */
  passTypes?: Record<string, { picture: CardPicture | null }>
  /** W126: a membership's picture, by its plan's Sanity id. */
  plans?: Record<string, { picture: CardPicture | null }>
}

export const NO_PICTURES: OrderPictures = { products: {}, events: {} }

/** Whether there is anything to ask Sanity for at all: an order of a gift card alone asks nothing. */
export const asksForPictures = (ask: OrderPicturesAsk): boolean => ask.products.length > 0 || ask.events.length > 0 || ask.serviceTypes.length > 0 || ask.passTypes.length > 0 || ask.plans.length > 0

/** How the page asks: the site's server action, or a story's own answer. It never fails the page: no answer is no pictures. */
export type AskPictures = (ask: OrderPicturesAsk) => Promise<OrderPictures>
