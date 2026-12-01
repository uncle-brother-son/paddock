import type { CardPicture } from '@/lib/shop/cards'

// W90c: the pictures the confirmation's cards show, as Figma draws them (PurchaseCard: a product's and an event's; a
// session, a membership and a gift card are the plain box). The Worker's order read gives each one's Sanity id; the
// page asks the site for their pictures once it has the order (app/checkout/confirmation/actions.ts), and is told a
// product's colour with it ("Brown - Medium - × 1": the order keeps the size, Sanity the colour).

/** What is asked: Sanity ids, as the order read gives them. Nothing of the order itself, and never its link. */
export type OrderPicturesAsk = { products: string[]; events: string[] }

export type OrderPictures = {
  products: Record<string, { picture: CardPicture | null; colour: string | null }>
  events: Record<string, { picture: CardPicture | null }>
}

export const NO_PICTURES: OrderPictures = { products: {}, events: {} }

/** How the page asks: the site's server action, or a story's own answer. It never fails the page: no answer is no pictures. */
export type AskPictures = (ask: OrderPicturesAsk) => Promise<OrderPictures>
